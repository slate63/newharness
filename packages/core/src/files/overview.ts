import { appendFileSync, closeSync, fstatSync, ftruncateSync, mkdirSync, openSync, readFileSync, renameSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { ChangesOverview, ConversationEvent, FileChange } from "@newharness/protocol";
import { UserError } from "../errors.ts";
import { heldOf } from "../folders/held.ts";
import { isOffered, offeredChanges } from "../folders/undo.ts";
import { rootOf } from "../online/root.ts";
import { checkpointsOf, isUsable, oldKindReason } from "../server/checkpoints.ts";
import type { Handlers, Services } from "../server/services.ts";
import { baseline } from "../server/session-place.ts";
import type { UserSpace } from "../users/space.ts";

/*
 * What a conversation changed in its workspace. Snapshots know everything, also what commands did. Where there are none, the results of the
 * assistant's own file tools say what those wrote, and why that is all there is.
 */

const longestDiff = 400_000;
/** Of all diffs together, as they are sent. A message over 4 MB would close the connection. */
const mostDiffBytes = 3_000_000;
const mostNotedBytes = 20 * 1024 * 1024;
const kept = 30 * 86_400_000;

type Edit = { path: string; diff: string; created: boolean; /** It was deleted. */ removed?: true; /** It got this path instead. */ movedTo?: string };
type Noted = Edit & { /** The newest event of the conversation when the helper wrote. */ after: string };

/** What a step wrote in the workspace, if it is one of the file tools and did. */
function editIn(event: ConversationEvent): Edit | undefined {
  if (event.kind !== "tool" || !event.body.ok || !["edit", "write"].includes(event.body.name)) return undefined;
  const { path, diff, created, removed, movedTo } = (event.body.detail ?? {}) as Partial<Record<keyof Edit, unknown>>;
  if (typeof path !== "string" || !path.startsWith("/workspace/")) return undefined;
  const at = path.slice("/workspace/".length);
  // Both paths of a move are in the workspace, or neither is.
  if (typeof movedTo === "string") return { path: at, diff: "", created: false, movedTo: movedTo.slice("/workspace/".length) };
  return typeof diff === "string" ? { path: at, diff, created: created === true, ...(removed === true ? { removed } : {}) } : undefined;
}

const notesIn = (folder: string): string => join(folder, "edits", "helpers.jsonl");
function readNotes(folder: string): Noted[] {
  let text: string;
  try { text = readFileSync(notesIn(folder), "utf8"); } catch (error) { if ((error as NodeJS.ErrnoException).code === "ENOENT") return []; throw error; }
  return text.split("\n").flatMap((line) => {
    // A stop of the server can leave half a line.
    try { return line ? [JSON.parse(line) as Noted] : []; } catch { return []; }
  });
}
/** Writes down for a conversation what a helper of it changed, because the helper's own history goes with it. Over the limit the oldest go. */
export function noteHelperChange(space: UserSpace, conversationId: string, change: Edit, most = mostNotedBytes): void {
  const after = space.storeFor(conversationId).head(conversationId);
  if (!after) return;
  const folder = space.conversationFolder(conversationId);
  const file = notesIn(folder);
  const line = Buffer.from(`${JSON.stringify({ after, ...change } satisfies Noted)}\n`);
  mkdirSync(join(folder, "edits"), { recursive: true, mode: 0o700 });
  // Everything goes through the opened file, so that what was measured is what is written to.
  let opened = openSync(file, "a+", 0o600);
  try {
    let size = fstatSync(opened).size;
    if (size + line.length > most) {
      // A quarter is made free at once, so that this is not done again with each change.
      const old = readFileSync(opened);
      const cut = old.indexOf("\n", Math.max(0, size + line.length - Math.floor(most * 0.75)));
      writeFileSync(`${file}.new`, cut < 0 ? "" : old.subarray(cut + 1), { mode: 0o600 });
      const shorter = openSync(`${file}.new`, "a+", 0o600);
      closeSync(opened);
      opened = shorter;
      renameSync(`${file}.new`, file);
      size = fstatSync(opened).size;
    }
    try { appendFileSync(opened, line); } catch (error) {
      // On a full disk half a line would spoil the next one.
      ftruncateSync(opened, size);
      throw error;
    }
  } finally { closeSync(opened); }
}
/** For the copy of a conversation: what helpers wrote on the branch that is copied, by the ids its events have there. `folder` is the copy's. */
export function renameNotes(folder: string, ids: ReadonlyMap<string, string>): void {
  const lines = readNotes(folder).flatMap((note) => { const after = ids.get(note.after); return after ? [`${JSON.stringify({ ...note, after })}\n`] : []; });
  if (statSync(notesIn(folder), { throwIfNoEntry: false })) writeFileSync(notesIn(folder), lines.join(""));
}
/** Keeps what a helper changed for the conversation it works for. */
export function changeRecorded(space: UserSpace, conversationId: string, event: ConversationEvent): void {
  const edit = editIn(event);
  if (!edit) return;
  const root = rootOf(space, conversationId);
  if (root !== conversationId) noteHelperChange(space, root, edit);
}

/** The changes of a diff without the lines that name the file, and how many lines they are. */
function hunksOf(diff: string): { text: string; added: number; removed: number } {
  const start = diff.search(/^@@ -\d/m);
  const text = start < 0 ? "" : diff.slice(start);
  const total = { added: 0, removed: 0 };
  for (const hunk of text.split(/^(?=@@ -\d)/m)) {
    const lines = hunk.split("\n");
    const place = /^@@ -\d+(?:,(\d+))? \+\d+(?:,(\d+))? @@/.exec(lines[0] ?? "");
    const added = lines.filter((line) => line.startsWith("+")).length;
    const removed = lines.filter((line) => line.startsWith("-")).length;
    // The tools cut a long diff, but the head of the passage still says how much longer or shorter it made the file.
    const longer = place ? Number(place[2] ?? 1) - Number(place[1] ?? 1) : added - removed;
    total.added += Math.max(added, removed + longer);
    total.removed += Math.max(removed, added - longer);
  }
  return { text: text && !text.endsWith("\n") ? `${text}\n` : text, ...total };
}

/** What the file tools of the assistant and its helpers wrote on the branch that is read, one entry for each file. */
export function editsOf(space: UserSpace, conversationId: string): FileChange[] {
  const byHelpers = Map.groupBy(readNotes(space.conversationFolder(conversationId)), (note) => note.after);
  const files = new Map<string, FileChange>();
  for (const event of space.storeFor(conversationId).path(conversationId)) {
    const own = editIn(event);
    for (const { path, diff, created, removed: gone, movedTo } of [...(own ? [own] : []), ...(byHelpers.get(event.id) ?? [])]) {
      const { text, added, removed } = hunksOf(diff);
      const before = files.get(path);
      const file = before ?? { path, status: created ? "added" : "modified", added: 0, removed: 0, binary: false, diff: "" };
      if (gone || movedTo !== undefined) {
        // A file that was not there at first leaves nothing behind when it goes.
        if (before?.status === "added") files.delete(path);
        else files.set(path, { ...file, status: "deleted", ...(gone ? {} : { added: 0, removed: 0, diff: "" }) });
      }
      if (movedTo !== undefined) files.set(movedTo, { ...file, path: movedTo, status: files.has(movedTo) ? "modified" : "added" });
      if (movedTo !== undefined || (gone && before?.status === "added")) continue;
      const status = gone ? "deleted" : file.status === "deleted" ? "modified" : file.status;
      files.set(path, { ...file, status, added: file.added + added, removed: file.removed + removed, diff: file.diff.length < longestDiff ? (file.diff + text).slice(0, longestDiff) : file.diff });
    }
  }
  return [...files.values()];
}

type Why = Pick<ChangesOverview, "why" | "reason"> & { /** It holds also when nothing is listed: something may have changed all the same. */ always?: boolean };
/** Why files cannot go back: as a whole, or to one message. */
function whyNoSnapshot(s: Services, space: UserSpace, conversationId: string, eventId?: string): Why {
  const { workspaceId, missedSnapshots } = space.conversation(conversationId);
  const there = workspaceId !== null && s.workspaceExists(space, workspaceId);
  if (!there) return { why: "failed", reason: workspaceId === null ? "this conversation has no workspace" : "the workspace was deleted" };
  const store = space.storeFor(conversationId);
  const path = eventId === undefined ? store.path(conversationId) : [store.event(conversationId, eventId)];
  const events = new Set(path.map((event) => event.id));
  if (store.db.all("SELECT event_id, snapshot FROM checkpoints WHERE conversation_id = ?", conversationId).some((row) => events.has(String(row.event_id)) && !isUsable(s, String(row.snapshot)))) return { why: "failed", reason: oldKindReason, always: true };
  const miss = missedSnapshots.findLast((each) => events.has(each.eventId));
  if (miss) return { why: miss.missed, reason: miss.missed === "failed" ? miss.reason : "", always: true };
  const first = path.find((event) => event.kind === "user");
  if (first && Date.parse(first.at) < Date.now() - kept) return { why: "expired", reason: "", always: true };
  return { why: "failed", reason: "this server could not save any yet, or the reason was not kept" };
}
/** The refusal to put files back as they were at a message. */
export function cannotGoBack(s: Services, space: UserSpace, conversationId: string, eventId: string): UserError {
  const { why, reason } = whyNoSnapshot(s, space, conversationId, eventId);
  if (why === "too-large") return new UserError("not-found", "The workspace is larger than 2 GB or 200,000 files, so no state was saved.");
  if (why === "expired") return new UserError("not-found", "The state from then is over 30 days old and gone.");
  return new UserError("not-found", `No state was saved then: ${reason}`);
}

/** Each with whether it can be undone. Once the diffs together are too much to send, a file has only its counts. */
function shown(changes: (FileChange & { undo?: boolean })[], undo: boolean): ChangesOverview["changes"] {
  let left = mostDiffBytes;
  return changes.map((change) => {
    const bytes = Buffer.byteLength(JSON.stringify(change.diff));
    left -= bytes;
    return { undo, ...change, diff: left < 0 ? "" : change.diff };
  });
}

/** In a folder of the server's machine each file goes back by itself, because others work there too. */
async function offeredOverview(s: Services, space: UserSpace, conversationId: string): Promise<ChangesOverview> {
  try {
    const changes = shown(await offeredChanges(s, space, conversationId), true);
    const first = space.storeFor(conversationId).path(conversationId)[0];
    const isOld = !changes.length && first !== undefined && Date.parse(first.at) < Date.now() - kept && editsOf(space, conversationId).length > 0;
    return { source: "snapshots", why: changes.length ? "" : isOld ? "expired" : "nothing-yet", reason: "", since: null, rewind: false, changes };
  } catch (error) {
    // The folder is away, or not this person's any more. What their own conversation did can still be read.
    if (!(error instanceof UserError)) throw error;
    return { source: "edits", why: "not-here", reason: error.message, since: null, rewind: false, changes: shown(editsOf(space, conversationId), false) };
  }
}

export async function overviewOf(s: Services, space: UserSpace, conversationId: string): Promise<ChangesOverview> {
  if (isOffered(s, space, conversationId)) return offeredOverview(s, space, conversationId);
  const held = heldOf(s);
  if (held?.isHeld(space, conversationId)) {
    // Its computer keeps the states, and says whether it can go back to them.
    const { undo, changes } = await held.changes(space, conversationId);
    return { source: "snapshots", why: "", reason: "", since: null, rewind: undo, changes: shown(changes, undo) };
  }
  const from = baseline(s, space, conversationId);
  const checkpoints = from && checkpointsOf(s, space, conversationId);
  if (from && checkpoints) {
    const changes = shown(await checkpoints.changes(from.snapshot), true);
    return { source: "snapshots", why: changes.length ? "" : "nothing-yet", reason: "", since: from.since, rewind: true, changes };
  }
  const changes = shown(editsOf(space, conversationId), false);
  const { why, reason, always } = whyNoSnapshot(s, space, conversationId);
  return { source: "edits", ...(changes.length || always ? { why, reason } : { why: "nothing-yet", reason: "" }), since: null, rewind: false, changes };
}

export const overviewHandlers: Handlers = {
  "changes.overview": { run: ({ conversationId }, { space }, s) => overviewOf(s, space, conversationId) },
};

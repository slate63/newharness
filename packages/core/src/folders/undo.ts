import type { ChangesOverview, FileChange } from "@newharness/protocol";
import { UserError } from "../errors.ts";
import { editsOf } from "../files/overview.ts";
import { rootOf } from "../online/root.ts";
import type { Services } from "../server/services.ts";
import { describer, type Side } from "../snapshots/differences.ts";
import { sha256 } from "../storage/ids.ts";
import type { UserSpace } from "../users/space.ts";
import { type KeptRow, stateAt } from "../workfiles/kept.ts";
import { workFiles } from "../workfiles/workfiles.ts";
import { FileError, type WorkspaceFiles } from "../workspace/files.ts";

/*
 * Undo in a folder of the server's machine. Several people and their other programs change files there, so there are no states of the whole folder.
 * Each file goes back by itself, and only over what the conversation left in it. What others wrote is neither replaced nor shown.
 */

/** What a conversation made of one file: `before` is what it goes back to, `after` what the conversation left. */
type Net = KeptRow & { acts: Set<string> };

/** Longer than this no file is compared, because everybody on the server waits meanwhile. */
const longestMs = 200;
const largestShown = 1024 * 1024;

/** The workspace of a conversation, if it is such a folder. */
function placeOf(s: Services, space: UserSpace, conversationId: string): string | undefined {
  const { workspaceId } = space.conversation(conversationId);
  return workspaceId !== null && s.workspaceExists(space, workspaceId) && s.workspaceManager.offeredName(space, workspaceId) !== undefined ? workspaceId : undefined;
}
export const isOffered = (s: Services, space: UserSpace, conversationId: string): boolean => placeOf(s, space, conversationId) !== undefined;

/** One for each path. Where somebody else wrote between two changes, only what came after that counts, so that going back keeps what they wrote. */
function netsOf(rows: readonly (KeptRow & { act: string })[]): Map<string, Net> {
  const nets = new Map<string, Net>();
  for (const { act, ...row } of rows) {
    const net = nets.get(row.path);
    if (net?.undoable && row.undoable && net.after === row.before) { net.after = row.after; net.acts.add(act); }
    else nets.set(row.path, { ...row, from: null, acts: new Set([act]) });
  }
  return nets;
}
/** With the other names it had: what was moved goes back as a whole, so that it is never at both places or at none. */
function together(nets: ReadonlyMap<string, Net>, net: Net): Net[] {
  const group = new Set([net]);
  for (const one of group) for (const other of nets.values()) if (!group.has(other) && [...one.acts].some((act) => other.acts.has(act))) group.add(other);
  return [...group];
}
/** The hash of what is there, null for nothing, and "" for what is no file or cannot be looked at. */
async function hashNow(files: WorkspaceFiles, path: string): Promise<string | null> {
  try { return (await stateAt(files, path))?.hash ?? null; } catch (error) { if (error instanceof FileError) return ""; throw error; }
}

/** What a conversation and its helpers changed, each file against what it goes back to. */
export async function offeredChanges(s: Services, space: UserSpace, conversationId: string): Promise<ChangesOverview["changes"]> {
  const workspaceId = placeOf(s, space, conversationId);
  if (workspaceId === undefined) return [];
  const work = workFiles(s);
  // Throws when this person may not use the folder now.
  const files = s.workspaceManager.filesFor(space, workspaceId, "person");
  const nets = netsOf(work.ofConversation(space, workspaceId, conversationId));
  const missing = new Set(await work.missing(space, [...new Set([...nets.values()].flatMap(({ before }) => before ?? []))]));
  const describe = describer(longestMs);
  let recorded: Map<string, FileChange> | undefined;
  /** What the conversation itself wrote down. */
  const own = (path: string) => (recorded ??= new Map(editsOf(space, conversationId).map((change) => [change.path, change]))).get(path);
  const changes: ChangesOverview["changes"] = [];
  for (const net of [...nets.values()].toSorted((a, b) => (a.path < b.path ? -1 : 1))) {
    const { path, before, after, undoable } = net;
    if (undoable && before === after) continue;
    const now = await hashNow(files, path);
    if (undoable && now === before) continue;
    // Of what was only moved nothing is stored: it lies under its other name.
    const holder = before !== null && missing.has(before) ? together(nets, net).find((other) => other.after === before) : undefined;
    const undo = undoable && (before === null || !missing.has(before) || holder !== undefined);
    const status = after === null ? "deleted" : before === null && undoable ? "added" : "modified";
    /** Only what has this hash, because somebody else can write at any moment. */
    const side = async (at: string, hash: string): Promise<Side | undefined> => {
      const stat = await files.stat(at);
      return stat && { kind: stat.executable ? "run" : "file", size: stat.bytes, read: async () => { const bytes = await files.readBytes(at, largestShown); return sha256(bytes) === hash ? bytes : undefined; } };
    };
    let change: FileChange | undefined;
    if (undo && now === after) {
      try {
        const old: Side | undefined = before === null ? undefined : holder ? await side(holder.path, before) : { kind: net.executable ? "run" : "file", size: 0, read: () => work.read(space, before) };
        change = await describe(path, old, after === null ? undefined : await side(path, after));
      } catch (error) { if (!(error instanceof UserError)) throw error; /* It changed or went just now, or what was kept is damaged. */ }
    }
    // Somebody else changed it since. Their part is not this conversation's, so only what it wrote itself is shown.
    change ??= own(path) ?? { path, status, added: 0, removed: 0, binary: false, diff: "" };
    changes.push({ ...change, status, undo });
  }
  return changes;
}

/** Puts one file back, with its other names if it was moved, and gives their paths. Refused when it is no longer what the conversation left. */
export async function offeredRevert(s: Services, space: UserSpace, conversationId: string, path: string): Promise<string[]> {
  const workspaceId = placeOf(s, space, conversationId);
  const work = workFiles(s);
  const nets = workspaceId === undefined ? undefined : netsOf(work.ofConversation(space, workspaceId, conversationId));
  const net = nets?.get(path);
  if (workspaceId === undefined || !nets || !net) throw new UserError("not-found", "That file has not changed.");
  if ([...space.conversations.all(), ...space.incognitoConversations()].some(({ id }) => s.engine.isRunning(id) && rootOf(space, id) === conversationId)) throw new UserError("conflict", "Stop the agent before reverting its changes.");
  const files = s.workspaceManager.filesFor(space, workspaceId, "person");
  const open: Net[] = [];
  for (const each of together(nets, net)) if (each.before !== each.after && (await hashNow(files, each.path)) !== each.before) open.push(each);
  if (!open.includes(net) && net.undoable) throw new UserError("not-found", "That file has not changed.");
  if (open.some(({ undoable }) => !undoable) || !net.undoable) throw new UserError("conflict", "This was not kept, so it cannot be undone.");
  await work.putBack(space, workspaceId, open);
  return open.map((each) => each.path).toSorted();
}

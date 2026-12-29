import { forgetServers } from "../agreements/workspace-servers.ts";
import { atMost, entriesOf, writeArchive } from "../archive/archive.ts";
import { archivesOf } from "../archive/places.ts";
import { countedOnce, leaving, mostFiles, needFewer } from "../archive/sizes.ts";
import { walk } from "../archive/walk.ts";
import { hostsClosed } from "../conversation/closed-hosts.ts";
import { holdsWebText } from "../conversation/web-text.ts";
import { UserError } from "../errors.ts";
import { filesToTake, takeFiles } from "../files/keep.ts";
import { cannotGoBack } from "../files/overview.ts";
import { heldOf } from "../folders/held.ts";
import { isOffered, offeredChanges, offeredRevert } from "../folders/undo.ts";
import { helpersOf } from "../helpers/own.ts";
import { hooksChanged } from "../hooks/feature.ts";
import { hooksOf } from "../hooks/store.ts";
import { memoryChanged } from "./knowledge-handlers.ts";
import { needWorkflowsShown } from "../pulls/commit.ts";
import { webAtFirst } from "../online/switch.ts";
import { newId, now } from "../storage/ids.ts";
import type { UserSpace } from "../users/space.ts";
import type { Route } from "./http.ts";
import type { Handlers, Services } from "./services.ts";
import { checkpointsOf, type ConversationSnapshots, isUsable } from "./checkpoints.ts";
import { baseline, inUse, misplaced, rememberPlaces } from "./session-place.ts";
import { fromOwnPageOrKey } from "../web/origin.ts";
import { endTerminalsThere, leftPlace, mayMove } from "../workspace/engines/place.ts";
import { sayChanged } from "../workfiles/news.ts";
import { refuseKey } from "../workfiles/questions.ts";
import { workFiles } from "../workfiles/workfiles.ts";

/** Conversations whose files are being put back now. */
const goingBack = new Map<string, Promise<unknown>>();
/** Waited for before an incognito conversation is wiped: its states are what the files are put back from, and how they were before is kept there too. */
export async function wentBack(conversationId: string): Promise<void> { await goingBack.get(conversationId)?.catch(() => undefined); }

/** Why no files of this conversation's workspace may be put back now, or undefined. `except`: its own commands are about to be stopped. */
function atWork(s: Services, space: UserSpace, conversationId: string, except?: string): string | undefined {
  const { workspaceId } = space.conversation(conversationId);
  return s.engine.isRunning(conversationId) ? "Stop the agent first." : workspaceId ? inUse(s, space, workspaceId, except) : undefined;
}
/**
 * Puts all files back, or one, while nobody and no command works in the workspace and nothing new can begin. `refusal` is asked once that is so.
 * How the files are now is saved first, and listed so that it goes after 30 days like the others. When it cannot be saved, nothing is changed.
 * Gives the files that stay as they are because they could not be put back.
 */
async function putBack(s: Services, space: UserSpace, conversationId: string, snapshots: ConversationSnapshots, snapshot: string, refusal: () => string | undefined, path?: string): Promise<string[]> {
  const { workspaceId } = space.conversation(conversationId);
  return s.workspaceManager.alone(workspaceId ?? "", "putting files back", () => atWork(s, space, conversationId) ?? refusal(), async () => {
    const work = (async () => {
      const changed = (await snapshots.changes(snapshot)).map((change) => change.path);
      // Only what is listed as changed can be named, so the path cannot point elsewhere.
      if (path !== undefined && !changed.includes(path)) throw new UserError("not-found", "That file has not changed.");
      const before = await snapshots.take({ also: changed });
      if ("missed" in before) throw new UserError("unavailable", `The files as they are now could not be saved first, so nothing was changed. ${before.reason}`);
      space.storeFor(conversationId).db.run("INSERT INTO checkpoints (event_id, conversation_id, snapshot, at) VALUES (?, ?, ?, ?)", `rewind-${newId()}`, conversationId, before.snapshot, now());
      if (path === undefined) return snapshots.restore(snapshot);
      await snapshots.restoreFile(snapshot, path);
      return [];
    })();
    goingBack.set(conversationId, work);
    try { return await work; } finally { goingBack.delete(conversationId); }
  });
}
const mostNamed = 20;
/** The sentence about files that stay as they are, or none. */
export function notPutBack(failed: readonly string[]): string[] {
  if (!failed.length) return [];
  const more = failed.length - mostNamed;
  return [`${failed.length === 1 ? "1 file" : `${failed.length} files`} could not be put back: ${failed.slice(0, mostNamed).join(", ")}${more > 0 ? `, and ${more} more` : ""}.`];
}
/** So many entries of one folder are shown. One more is sent, which says that there are others. */
const mostEntries = 10_000;
const notCovered = ["Files the workspace ignores (such as installed packages) were left as they are.", "Anything commands did outside the workspace is not undone."];

/** Deletes a workspace with everything that belongs to it. Refused while an agent works there, or a feature needs it. `mayGo`: asked last, with every change held up; false leaves it there. */
export async function deleteWorkspace(s: Services, space: UserSpace, id: string, mayGo?: () => Promise<boolean>): Promise<boolean> {
  const needFree = () => {
    for (const refuse of s.workspaceManager.refuseDelete) {
      const reason = refuse(space, id);
      if (reason) throw new UserError("conflict", reason);
    }
  };
  needFree();
  const using = [...space.conversations.all(), ...space.incognitoConversations()].filter((conversation) => conversation.workspaceId === id);
  if (using.some((conversation) => s.engine.isRunning(conversation.id))) throw new UserError("conflict", "An agent is working in this workspace. Stop it first.");
  for (const conversation of using) await s.workspaces.close(conversation.id);
  // A program of the workspace could otherwise write into the folder while it is being removed.
  await s.connectors.stopOfWorkspace(space.id, id);
  // A feature can have begun to need it meanwhile.
  needFree();
  if (!await s.workspaceManager.delete(space, id, mayGo)) return false;
  await forgetServers(s, space, id);
  if (hooksOf(s).removePlace(space, id)) await hooksChanged(s, space);
  if (helpersOf(s).removePlace(space, id)) { s.bus.toUser(space.id, { type: "helpers.changed" }); memoryChanged(s, space); }
  if (s.projects.leaveWorkspace(space, id)) s.bus.toUser(space.id, { type: "projects.changed" });
  return true;
}

export const workspaceHandlers: Handlers = {
  "workspaces.list": { run: (_p, { space }, s) => s.workspaceManager.list(space) },
  "workspaces.create": {
    run: async ({ name, kind, url, branch, credential, offered }, { space }, s) => {
      // Its files take none of the person's room.
      if (kind === "offered") {
        if (!offered) throw new UserError("invalid", "Say which folder of the server's machine.");
        return s.workspaceManager.createOffered(space, offered, name);
      }
      await s.disk.ensureRoom(space.id);
      if (kind === "scratch") return s.workspaceManager.createScratch(space, name);
      if (!url) throw new UserError("invalid", "Give the repository's address.");
      return s.workspaceManager.clone(space, { name, url, branch, credential });
    },
  },
  "workspaces.update": { sensitive: ({ hosts }, _c) => hosts !== undefined && hosts.length > 0, run: async ({ id, ...change }, caller, s) => {
    const { space } = caller;
    const { commandsOn } = change;
    const before = s.workspaceManager.commandsOn(space, id);
    const moves = commandsOn !== undefined && mayMove(s, caller, id, commandsOn);
    if (moves) await endTerminalsThere(s, space, id);
    const updated = await s.workspaceManager.update(space, id, change);
    if (moves) leftPlace(s, space, id, before);
    if (change.trusted === false) await s.connectors.stopOfWorkspace(space.id, id);
    // Its servers go on when they are used next, or when a page that shows them asks for them again.
    else if (change.trusted) s.bus.toUser(space.id, { type: "connectors.changed" });
    return updated;
  } },
  "workspaces.instructions": { run: ({ id }, { space }, s) => s.workspaceManager.instructions(space, id) },
  "workspaces.hostChoices": { run: (_p, _c, s) => s.workspaceManager.hostChoices() },
  "workspaces.git": {
    run: async ({ id, action, credential, workflows }, caller, s) => {
      const { space } = caller;
      s.workspaceManager.needHere(space, id);
      let commit: string | null = null;
      if (action === "push") {
        // A push is what a person clicked in a browser.
        refuseKey(caller);
        // First, so that somebody else's workspace is refused as one that is not there.
        s.workspaceManager.folder(space, id);
        commit = await needWorkflowsShown(s, space, id, workflows);
      }
      return s.workspaceManager.gitAction(space, id, action, credential, commit);
    },
  },
  "workspaces.branches": { run: ({ id }, { space }, s) => s.workspaceManager.branches(space, id) },
  "workspaces.switchBranch": {
    run: ({ id, branch, create }, { space }, s) => {
      s.workspaceManager.folder(space, id);
      return s.workspaceManager.switchBranch(space, id, branch, create ?? false, () => {
        const reason = inUse(s, space, id);
        if (!reason) rememberPlaces(s, space, id);
        return reason;
      });
    },
  },
  "workspaces.files": { run: async ({ id, path }, { space }, s) => (await s.workspaceManager.browse(space, id, path)).slice(0, mostEntries + 1) },
  "workspaces.file": { run: ({ id, path }, { space }, s) => workFiles(s).look(space, id, path) },
  "workspaces.findFiles": { run: async ({ id, query }, { space }, s) => (await s.workspaceManager.files(space, id).search("names", query || "*", undefined, 50, AbortSignal.timeout(15_000))).hits },
  "workspaces.download": {
    run: async ({ id, path = "", leaveOut }, { space }, s) => {
      const { workspaceManager: manager } = s;
      // A single file of a folder on a computer is fetched only once, when it is sent.
      const isThere = manager.heldOf(space, id) !== undefined;
      if (isThere && (path === "" || (await manager.files(space, id).hash(path)) === null)) manager.needHere(space, id);
      const file = isThere ? undefined : await manager.open(space, id, path);
      await file?.close();
      if (file || isThere) {
        return s.tickets.issue(space.id, { name: path.split("/").at(-1) || "file", mediaType: "application/octet-stream", open: async () => {
          const opened = await manager.open(space, id, path);
          if (!opened) throw new UserError("not-found", "This file is no longer there.");
          try { return { bytes: (await opened.stat()).size, body: opened.createReadStream({ start: 0 }) }; } catch (error) { await opened.close(); throw error; }
        } });
      }
      const { root, below } = await manager.toArchive(space, id, path);
      needFewer((await countedOnce(s, space.id, root, { below, ...(leaveOut && { leaveOut }) })).files);
      const name = (below.split("/").at(-1) || manager.name(space, id)).replace(/[^\p{L}\p{N} ._-]/gu, "") || "workspace";
      const { free } = archivesOf(s).places.take(space.id);
      return s.tickets.issue(space.id, {
        name: `${name}.zip`, mediaType: "application/zip", done: free,
        // Looked at again, because it can have been deleted since.
        open: async () => writeArchive(atMost(entriesOf(walk((await manager.toArchive(space, id, path)).root, { below, skip: leaving(leaveOut) }), ""), mostFiles), new AbortController().signal),
      });
    },
  },
  "workspaces.delete": {
    run: async ({ id }, { space }, s) => { await deleteWorkspace(s, space, id); return {}; },
  },

  "changes.list": {
    run: async ({ conversationId }, { space }, s) => {
      if (isOffered(s, space, conversationId)) return (await offeredChanges(s, space, conversationId)).map(({ undo: _undo, ...change }) => change);
      const held = heldOf(s);
      if (held?.isHeld(space, conversationId)) return (await held.changes(space, conversationId)).changes;
      const from = baseline(s, space, conversationId)?.snapshot;
      return from ? ((await checkpointsOf(s, space, conversationId)?.changes(from)) ?? []) : [];
    },
  },
  "changes.revert": {
    run: async ({ conversationId, path }, { space }, s) => {
      if (s.engine.isRunning(conversationId)) throw new UserError("conflict", "Stop the agent before reverting its changes.");
      if (isOffered(s, space, conversationId)) {
        const paths = await offeredRevert(s, space, conversationId, path);
        s.engine.append(space, conversationId, "notice", { label: "reverted", text: `The user put ${paths.join(" and ")} back as before your changes. Read again what you rely on.` });
        s.bus.toOpen(space.id, conversationId, { type: "changes.changed", conversationId });
        sayChanged(s, space, space.conversation(conversationId).workspaceId as string, paths, "person");
        return (await offeredChanges(s, space, conversationId)).map(({ undo: _undo, ...change }) => change);
      }
      const held = heldOf(s);
      if (held?.isHeld(space, conversationId)) {
        await held.revert(space, conversationId, path);
        s.engine.append(space, conversationId, "notice", { label: "reverted", text: `The user put ${path} back as it was before this conversation. Read it again before you rely on it.` });
        s.bus.toOpen(space.id, conversationId, { type: "changes.changed", conversationId });
        return (await held.changes(space, conversationId)).changes;
      }
      const from = baseline(s, space, conversationId)?.snapshot;
      const checkpoints = checkpointsOf(s, space, conversationId);
      if (!from || !checkpoints) throw new UserError("not-found", "There is no snapshot to go back to.");
      await putBack(s, space, conversationId, checkpoints, from, () => (baseline(s, space, conversationId)?.snapshot === from ? undefined : "The workspace changed branch just now. Look at the changes again."), path);
      s.engine.append(space, conversationId, "notice", { label: "reverted", text: `The user put ${path} back as it was before this conversation. Read it again before you rely on it.` });
      s.bus.toOpen(space.id, conversationId, { type: "changes.changed", conversationId });
      return checkpoints.changes(from);
    },
  },
  "changes.rewind": {
    run: async ({ conversationId, eventId, what }, { space }, s) => {
      if (s.engine.isRunning(conversationId)) throw new UserError("conflict", "Stop the agent before rewinding.");
      const store = space.storeFor(conversationId);
      const event = store.event(conversationId, eventId);
      if (event.kind !== "user") throw new UserError("invalid", "Rewind to one of your own messages.");
      const notes: string[] = [];
      const failed: string[] = [];
      const held = heldOf(s);
      if (what !== "conversation" && held?.isHeld(space, conversationId)) {
        const busy = atWork(s, space, conversationId, conversationId);
        if (busy) throw new UserError("conflict", busy);
        await s.workspaces.opened(conversationId)?.close();
        await held.rewind(space, conversationId, eventId);
        notes.push(...notCovered);
      } else if (what !== "conversation") {
        if (isOffered(s, space, conversationId)) throw new UserError("refused", "In this folder, put single files back under Changes.");
        const reason = misplaced(s, space, conversationId, eventId);
        if (reason) throw new UserError("conflict", reason);
        const row = store.db.get("SELECT snapshot FROM checkpoints WHERE event_id = ?", eventId);
        const checkpoints = checkpointsOf(s, space, conversationId);
        if (!row || !checkpoints || !isUsable(s, String(row.snapshot))) throw cannotGoBack(s, space, conversationId, eventId);
        // Asked before this conversation's own commands are stopped, which would be for nothing.
        const busy = atWork(s, space, conversationId, conversationId);
        if (busy) throw new UserError("conflict", busy);
        await s.workspaces.opened(conversationId)?.close();
        failed.push(...notPutBack(await putBack(s, space, conversationId, checkpoints, String(row.snapshot), () => misplaced(s, space, conversationId, eventId))));
        notes.push(...failed, ...notCovered);
      }
      if (what !== "files") {
        const shown = s.engine.shownModel(space, conversationId);
        store.setHead(conversationId, event.parentId);
        s.bus.toOpen(space.id, conversationId, { type: "conversation.head", id: conversationId, head: event.parentId });
        s.engine.followBranch(space, conversationId, shown);
      } else s.engine.append(space, conversationId, "notice", { label: "rewound", text: `The user put the workspace's files back as they were at an earlier message. Read files again before you rely on them.${failed.map((each) => ` ${each}`).join("")}` });
      s.engine.announce(space, conversationId);
      s.bus.toOpen(space.id, conversationId, { type: "changes.changed", conversationId });
      return { head: store.head(conversationId), notes };
    },
  },
  "conversations.stopBackground": { run: async ({ id, handle }, { space }, s) => { await s.workspaces.for(space, space.conversation(id)).stopBackground(handle, "person"); s.sendWork(space, id); return {}; } },
  "conversations.approvePlan": {
    sensitive: ({ mode }) => mode === "auto-run",
    run: async ({ id, mode }, { space, by }, s) => {
      if (space.conversation(id).mode !== "plan") throw new UserError("conflict", "This conversation is not in plan mode.");
      const store = space.storeFor(id);
      const asked = () => store.path(id).findLast((event) => event.kind === "user")?.id;
      const before = asked();
      store.update(id, { mode });
      s.engine.announce(space, id);
      try {
        await s.engine.send(space, id, { text: "The plan is approved. Carry it out.", attachments: [] }, { notices: [{ label: "mode", text: `Plan mode is off. The permission mode is now "${mode}", so you can change files and run commands.` }], quiet: by.kind === "key" });
      } catch (error) {
        // The model was not told, so the plan still waits for an answer.
        if (asked() === before) { store.update(id, { mode: "plan" }); s.engine.announce(space, id); }
        throw error;
      }
      return {};
    },
  },
  "conversations.continueAsAgent": {
    run: async ({ id, workspaceId, files }, { space }, s) => {
      const chat = space.conversation(id);
      s.workspaceManager.folder(space, workspaceId);
      // Before the summary, which costs a request to a model.
      if (files) s.workspaceManager.needHere(space, workspaceId);
      const taken = files ? await filesToTake(s, space, id) : [];
      const summary = await s.engine.summarise(space, id);
      await takeFiles(s, space, workspaceId, taken);
      const agent = space.createConversation({ kind: "agent", pinned: false, incognito: chat.incognito, projectId: chat.projectId, workspaceId, model: chat.nextModel ?? chat.model, window: "agent", effort: chat.effort, mode: "ask", instructions: chat.instructions, title: chat.title, seed: summary, ...webAtFirst(s, space, chat.incognito), ...(holdsWebText(space, id) ? { webText: true } : {}), ...(hostsClosed(space, chat) ? { hostsClosed: true } : {}) });
      s.engine.announce(space, agent.id);
      return s.engine.withActivity(space, agent);
    },
  },
};

/** `POST /api/workspace?name=<file name>`: an uploaded folder or archive becomes a workspace. */
export const workspaceUpload = (s: Services): Route => async (request, response, url, signedIn) => {
  if (url.pathname !== "/api/workspace" || request.method !== "POST") return false;
  const answer = (status: number, body: unknown) => { response.writeHead(status, { "content-type": "application/json", "cache-control": "no-store" }).end(JSON.stringify(body)); return true; };
  const caller = fromOwnPageOrKey(s.config, request) ? signedIn() : undefined;
  if (!caller) return answer(401, { problem: "Sign in first." });
  const { space } = caller;
  return answer(200, await s.workspaceManager.upload(space, url.searchParams.get("name") ?? "upload.zip", request, { bytes: Number(request.headers["content-length"]), room: (bytes) => s.disk.ensureRoom(space.id, bytes, 60_000) }));
};

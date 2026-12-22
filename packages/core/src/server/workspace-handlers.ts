import { join } from "node:path";
import { UserError } from "../errors.ts";
import { newId, now } from "../storage/ids.ts";
import type { UserSpace } from "../users/space.ts";
import { Checkpoints } from "../workspace/checkpoints.ts";
import type { Route } from "./http.ts";
import type { Handlers, Services } from "./services.ts";
import { fromOwnPageOrKey } from "../web/origin.ts";

/** The snapshot store of one conversation. */
export function checkpointsOf(s: Services, space: UserSpace, conversationId: string): Checkpoints | undefined {
  const conversation = space.conversation(conversationId);
  if (conversation.kind !== "agent" || !conversation.workspaceId || !s.sandbox().available) return undefined;
  return new Checkpoints(s.workspaceManager.folder(space, conversation.workspaceId), join(space.conversationFolder(conversationId), "checkpoints"));
}
/** The git branch a conversation's workspace was moved to by someone else since it last worked there, or undefined. */
export function movedTo(s: Services, space: UserSpace, conversationId: string): string | undefined {
  const { kind, workspaceId, branch } = space.conversation(conversationId);
  // While it works, it may change the branch itself.
  if (kind !== "agent" || !workspaceId || branch === null || s.engine.isRunning(conversationId) || !s.workspaceExists(space, workspaceId)) return undefined;
  const now = s.workspaceManager.branch(space, workspaceId);
  return now === null || now === branch ? undefined : now;
}
/** Files of one branch must not be put back over those of another. */
function mustNotHaveMoved(s: Services, space: UserSpace, conversationId: string): void {
  const now = movedTo(s, space, conversationId);
  if (now) throw new UserError("conflict", `This conversation worked on the branch ${space.conversation(conversationId).branch}, and the workspace is on ${now} now. Switch back first.`);
}
export const branchNotice = "branch";
const isMove = (event: { kind: string; body: unknown }) => event.kind === "notice" && (event.body as { label?: string }).label === branchNotice;
/** The first snapshot on the current path, since the workspace last changed branch between two messages: what "changed in this session" is measured from. */
function baseline(space: UserSpace, conversationId: string): string | undefined {
  const store = space.storeFor(conversationId);
  const path = store.path(conversationId);
  for (const event of path.slice(path.findLastIndex(isMove) + 1)) {
    const row = event.kind === "user" ? store.db.get("SELECT snapshot FROM checkpoints WHERE event_id = ?", event.id) : undefined;
    if (row) return String(row.snapshot);
  }
  return undefined;
}
const notCovered = ["Files the workspace ignores (such as installed packages) were left as they are.", "Anything commands did outside the workspace is not undone."];

export const workspaceHandlers: Handlers = {
  "workspaces.list": { run: (_p, { space }, s) => s.workspaceManager.list(space) },
  "workspaces.create": {
    run: async ({ name, kind, url, branch, credential }, { space }, s) => {
      await s.disk.ensureRoom(space.id);
      if (kind === "scratch") return s.workspaceManager.createScratch(space, name);
      if (!url) throw new UserError("invalid", "Give the repository's address.");
      return s.workspaceManager.clone(space, { name, url, branch, credential });
    },
  },
  "workspaces.update": { sensitive: ({ hosts }, _c) => hosts !== undefined && hosts.length > 0, run: ({ id, ...change }, { space }, s) => s.workspaceManager.update(space, id, change) },
  "workspaces.hostChoices": { run: (_p, _c, s) => s.workspaceManager.hostChoices() },
  "workspaces.git": { run: ({ id, action, credential }, { space }, s) => s.workspaceManager.gitAction(space, id, action, credential) },
  "workspaces.branches": { run: ({ id }, { space }, s) => s.workspaceManager.branches(space, id) },
  "workspaces.switchBranch": {
    run: ({ id, branch, create }, { space }, s) => {
      s.workspaceManager.folder(space, id);
      const using = [...space.conversations.all(), ...space.incognitoConversations()].filter((conversation) => conversation.workspaceId === id);
      if (using.some((conversation) => s.engine.isRunning(conversation.id))) throw new UserError("conflict", "An agent is working in this workspace. Wait until it is done, or stop it first.");
      return s.workspaceManager.switchBranch(space, id, branch, create ?? false);
    },
  },
  "workspaces.files": { run: ({ id, path }, { space }, s) => s.workspaceManager.browse(space, id, path) },
  "workspaces.file": { run: ({ id, path }, { space }, s) => s.workspaceManager.file(space, id, path) },
  "workspaces.findFiles": { run: async ({ id, query }, { space }, s) => (await s.workspaceManager.files(space, id).search("names", query || "*", undefined, 50, AbortSignal.timeout(15_000))).hits },
  "workspaces.download": {
    run: async ({ id, path }, { user, space }, s) => {
      const name = s.workspaceManager.name(space, id).replace(/[^\p{L}\p{N} ._-]/gu, "") || "workspace";
      if (!path) return s.tickets.issue(user.id, { name: `${name}.zip`, mediaType: "application/zip", open: () => s.workspaceManager.archive(space, id) });
      const bytes = await s.workspaceManager.files(space, id).readBytes(path, 500_000_000);
      return s.tickets.issue(user.id, { name: path.split("/").at(-1) ?? "file", mediaType: "application/octet-stream", open: () => bytes });
    },
  },
  "workspaces.delete": {
    run: async ({ id }, { space }, s) => {
      const using = space.conversations.all().filter((conversation) => conversation.workspaceId === id);
      if (using.some((conversation) => s.engine.isRunning(conversation.id))) throw new UserError("conflict", "An agent is working in this workspace. Stop it first.");
      for (const conversation of using) await s.workspaces.close(conversation.id);
      await s.workspaceManager.delete(space, id);
      if (s.projects.leaveWorkspace(space, id)) s.bus.toUser(space.id, { type: "projects.changed" });
      return {};
    },
  },

  "changes.list": {
    run: async ({ conversationId }, { space }, s) => {
      const from = movedTo(s, space, conversationId) ? undefined : baseline(space, conversationId);
      return from ? ((await checkpointsOf(s, space, conversationId)?.changes(from)) ?? []) : [];
    },
  },
  "changes.revert": {
    run: async ({ conversationId, path }, { space }, s) => {
      if (s.engine.isRunning(conversationId)) throw new UserError("conflict", "Stop the agent before reverting its changes.");
      mustNotHaveMoved(s, space, conversationId);
      const from = baseline(space, conversationId);
      const checkpoints = checkpointsOf(s, space, conversationId);
      if (!from || !checkpoints) throw new UserError("not-found", "There is no snapshot to go back to.");
      // Only what is listed as changed can be named, so the path cannot point elsewhere.
      if (!(await checkpoints.changes(from)).some((change) => change.path === path)) throw new UserError("not-found", "That file has not changed.");
      await checkpoints.restoreFile(from, path);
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
      if (what !== "conversation") {
        mustNotHaveMoved(s, space, conversationId);
        const path = store.path(conversationId);
        if (path.slice(path.findIndex((each) => each.id === eventId) + 1).some(isMove)) throw new UserError("conflict", "The workspace changed to another branch after that message, so its files cannot be put back as they were then.");
        const row = store.db.get("SELECT snapshot FROM checkpoints WHERE event_id = ?", eventId);
        const checkpoints = checkpointsOf(s, space, conversationId);
        if (!row || !checkpoints) throw new UserError("not-found", "There is no snapshot from then: the workspace was over the 2 GB cap, or the snapshot was older than 30 days.");
        await s.workspaces.opened(conversationId)?.close();
        // How it was just before is kept too, and listed so that it goes after 30 days like the others.
        const before = await checkpoints.take();
        if (before) store.db.run("INSERT INTO checkpoints VALUES (?, ?, ?, ?)", `rewind-${newId()}`, conversationId, before, now());
        await checkpoints.restore(String(row.snapshot));
        notes.push(...notCovered);
      }
      if (what !== "files") {
        store.setHead(conversationId, event.parentId);
        s.bus.toOpen(space.id, conversationId, { type: "conversation.head", id: conversationId, head: event.parentId });
      } else s.engine.append(space, conversationId, "notice", { label: "rewound", text: "The user put the workspace's files back as they were at an earlier message. Read files again before you rely on them." });
      s.engine.announce(space, conversationId);
      s.bus.toOpen(space.id, conversationId, { type: "changes.changed", conversationId });
      return { head: store.head(conversationId), notes };
    },
  },
  "conversations.stopBackground": { run: async ({ id, handle }, { space }, s) => { await s.workspaces.for(space, space.conversation(id)).stopBackground(handle); s.sendWork(space, id); return {}; } },
  "conversations.approvePlan": {
    sensitive: ({ mode }) => mode === "auto-run",
    run: async ({ id, mode }, { space }, s) => {
      if (space.conversation(id).mode !== "plan") throw new UserError("conflict", "This conversation is not in plan mode.");
      const store = space.storeFor(id);
      const asked = () => store.path(id).findLast((event) => event.kind === "user")?.id;
      const before = asked();
      store.update(id, { mode });
      s.engine.announce(space, id);
      try {
        await s.engine.send(space, id, { text: "The plan is approved. Carry it out.", attachments: [] }, { notices: [{ label: "mode", text: `Plan mode is off. The permission mode is now "${mode}", so you can change files and run commands.` }] });
      } catch (error) {
        // The model was not told, so the plan still waits for an answer.
        if (asked() === before) { store.update(id, { mode: "plan" }); s.engine.announce(space, id); }
        throw error;
      }
      return {};
    },
  },
  "conversations.continueAsAgent": {
    run: async ({ id, workspaceId }, { space }, s) => {
      const chat = space.conversation(id);
      s.workspaceManager.folder(space, workspaceId);
      const summary = await s.engine.summarise(space, id);
      const agent = space.createConversation({ kind: "agent", pinned: false, incognito: chat.incognito, projectId: chat.projectId, workspaceId, model: chat.model, window: "agent", effort: chat.effort, mode: "ask", instructions: chat.instructions, title: chat.title, seed: summary });
      s.engine.announce(space, agent.id);
      return s.engine.withActivity(agent);
    },
  },
};

/** `POST /api/workspace?name=<file name>`: an uploaded folder or archive becomes a workspace. */
export const workspaceUpload = (s: Services): Route => async (request, response, url, signedIn) => {
  if (url.pathname !== "/api/workspace" || request.method !== "POST") return false;
  const answer = (status: number, body: unknown) => { response.writeHead(status, { "content-type": "application/json", "cache-control": "no-store" }).end(JSON.stringify(body)); return true; };
  const caller = fromOwnPageOrKey(s.config, request) ? signedIn() : undefined;
  if (!caller) return answer(401, { problem: "Sign in first." });
  return answer(200, await s.workspaceManager.upload(caller.space, url.searchParams.get("name") ?? "upload.zip", request));
};

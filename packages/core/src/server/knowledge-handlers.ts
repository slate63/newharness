import { createReadStream } from "node:fs";
import type { ProjectFile } from "@newharness/protocol";
import { largestAttachment } from "../attachments/attachments.ts";
import { notFound, UserError } from "../errors.ts";
import { modelName } from "../files/made.ts";
import { helpersOf } from "../helpers/own.ts";
import { hooksChanged } from "../hooks/feature.ts";
import { hooksOf } from "../hooks/store.ts";
import { isShelf, moveToShelf } from "../items/shelf.ts";
import type { UserSpace } from "../users/space.ts";
import { readBody } from "./body.ts";
import type { Route } from "./http.ts";
import type { Handlers, Services } from "./services.ts";
import { fromOwnPageOrKey } from "../web/origin.ts";

export const memoryChanged = (s: Services, space: UserSpace) => s.bus.toUser(space.id, { type: "memory.changed", proposals: s.memories.proposals(space) });
const projectsChanged = (s: Services, space: UserSpace) => s.bus.toUser(space.id, { type: "projects.changed" });

export const knowledgeHandlers: Handlers = {
  "projects.list": { run: (_p, { space }, s) => s.projects.list(space) },
  "projects.create": { run: ({ name, instructions }, { space }, s) => { const project = s.projects.create(space, name, instructions ?? ""); projectsChanged(s, space); return project; } },
  "projects.update": { run: ({ id, ...change }, { space }, s) => { s.projects.get(space, id); if (change.workspaceId) s.workspaceManager.folder(space, change.workspaceId); const project = s.projects.update(space, id, change); projectsChanged(s, space); return project; } },
  "projects.delete": {
    run: async ({ id, conversations, keepItems }, { user, space }, s) => {
      s.projects.get(space, id);
      for (const conversation of space.conversations.all().filter((entry) => entry.projectId === id)) {
        if (!conversations) { space.conversations.update(conversation.id, { projectId: null }); s.engine.announce(space, conversation.id); continue; }
        await s.engine.stop(conversation.id);
        await s.workspaces.close(conversation.id);
        if (keepItems) moveToShelf(s.panel, space, conversation.id);
        s.engine.forget(space, conversation.id);
        space.deleteConversation(conversation.id);
        s.bus.toUser(user.id, { type: "conversation.deleted", id: conversation.id });
      }
      s.skills.library(space).removeProject(id);
      // Before the project itself, whose end takes the rows along that say which secrets they have.
      if (hooksOf(s).removePlace(space, id)) await hooksChanged(s, space);
      s.projects.delete(space, id);
      if (helpersOf(s).removePlace(space, id)) { s.bus.toUser(space.id, { type: "helpers.changed" }); memoryChanged(s, space); }
      projectsChanged(s, space);
      return {};
    },
  },
  "projects.removeFile": { run: ({ id, fileId }, { space }, s) => { s.projects.removeFile(space, id, fileId); return {}; } },
  "projects.downloadFile": {
    run: ({ id, fileId }, { user, space }, s) => { const file = s.projects.original(space, id, fileId); return s.tickets.issue(user.id, { name: file.name, mediaType: "application/octet-stream", open: () => createReadStream(file.path) }); },
  },
  "attachments.remove": { run: ({ conversationId, id }, { space }, s) => { s.attachments.remove(space, conversationId, id); return {}; } },

  "memory.list": { run: async ({ query }, { space }, s) => (query?.trim() ? s.memories.search(space, query, 100) : s.memories.list(space)) },
  "memory.add": { run: ({ text }, { space }, s) => { const memory = s.memories.add(space, text, null); memoryChanged(s, space); return memory; } },
  "memory.edit": { run: ({ id, text }, { space }, s) => { const memory = s.memories.edit(space, id, text); memoryChanged(s, space); return memory; } },
  "memory.delete": { run: ({ id }, { space }, s) => { s.memories.delete(space, id); memoryChanged(s, space); return {}; } },
  "memory.forgetEverything": { run: (_p, { space }, s) => { s.memories.forgetEverything(space); memoryChanged(s, space); return {}; } },
  "memory.proposals": { run: (_p, { space }, s) => s.memories.proposals(space) },
  "memory.decide": {
    run: ({ id, accept, text }, { space }, s) => {
      const proposal = s.memories.decide(space, id, accept, text);
      memoryChanged(s, space);
      if (accept && proposal.scope === "project") projectsChanged(s, space);
      if (accept && proposal.helper) s.bus.toUser(space.id, { type: "helpers.changed" });
      return {};
    },
  },
};

/** Conversations already under way learn of a new reference file through an appended message; their prefix stays as it is. */
export function tellOfReferenceFile(s: Services, space: UserSpace, projectId: string, file: ProjectFile): void {
  const recent = Date.now() - 7 * 24 * 3600_000;
  for (const entry of space.conversations.list({ projectId })) {
    if (file.state !== "ready" || Date.parse(entry.updatedAt) < recent || s.engine.isRunning(entry.id) || !space.conversations.head(entry.id)) continue;
    s.engine.append(space, entry.id, "notice", { label: "new-file", text: `The user added the reference file ${modelName(file.name)} to this project. Search it with find, kind knowledge.` });
  }
}

/** `POST /api/upload` for a message's attachments and `POST /api/project-file` for reference files. */
export const fileUploads = (s: Services): Route => async (request, response, url, signedIn) => {
  if (request.method !== "POST" || (url.pathname !== "/api/upload" && url.pathname !== "/api/project-file")) return false;
  const answer = (status: number, body: unknown) => { response.writeHead(status, { "content-type": "application/json", "cache-control": "no-store" }).end(JSON.stringify(body)); return true; };
  const caller = fromOwnPageOrKey(s.config, request) ? signedIn() : undefined;
  if (!caller) return answer(401, { problem: "Sign in first." });
  const name = url.searchParams.get("name") ?? "file";
  if (Number(request.headers["content-length"] ?? 0) > largestAttachment) throw new UserError("invalid", "That file is larger than 100 MB.");
  if (url.pathname === "/api/project-file") {
    const projectId = url.searchParams.get("project") ?? "";
    const file = await s.projects.addFile(caller.space, projectId, name, await readBody(request, largestAttachment));
    tellOfReferenceFile(s, caller.space, projectId, file);
    return answer(200, file);
  }
  const conversation = url.searchParams.get("conversation") ?? "";
  caller.space.conversation(conversation);
  if (isShelf(caller.space, conversation)) throw notFound("conversation");
  return answer(200, await s.attachments.add(caller.space, conversation, name, url.searchParams.get("private") === "1", await readBody(request, largestAttachment)));
};

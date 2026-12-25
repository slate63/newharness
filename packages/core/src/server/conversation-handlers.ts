import { Attachment, type ModelRef, type ParsedParams, type PermissionMode, type User } from "@newharness/protocol";
import { lineComments } from "../comments/line-comments.ts";
import { withComments } from "../comments/send.ts";
import { contextLists } from "../conversation/context-lists.ts";
import type { SkillBefore } from "../conversation/engine.ts";
import { forkConversation } from "../conversation/fork.ts";
import { swarmNotice } from "../conversation/goal.ts";
import { asSource } from "../conversation/source.ts";
import { spokenNotice } from "../conversation/spoken.ts";
import type { EventOf, StoredConversation } from "../conversation/store.ts";
import { UserError } from "../errors.ts";
import { heldOf } from "../folders/held.ts";
import { resolveAbout } from "../items/about.ts";
import { moveToShelf } from "../items/shelf.ts";
import { webAtFirst, webChosen, webNotice } from "../online/switch.ts";
import { todoOn } from "../tools/todo.ts";
import { helperHint } from "../helpers/offer.ts";
import { mayUse, modeUnder } from "../helpers/kinds.ts";
import { helperFor, helperFromMessage, skillsAtFirst } from "../helpers/start.ts";
import { swarmFromMessage } from "../helpers/swarm.ts";
import { nobodyThere } from "../starts/present.ts";
import { toolHint } from "../tools/call-tool.ts";
import type { UserSpace } from "../users/space.ts";
import { runHere } from "../workspace/engines/place.ts";
import type { Handlers, Services } from "./services.ts";
import { wentBack } from "./workspace-handlers.ts";
import { workspaceCopies } from "../workspace/copies.ts";
import { copyWork } from "../workspace/copy-work.ts";

const planNotice = "Plan mode is on. Look and think, but change nothing: no edits and no commands. When you know enough, reply with a plan: what you will change, file by file, and how you will check it. The user will then approve it or ask for changes.";
export const modeNotice = (mode: PermissionMode) => ({ label: "mode", text: mode === "plan" ? planNotice : `The permission mode is now "${mode}".` });

/** What something new uses when it names no model: the person's own choice while it can be chosen, else what counts for everyone. */
export function newChatModel(s: Pick<Services, "connections">, space: UserSpace): ModelRef | undefined {
  const own = space.settings().newChat.model;
  // Only what this person may use is on the list.
  const listed = own && s.connections.list(space.id).find((each) => each.id === own.connectionId && each.enabled)?.models.find((each) => each.id === own.model);
  return listed && listed.purpose === "chat" && !listed.hidden ? own : s.connections.defaultModel(space.id);
}

/** The model of something new, and why there is none, for the person who begins it. */
export function modelForNew(s: Pick<Services, "connections">, user: User, space: UserSpace, chosen?: ModelRef): ModelRef {
  const model = chosen ?? newChatModel(s, space);
  if (!model) throw new UserError("unavailable", user.role === "administrator" ? "There is no model yet. Add one in Settings, under Models." : "There is no model yet. Ask your administrator to add one.");
  s.connections.get(user.id, model.connectionId);
  return model;
}
/** Names what may fit a message and that the model could overlook: skills, tools of MCP servers and helpers. */
export async function hintsFor(s: Services, space: UserSpace, conversation: StoredConversation, text: string): Promise<EventOf<"notice">["body"][]> {
  return [
    ...(mayUse(conversation, "activate_skill") ? await s.skills.hint(space, space.conversation(conversation.id), text) : []), ...(mayUse(conversation, "call_tool") ? toolHint(s.connectors, space.id, text, conversation.workspaceId) : []), ...(await helperHint(s, space, conversation, text)),
  ];
}

/** A conversation as a person begins one, or with a helper itself. What is left out is as they or the server have it. Nobody is told yet. */
export function newConversation(s: Services, user: User, space: UserSpace, input: ParsedParams<"conversations.create">, own?: Awaited<ReturnType<typeof helperFor>>): StoredConversation {
  const model = modelForNew(s, user, space, input.model ?? own?.model);
  const kind = input.kind;
  if (kind === "agent" && !s.features.has("agent")) throw new UserError("unavailable", "Agent conversations are not available yet.");
  if (input.projectId && !s.features.has("projects")) throw new UserError("unavailable", "Projects are not available yet.");
  if (input.projectId) s.projects.get(space, input.projectId);
  if (kind === "agent") {
    if (!input.workspaceId) throw new UserError("invalid", "Choose a workspace for the agent to work in.");
    s.workspaceManager.touch(space, (s.workspaceManager.folder(space, input.workspaceId), input.workspaceId));
  }
  return space.createConversation({
    kind, pinned: false, incognito: input.incognito ?? false, projectId: input.projectId ?? null, workspaceId: kind === "agent" ? (input.workspaceId ?? null) : null, model,
    window: input.window ?? kind, effort: input.effort ?? own?.helper.own.effort ?? space.settings().newChat.effort ?? "medium", mode: modeUnder(input.mode ?? "ask", own?.helper ?? null), instructions: input.instructions ?? "", ...(own ? { helper: own.helper } : {}), ...webAtFirst(s, space, input.incognito ?? false, input.web),
  });
}

/** Refuses work in a copy of its own where there can be none, before anything is made. */
export function needCopy(s: Services, space: UserSpace, kind: StoredConversation["kind"], workspaceId: string | null, incognito = false): void {
  if (kind !== "agent" || !workspaceId) throw new UserError("invalid", "Only agent work in a workspace can have a copy of its own.");
  workspaceCopies(s).refuse(space, workspaceId, incognito);
}

export const conversationHandlers: Handlers = {
  "conversations.list": {
    run: ({ archived, projectId }, { space }, s) => {
      const stored = space.conversations.list({ archived, projectId });
      // Agent jobs have a view of their own. A job that is a chat stands here like any other.
      const jobs = new Set(space.db.all("SELECT conversation_id FROM jobs").map((row) => String(row.conversation_id)));
      const incognito = archived || projectId ? [] : space.incognitoConversations().filter((conversation) => !conversation.parentId);
      const hadGoal = s.engine.withGoals(space);
      return [...incognito, ...stored.filter((conversation) => conversation.kind !== "agent" || !jobs.has(conversation.id))].map((conversation) => s.engine.withActivity(space, conversation, hadGoal));
    },
  },
  "conversations.create": {
    sensitive: ({ mode, kind }) => kind === "agent" && mode === "auto-run",
    run: async (input, { user, space }, s) => {
      const own = input.helper && (await helperFor(s, space, input, input.helper));
      if (input.ownCopy) needCopy(s, space, input.kind, input.workspaceId ?? null, input.incognito);
      const conversation = newConversation(s, user, space, input, own);
      if (input.ownCopy) copyWork(s).begin(space, conversation.id);
      s.engine.announce(space, conversation.id);
      return s.engine.withActivity(space, conversation);
    },
  },
  "conversations.open": { run: ({ id, afterSeq }, { space, open }, s) => { const view = s.engine.view(space, id, afterSeq); open.add(id); return view; } },
  "conversations.close": {
    run: async ({ id }, { user, space, open }, s) => {
      open.delete(id);
      // Closing the last window on an incognito conversation ends it.
      if (space.incognitoConversations().some((entry) => entry.id === id) && !s.bus.isOpen(user.id, id)) {
        await s.engine.stop(id);
        await s.workspaces.close(id);
        await wentBack(id);
        s.engine.forget(space, id);
        space.deleteConversation(id);
        s.bus.toUser(user.id, { type: "conversation.deleted", id });
      }
      return {};
    },
  },
  "conversations.update": {
    sensitive: ({ id, mode }, { space }) => mode === "auto-run" && space.conversation(id).mode !== "auto-run",
    run: ({ id, web, model, ...change }, { space }, s) => {
      const store = space.storeFor(id);
      if (change.projectId) s.projects.get(space, change.projectId);
      const before = store.get(id);
      // Agent work with a helper itself never has more rights than its file gives.
      const mode = change.mode && modeUnder(change.mode, before.helper);
      const wanted = { ...Object.fromEntries(Object.entries(change).filter(([, value]) => value !== undefined)), ...webChosen(s, web), ...(mode ? { mode } : {}) };
      if (model) s.engine.chooseModel(space, id, model);
      store.update(id, wanted);
      if (mode) s.engine.passOnMode(space, id);
      if (mode && mode !== before.mode && before.kind === "agent" && store.head(id)) {
        s.engine.append(space, id, "notice", modeNotice(mode));
      }
      const notice = web === undefined ? undefined : webNotice(space, id);
      if (notice) s.engine.append(space, id, "notice", notice);
      s.engine.announce(space, id);
      return s.engine.withActivity(space, store.get(id));
    },
  },
  "conversations.delete": {
    run: async ({ id, keepItems }, { user, space }, s) => {
      space.conversation(id);
      await s.jobs.leaveConversation(space, id);
      await s.engine.stop(id);
      await s.workspaces.close(id);
      await wentBack(id);
      if (keepItems) moveToShelf(s.panel, space, id);
      s.engine.forget(space, id);
      space.deleteConversation(id);
      s.bus.toUser(user.id, { type: "conversation.deleted", id });
      return {};
    },
  },
  "conversations.send": {
    run: withComments(async ({ id, text, attachments, parentId, about: marked, spoken }, { space, by }, s, along) => {
      if (!text.trim() && !attachments?.length) throw new UserError("invalid", "Write a message first.");
      const store = space.storeFor(id);
      const conversation = store.get(id);
      if (spoken && conversation.kind !== "chat") throw new UserError("refused", "Talking works only in a chat.");
      // First of all, so that nothing has begun when it is refused.
      heldOf(s)?.needReady(space, id);
      const about = marked && resolveAbout(space, s.panel, id, marked);
      s.skills.retire(space, conversation, (parentId === undefined && s.engine.takesMessages(id)) || todoOn(store.path(id)).some((item) => item.state !== "done"));
      const files = (attachments ?? []).map((entry) => Attachment.parse(store.attachment(id, entry)));
      const started = await s.skills.fromMessage(space, conversation, text);
      const planning = conversation.mode === "plan" && !store.path(id).some((event) => event.kind === "user") ? [modeNotice("plan")] : [];
      const prompt = started ? undefined : /^\/([a-z0-9-]+):([\w./-]+)(?:\s+([\s\S]*))?$/i.exec(text.trim());
      const prompted = prompt && (await s.connectors.prompt(space.id, prompt[1] as string, prompt[2] as string, prompt[3] ?? "", conversation.workspaceId));
      const start = started?.start ?? (prompted === undefined && !started ? await helperFromMessage(s, space, conversation, text, files) : undefined);
      const swarm = started || prompted ? undefined : swarmFromMessage(s, space, conversation, text);
      const notices = started?.notices ?? (prompted ? [{ label: `prompt:${prompt[1]}:${prompt[2]}`, text: `The user started a prompt that comes from an MCP server. Its text:\n${asSource(prompt[1] as string, prompted)}` }] : start ? [] : swarm ? [swarmNotice] : await hintsFor(s, space, conversation, text));
      const body = { text, attachments: files, ...(started ? { skill: started.skill } : {}), ...(start ? { start } : {}), ...(swarm ? { swarm } : {}), ...(about ? { about } : {}) };
      const all = [...planning, ...(await skillsAtFirst(s, space, conversation)), ...notices, ...along.notices, ...(spoken ? [spokenNotice] : [])];
      // One that runs apart does not become one of the conversation's own, so there is nothing to put back.
      const skill = !started || started.start ? undefined : {
        name: started.skill, before: conversation.retiredSkills.includes(started.skill) ? "retired" as const : conversation.skills.some((entry) => entry.name === started.skill) ? "active" as const : "none" as const,
        restore: (before: SkillBefore) => { s.skills.restore(space, id, started.skill, before); s.engine.announce(space, id); s.engine.sendContext(space, id); },
      };
      // Before it is there, so that what the work asks from now on reaches them.
      if (by.kind === "session" && !conversation.attended && nobodyThere(space, id)) store.update(id, { attended: true });
      const eventId = await s.engine.deliver(space, id, body, { parentId, notices: all, skill, quiet: by.kind === "key", eventId: along.eventId });
      if (started) s.engine.announce(space, id);
      return { eventId };
    }),
  },
  "conversations.unsend": { run: ({ id, eventId }, { space }, s) => { s.engine.takeBack(space, id, eventId); lineComments(s).takenBack(space, id, eventId); return {}; } },
  "conversations.fork": {
    // As for a new conversation in that mode.
    sensitive: ({ id }, { space }) => { const { kind, mode } = space.conversation(id); return kind === "agent" && mode === "auto-run"; },
    run: async ({ id, ownCopy }, { space }, s) => {
      const { kind, workspaceId, incognito } = space.conversation(id);
      if (ownCopy) needCopy(s, space, kind, workspaceId, incognito);
      const fork = await forkConversation(space, id, (bytes) => s.disk.ensureRoom(space.id, bytes));
      if (ownCopy) copyWork(s).begin(space, fork.id);
      s.engine.announce(space, fork.id);
      return s.engine.withActivity(space, fork);
    },
  },
  "conversations.regenerate": {
    run: async ({ id, eventId, model }, { space, by }, s) => {
      heldOf(s)?.needReady(space, id);
      await s.engine.regenerate(space, id, eventId, model, { quiet: by.kind === "key" });
      return {};
    },
  },
  "conversations.selectBranch": { run: ({ id, eventId }, { space }, s) => ({ head: s.engine.selectBranch(space, id, eventId) }) },
  "conversations.stop": { run: async ({ id }, { space }, s) => { space.conversation(id); await s.engine.stop(id); return {}; } },
  "conversations.setGoal": { run: ({ id, goal }, { space }, s) => { s.engine.setGoal(space, id, goal); return {}; } },
  "conversations.openHelper": { run: (helper, { space, open }, s) => { space.conversation(helper.id); return s.helperBoards.open(space.id, helper, open); } },
  "conversations.closeHelper": { run: (helper, { open }, s) => { s.helperBoards.close(helper, open); return {}; } },
  "conversations.stopHelper": { run: async (helper, { space }, s) => { space.conversation(helper.id); await s.helperBoards.stop(space.id, helper); return {}; } },
  "conversations.compact": { run: async ({ id, keep }, { space }, s) => { await s.engine.compactNow(space, id, keep); return {}; } },
  "conversations.answer": {
    sensitive: ({ id, requestId, answer }, _caller, s) => {
      if ((answer.kind !== "permission" && answer.kind !== "change") || !answer.allow) return false;
      const request = s.engine.pendingRequest(id, requestId);
      if (answer.kind === "change") return request?.kind === "change" && request.needsPassword;
      // Allowing a host opens a route, so it needs the password like a standing rule does.
      return answer.always === true || (request?.kind === "permission" && request.tool === "network");
    },
    run: ({ id, requestId, answer }, caller, s) => {
      const { space, by } = caller;
      // These cards are there so that a person looks. A program that holds a key can make the same change itself, within what its key may do.
      const forPerson = () => { const request = s.engine.pendingRequest(id, requestId); return request?.kind === "permission" && request.personOnly === true; };
      space.conversation(id);
      if (by.kind !== "session" && (answer.kind === "change" || (answer.kind === "permission" && answer.allow && forPerson()))) throw new UserError("refused", "Only a person can answer this, in a browser.");
      const request = s.engine.pendingRequest(id, requestId);
      if (answer.kind === "device" && request?.kind === "device") {
        const { here, allow, feedback = "" } = answer;
        if (request.asking ? allow === undefined || here !== undefined : here === undefined || allow !== undefined) throw new UserError("invalid", "That answer does not fit the question.");
        if (request.asking) {
          if (by.kind !== "session") throw new UserError("refused", by.kind === "key" ? "An API key cannot answer this." : "Only a person can answer this, in a browser.");
          // Goes to the computer first: when it cannot count there any more, the card stays or is gone already, and the person hears why.
          heldOf(s)?.questions.answer(space, request.asking, allow === true, feedback);
        } else if (here) runHere(s, caller, id, request.device.id);
      }
      s.engine.answer(space, id, requestId, answer);
      return {};
    },
  },
  "conversations.performance": {
    run: ({ id }, { space }) => {
      const labels = { prefix: "Prompt rebuilt", trim: "Old results collapsed", assistant: "Reply" } as Record<string, string>;
      return space.storeFor(id).path(id).filter((event) => event.kind in labels).map((event) => ({
        at: event.at, label: event.kind === "prefix" ? `Prompt rebuilt: ${event.body.reason}` : (labels[event.kind] as string), usage: event.kind === "assistant" ? (event.body.usage ?? null) : null, times: event.kind === "assistant" ? (event.body.times ?? null) : null,
      }));
    },
  },
  "conversations.contextLists": { run: ({ id }, { space }, s) => contextLists(s, space, id) },
  search: { run: ({ query }, { space }) => space.conversations.search(query) },
};

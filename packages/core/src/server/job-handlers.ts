import { webChosen } from "../online/switch.ts";
import { startsOf } from "../starts/starts.ts";
import { modeNotice, needCopy } from "./conversation-handlers.ts";
import type { UserSpace } from "../users/space.ts";
import { copyWork } from "../workspace/copy-work.ts";
import type { Handlers, Services } from "./services.ts";

/** Whether it uses MCP tools without asking. The person agreed to them for one task in one workspace, and both can be changed here. */
const namesTools = (s: Services, space: UserSpace, id: string): boolean => startsOf(s).get(space, id).tools.length > 0;

export const jobHandlers: Handlers = {
  "jobs.list": { run: (_p, { space }, s) => s.jobs.list(space) },
  "jobs.create": { sensitive: ({ mode }) => mode === "auto-run", run: (input, { user, space }, s) => { if (input.model) s.connections.get(user.id, input.model.connectionId); webChosen(s, input.web);
    if (input.ownCopy) needCopy(s, space, "agent", input.workspaceId);
    const job = s.jobs.create(space, { ...input, kind: "agent" });
    if (input.ownCopy) copyWork(s).begin(space, job.conversationId);
    return job;
  } },
  "jobs.pause": { run: ({ id }, { space }, s) => s.jobs.pause(space, id) },
  "jobs.resume": { run: ({ id }, { space }, s) => s.jobs.resume(space, id) },
  "jobs.cancel": { run: ({ id }, { space }, s) => s.jobs.cancel(space, id) },
  "jobs.setMode": {
    sensitive: ({ id, mode }, { space }, s) => mode === "auto-run" && s.jobs.get(space, id).mode !== "auto-run",
    run: ({ id, mode }, { space }, s) => {
      const { conversationId, mode: before } = s.jobs.get(space, id);
      space.conversations.update(conversationId, { mode });
      s.engine.passOnMode(space, conversationId);
      if (mode !== before && space.conversations.head(conversationId)) s.engine.append(space, conversationId, "notice", modeNotice(mode));
      const job = s.jobs.get(space, id);
      s.bus.toUser(space.id, { type: "job.changed", job });
      return job;
    },
  },
  "jobs.move": { run: ({ id, position }, { space }, s) => s.jobs.move(space, id, position) },
  "jobs.delete": {
    run: async ({ id }, { space }, s) => {
      const conversation = s.jobs.delete(space, id);
      await s.workspaces.close(conversation);
      s.engine.forget(space, conversation);
      space.deleteConversation(conversation);
      s.bus.toUser(space.id, { type: "conversation.deleted", id: conversation });
      return {};
    },
  },
  "jobs.follow": { run: ({ id, afterSeq }, { space }, s) => s.jobs.events(space, id, afterSeq) },
  "schedules.list": { run: (_p, { space }, s) => startsOf(s).schedules(space) },
  "schedules.save": { sensitive: ({ id, mode, enabled }, { space }, s) => enabled && (mode === "auto-run" || (id !== undefined && namesTools(s, space, id))), run: (input, { user, space }, s) => { if (input.model) s.connections.get(user.id, input.model.connectionId); webChosen(s, input.web); return startsOf(s).saveSchedule(space, input); } },
  "schedules.delete": { run: ({ id }, { space }, s) => { startsOf(s).delete(space, startsOf(s).schedule(space, id).id); return {}; } },
  "schedules.runNow": { sensitive: ({ id }, { space }, s) => startsOf(s).schedule(space, id).mode === "auto-run" || namesTools(s, space, id), run: ({ id }, { space }, s) => startsOf(s).runSchedule(space, id) },
};

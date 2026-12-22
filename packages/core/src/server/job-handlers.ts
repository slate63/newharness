import { planNotice } from "./conversation-handlers.ts";
import type { Handlers } from "./services.ts";

export const jobHandlers: Handlers = {
  "jobs.list": { run: (_p, { space }, s) => s.jobs.list(space) },
  "jobs.create": { sensitive: ({ mode }) => mode === "auto-run", run: (input, { user, space }, s) => { if (input.model) s.connections.get(user.id, input.model.connectionId); return s.jobs.create(space, input); } },
  "jobs.pause": { run: ({ id }, { space }, s) => s.jobs.pause(space, id) },
  "jobs.resume": { run: ({ id }, { space }, s) => s.jobs.resume(space, id) },
  "jobs.cancel": { run: ({ id }, { space }, s) => s.jobs.cancel(space, id) },
  "jobs.setMode": {
    sensitive: ({ id, mode }, { space }, s) => mode === "auto-run" && s.jobs.get(space, id).mode !== "auto-run",
    run: ({ id, mode }, { space }, s) => {
      const { conversationId, mode: before } = s.jobs.get(space, id);
      space.conversations.update(conversationId, { mode });
      s.engine.passOnMode(space, conversationId);
      if (mode !== before && space.conversations.head(conversationId) && !s.engine.isRunning(conversationId)) s.engine.append(space, conversationId, "notice", { label: "mode", text: mode === "plan" ? planNotice : `The permission mode is now "${mode}".` });
      const job = s.jobs.get(space, id);
      s.bus.toUser(space.id, { type: "job.changed", job });
      return job;
    },
  },
  "jobs.move": { run: ({ id, position }, { space }, s) => s.jobs.move(space, id, position) },
  "jobs.delete": {
    run: async ({ id }, { space }, s) => { const conversation = s.jobs.delete(space, id); await s.workspaces.close(conversation); space.deleteConversation(conversation); return {}; },
  },
  "jobs.follow": { run: ({ id, afterSeq }, { space }, s) => s.jobs.events(space, id, afterSeq) },
  "schedules.list": { run: (_p, { space }, s) => s.jobs.schedules(space) },
  "schedules.save": { sensitive: ({ mode, enabled }) => mode === "auto-run" && enabled, run: (input, { user, space }, s) => { if (input.model) s.connections.get(user.id, input.model.connectionId); return s.jobs.saveSchedule(space, input); } },
  "schedules.delete": { run: ({ id }, { space }, s) => { s.jobs.deleteSchedule(space, id); return {}; } },
  "schedules.runNow": { sensitive: ({ id }, { space }, s) => s.jobs.schedules(space).find((entry) => entry.id === id)?.mode === "auto-run", run: ({ id }, { space }, s) => s.jobs.runSchedule(space, id) },
};

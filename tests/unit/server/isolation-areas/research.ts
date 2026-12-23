import { expect } from "vitest";
import { researchOf } from "../../../../packages/core/src/research/research.ts";
import type { IsolationArea } from "./index.ts";

const plan = { title: "Zanzibar", questions: [], parts: [{ text: "zanzibar", queries: ["zanzibar"] }] };

export const area: IsolationArea = {
  own: async (ada, made, server) => {
    researchOf(server.core.services).steps = { plan: async () => plan, work: () => Promise.reject(new Error("Nobody accepted the plan.")) };
    await ada.confirmed("web.saveSettings", { provider: "wikipedia" });
    const { id } = await ada.call("research.start", { conversationId: null, question: "What is zanzibar?", size: "short", askFirst: true });
    // It waits for her, so whoever answered in her place would be seen.
    await expect.poll(async () => (await ada.call("research.get", { id })).state).toBe("asking");
    made.research = id;
  },
  attacks: ({ research: id, conversation: conversationId }) => ({
    "research.start": { conversationId, question: "What is there?", size: "short" }, "research.answer": { id, plan }, "research.pause": { id }, "research.resume": { id }, "research.finishNow": { id }, "research.cancel": { id }, "research.get": { id },
  }),
  ownOnly: ["research.list"],
};

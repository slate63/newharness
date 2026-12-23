import type { IsolationArea } from "./index.ts";

const start = { name: "x", enabled: false, when: { kind: "once", at: "2030-01-01T00:00:00Z" }, does: { kind: "tell" }, prompt: "", model: null, ifStillGoing: "skip", withLast: false, tellMe: "always", whenAsked: "wait", tools: [] } as const;

export const area: IsolationArea = {
  own: async (ada, made) => { made.start = (await ada.call("starts.save", { start: { ...start, tools: [], name: "Zanzibar", prompt: "zanzibar" } })).id; },
  attacks: (made) => ({ "conversations.goOn": { id: made.conversation }, "starts.history": { id: made.start }, "starts.save": { id: made.start, start }, "starts.delete": { id: made.start }, "starts.runNow": { id: made.start }, "starts.newSecret": { id: made.start } }),
  ownOnly: ["starts.list"],
};

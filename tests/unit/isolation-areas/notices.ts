import type { IsolationArea } from "./index.ts";

export const area: IsolationArea = { own: async () => {}, attacks: ({ conversation }) => ({ "presence.set": { looking: true, conversationId: conversation } }), ownOnly: [] };

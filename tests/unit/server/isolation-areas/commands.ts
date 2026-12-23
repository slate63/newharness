import type { IsolationArea } from "./index.ts";

export const area: IsolationArea = { own: async () => {}, attacks: ({ conversation }) => ({ "background.output": { conversationId: conversation, handle: "bg1" } }), ownOnly: [] };

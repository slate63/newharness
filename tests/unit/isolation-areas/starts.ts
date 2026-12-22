import type { IsolationArea } from "./index.ts";

export const area: IsolationArea = { own: async () => {}, attacks: (made) => ({ "conversations.goOn": { id: made.conversation } }), ownOnly: [] };

import type { IsolationArea } from "./index.ts";

export const area: IsolationArea = { own: async () => {}, attacks: ({ conversation, workspace }) => ({ "background.output": { conversationId: conversation, handle: "bg1" }, "workspaces.clearCopy": { id: workspace } }), ownOnly: [] };

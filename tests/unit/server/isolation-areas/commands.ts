import type { IsolationArea } from "./index.ts";

export const area: IsolationArea = { own: async () => {}, attacks: ({ conversation, workspace, connector, device }) => ({ "background.output": { conversationId: conversation, handle: "bg1" }, "workspaces.clearCopy": { id: workspace }, "connectors.runOn": { id: connector, device } }), ownOnly: [] };

import type { IsolationArea } from "./index.ts";

export const area: IsolationArea = {
  own: async (ada, made) => {
    const { id } = await ada.call("conversations.create", { kind: "agent", workspaceId: made.workspace, mode: "accept-edits" });
    await ada.say(id, "write a file about zanzibar");
    made.fileMaker = id;
    made.madeFile = (await ada.call("files.list", { conversationId: id })).files[0]?.id as string;
  },
  attacks: ({ workspace, fileMaker, madeFile }) => ({
    "workspaces.servers": { id: workspace }, "workspaces.addServer": { id: workspace, key: "db", hash: "0".repeat(64), values: {} }, "workspaces.declineServer": { id: workspace, key: "db", hash: "0".repeat(64) },
    "workspaces.sizes": { id: workspace }, "changes.overview": { conversationId: fileMaker }, "files.list": { conversationId: fileMaker }, "files.text": { conversationId: fileMaker, id: madeFile }, "files.download": { conversationId: fileMaker, id: madeFile },
    "files.keep": { conversationId: fileMaker, id: madeFile, to: { panel: true } }, "files.attach": { conversationId: fileMaker, id: madeFile },
  }),
  ownOnly: ["account.exportSizes"],
};

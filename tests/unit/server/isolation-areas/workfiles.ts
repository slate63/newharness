import type { IsolationArea } from "./index.ts";

export const area: IsolationArea = {
  own: async (ada, made) => {
    const saved = await ada.call("workspaces.saveFile", { id: made.workspace, path: "own/zanzibar.md", text: "zanzibar", base: null });
    made.fileAct = saved.saved ? saved.act : "";
  },
  attacks: ({ workspace: id, fileAct }) => ({
    "workspaces.saveFile": { id, path: "own/mine.md", text: "x", base: null }, "workspaces.makeFolder": { id, path: "mine" }, "workspaces.move": { id, from: "own/zanzibar.md", to: "x.md" },
    "workspaces.remove": { id, path: "own/zanzibar.md", everything: true, forGood: true }, "workspaces.fileHistory": { id, path: "own/zanzibar.md" }, "workspaces.undoFile": { id, act: fileAct },
  }),
  ownOnly: [],
};

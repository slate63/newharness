import type { IsolationArea } from "./index.ts";

export const area: IsolationArea = {
  own: async (ada, made) => {
    const text = "---\nname: zanzibar\ndescription: Knows zanzibar\n---\nLook for zanzibar.";
    made.helper = (await ada.call("helpers.save", { text })).id;
    made.projectHelper = (await ada.call("helpers.save", { text, projectId: made.project })).id;
  },
  attacks: ({ project, workspace, helper, projectHelper }) => ({
    "helpers.list": { projectId: project, workspaceId: workspace }, "helpers.read": { id: helper },
    "helpers.save": { id: helper, text: "---\nname: mine\ndescription: x\n---\nx" }, "helpers.update": { id: projectHelper, enabled: false }, "helpers.delete": { id: helper },
    "helpers.tryChoice": { text: "Look for zanzibar", projectId: project, workspaceId: workspace },
  }),
  ownOnly: [],
};

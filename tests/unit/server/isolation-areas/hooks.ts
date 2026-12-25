import type { IsolationArea } from "./index.ts";

const hook = { name: "zanzibar", point: "start" as const, tools: [], pattern: "", in: "both" as const, action: { kind: "note" as const, text: "zanzibar" }, seconds: null, required: false };

export const area: IsolationArea = {
  own: async (ada, made) => {
    made.hook = (await ada.call("hooks.save", { hook })).id;
    made.projectHook = (await ada.call("hooks.save", { hook, projectId: made.project })).id;
  },
  attacks: ({ project, workspace, hook: own, projectHook }) => ({
    "hooks.list": { projectId: project, workspaceId: workspace }, "hooks.read": { id: own }, "hooks.save": { id: own, hook: { ...hook, name: "mine" } },
    "hooks.update": { id: projectHook, enabled: false }, "hooks.agree": { id: own, hash: "x" }, "hooks.delete": { id: own }, "hooks.try": { id: projectHook, workspaceId: workspace },
  }),
  ownOnly: [],
};

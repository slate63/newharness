import type { IsolationArea } from "./index.ts";

export const area: IsolationArea = { own: async () => {}, attacks: ({ workspace: id }) => ({
  "workspaces.copy": { id }, "workspaces.compare": { id }, "workspaces.bringBack": { id, stamp: "", way: "files", choices: {} }, "workspaces.refresh": { id, stamp: "" },
}), ownOnly: [] };

import type { IsolationArea } from "./index.ts";

export const area: IsolationArea = { own: async () => {}, attacks: ({ workspace: id }) => ({ "workspaces.copy": { id } }), ownOnly: [] };

import type { IsolationArea } from "./index.ts";

export const area: IsolationArea = { own: async () => {}, attacks: (made) => ({ "workspaces.servers": { id: made.workspace } }), ownOnly: [] };

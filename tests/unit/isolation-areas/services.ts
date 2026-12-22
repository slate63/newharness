import type { IsolationArea } from "./index.ts";

export const area: IsolationArea = { own: async () => {}, attacks: (made) => ({ "connectors.finishSignIn": { id: made.connector, address: "http://localhost:47813/return?code=x&state=y" } }), ownOnly: [] };

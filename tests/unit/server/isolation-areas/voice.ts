import type { IsolationArea } from "./index.ts";

export const area: IsolationArea = { own: async () => {}, attacks: () => ({}), ownOnly: ["voice.status", "voice.test"] };

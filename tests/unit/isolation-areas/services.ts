import type { IsolationArea } from "./index.ts";

export const area: IsolationArea = { own: async () => {}, attacks: (made) => ({
  "connectors.history": { id: made.connector },
  "connectors.setPictures": { id: made.connector, pictures: false },
  "connectors.finishSignIn": { id: made.connector, address: "http://localhost:47813/return?code=x&state=y" },
  // For everyone, which is the administrator's to decide.
  "connectors.addService": { serviceId: "github", name: "Z", scope: "shared", way: "key", access: "read", values: { key: "x" }, readWithoutAsking: false },
}), ownOnly: ["connectors.services"] };

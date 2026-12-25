import type { IsolationArea } from "./index.ts";

export const area: IsolationArea = { own: async () => {}, attacks: (made) => ({
  "connectors.history": { id: made.connector },
  "connectors.setPictures": { id: made.connector, pictures: false },
  "connectors.finishSignIn": { id: made.connector, address: "http://localhost:47813/return?code=x&state=y" },
  // For everyone, which are the administrator's to decide.
  "connectors.addService": { serviceId: "github", name: "Z", scope: "shared", way: "key", access: "read", values: { key: "x" }, readWithoutAsking: false },
  "market.saveRegistry": { address: "" },
  // At a private address that is not on the list. Whose sign-in it is stands in add-account.test.ts.
  "connectors.nextcloudStart": { address: "http://127.0.0.1:1" },
}), ownOnly: ["connectors.services", "market.picked", "market.registry", "market.search"] };

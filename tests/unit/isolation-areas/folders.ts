import { mkdirSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { IsolationArea } from "./index.ts";

/** Where the server of the test finds folders of its machine. One of them is offered to Ada alone. */
export const offeredDir = (): string => {
  const place = mkdtempSync(join(tmpdir(), "nh-offered-"));
  mkdirSync(join(place, "zanzibar"));
  return place;
};
export const area: IsolationArea = {
  own: async (ada, { user }) => { await ada.confirmed("folders.save", { name: "zanzibar", writable: true, people: [user] }); },
  // Administration, refused to a member whatever the parameters.
  attacks: () => ({ "folders.list": {}, "folders.save": { name: "zanzibar", writable: true, people: [] } }),
  ownOnly: ["folders.mine"],
};

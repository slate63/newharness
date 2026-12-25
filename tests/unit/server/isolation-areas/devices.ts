import { expect } from "vitest";
import type { IsolationArea } from "./index.ts";

export const area: IsolationArea = {
  own: async (ada, made, server) => {
    made.device = "device-of-ada";
    const at = new Date().toISOString();
    server.core.services.db.run(
      "INSERT INTO devices (id, user_id, kind, name, public_key, platform, app_version, abilities, created_at, last_seen_at) VALUES (?, ?, 'runner', 'Zanzibar', ?, 'linux', '1', '[]', ?, ?)",
      made.device, made.user, "A".repeat(43), at, at,
    );
    expect(await ada.call("devices.list", {})).toMatchObject([{ id: made.device, name: "Zanzibar", mine: true, shared: false }]);
  },
  // Adding one is refused to a member unless the administrator allows it.
  attacks: ({ device: id }) => ({ "devices.update": { id, name: "Mine now" }, "devices.remove": { id }, "devices.pair": { kind: "runner" } }),
  ownOnly: ["devices.list"],
};

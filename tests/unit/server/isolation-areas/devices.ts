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
    // A desktop holds folders of its owner, so it is nobody else's even where the table says that it is shared.
    server.core.services.db.run(
      "INSERT INTO devices (id, user_id, kind, name, public_key, platform, app_version, abilities, created_at, last_seen_at, shared) VALUES ('desktop-of-ada', ?, 'desktop', 'Zanzibar', ?, 'macos', '1', '[]', ?, ?, 1)",
      made.user, "B".repeat(43), "2026-01-01T00:00:00.000Z", at,
    );
    const { id: desktop } = (await ada.call("devices.list", {})).find(({ kind }) => kind === "desktop") as { id: string };
    await expect(ada.confirmed("devices.update", { id: desktop, shared: true })).rejects.toThrow("holds its owner's own folders");
    expect((await ada.call("devices.list", {})).filter(({ kind }) => kind === "runner")).toMatchObject([{ id: made.device, name: "Zanzibar", mine: true, shared: false }]);
  },
  // Adding one is refused to a member unless the administrator allows it.
  attacks: ({ device: id }) => ({ "devices.update": { id, name: "Mine now" }, "devices.remove": { id }, "devices.pair": { kind: "runner" } }),
  ownOnly: ["devices.list"],
};

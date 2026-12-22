import type { UserSettings } from "@newharness/protocol";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { updatePreferences } from "./preferences.ts";
import { client } from "./session.ts";

const settings: UserSettings = {
  instructions: "private words", theme: "system", memory: { enabled: true, approval: true }, notifications: false, compaction: { automatic: true, at: 0.8 },
};

describe("the theme remembered on this device", () => {
  const stored = new Map<string, string>();
  beforeEach(() => {
    stored.clear();
    vi.stubGlobal("localStorage", { setItem: (key: string, value: string) => stored.set(key, value) });
    vi.stubGlobal("document", { documentElement: { dataset: {}, removeAttribute: () => undefined } });
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it.each(["system", "light", "dark"] as const)("stores %s and nothing else from the settings", async (theme) => {
    vi.spyOn(client, "request").mockResolvedValue({ ...settings, theme });
    await updatePreferences({ theme });
    expect([...stored]).toEqual([["newharness.theme", theme]]);
  });
  it("never stores a value that is not a theme", async () => {
    vi.spyOn(client, "request").mockResolvedValue({ ...settings, theme: "a secret" as UserSettings["theme"] });
    await updatePreferences({});
    expect([...stored]).toEqual([["newharness.theme", "system"]]);
  });
});

import type { UserSettings } from "@newharness/protocol";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { preferences } from "./preferences.ts";
import { client } from "./session.ts";
import { keepTimeZone } from "./start.ts";
import { toasts } from "./toasts.ts";

const settings: UserSettings = {
  instructions: "", theme: "system", memory: { enabled: true, approval: true }, notifications: false, sound: false, noticeText: false, compaction: { automatic: true, at: 0.8 }, timeZone: null, web: { inNewChats: null, askBeforeResearch: true }, pastChats: true, newChat: { model: null, effort: null }, voice: { dictateWith: "auto", language: null, readWith: "device", voice: "", speed: 1, pause: 900, interrupt: false },
};
const here = new Intl.DateTimeFormat().resolvedOptions().timeZone;
beforeEach(() => {
  vi.stubGlobal("localStorage", { setItem: () => undefined });
  vi.stubGlobal("document", { documentElement: { dataset: {}, removeAttribute: () => undefined } });
});
afterEach(() => {
  preferences.set({ settings: null });
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

it("saves the browser's time zone for a person who has none", async () => {
  const request = vi.spyOn(client, "request").mockResolvedValue({ ...settings, timeZone: here });
  preferences.set({ settings });
  await keepTimeZone();
  expect(request.mock.calls).toEqual([["settings.update", { timeZone: here }]]);
  expect(preferences.get().settings?.timeZone).toBe(here);
});
it("leaves a time zone alone that is already saved, and asks for nothing when nobody is signed in", async () => {
  const request = vi.spyOn(client, "request");
  preferences.set({ settings: { ...settings, timeZone: "Asia/Tokyo" } });
  await keepTimeZone();
  preferences.set({ settings: null });
  await keepTimeZone();
  expect(request).not.toHaveBeenCalled();
});
it("troubles nobody when the server does not know the browser's time zone", async () => {
  vi.spyOn(client, "request").mockRejectedValue(new Error("unknown"));
  preferences.set({ settings });
  await keepTimeZone();
  expect(toasts.get().list).toEqual([]);
  expect(preferences.get().settings?.timeZone).toBeNull();
});

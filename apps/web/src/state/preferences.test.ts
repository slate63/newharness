import { PROTOCOL_VERSION, type UserSettings } from "@newharness/protocol";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { chooseTheme, chooseThemeOnDevice, chosenTheme, loadPreferences, preferences, settingsChanged, updatePreferences } from "./preferences.ts";
import { client, session, submitSignIn } from "./session.ts";

const settings: UserSettings = {
  instructions: "private words", theme: "system", memory: { enabled: true, approval: true }, notifications: false, sound: false, noticeText: false, compaction: { automatic: true, at: 0.8 }, timeZone: null, web: { inNewChats: null, askBeforeResearch: true }, pastChats: true, newChat: { model: null, effort: null }, voice: { dictateWith: "auto", language: null, readWith: "device", voice: "", speed: 1, pause: 900, interrupt: false },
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

describe("choosing a theme", () => {
  let saved: UserSettings["theme"];
  const asked: unknown[] = [];
  beforeEach(() => {
    saved = "system";
    asked.length = 0;
    session.set({ phase: "signed-out", notice: null });
    const dataset: Record<string, string> = {};
    const tab = new Map<string, string>();
    vi.stubGlobal("localStorage", { setItem: () => undefined });
    vi.stubGlobal("sessionStorage", { getItem: (key: string) => tab.get(key) ?? null, setItem: (key: string, value: string) => tab.set(key, value), removeItem: (key: string) => tab.delete(key) });
    vi.stubGlobal("document", { documentElement: { dataset, removeAttribute: () => delete dataset["theme"] } });
    vi.spyOn(client, "connect").mockImplementation(() => undefined);
    vi.spyOn(client, "request").mockImplementation((async (method: string, params: { theme?: UserSettings["theme"] }) => {
      asked.push(method);
      if (method === "settings.update" && params.theme) saved = params.theme;
      return { ...settings, theme: saved };
    }) as never);
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });
  const enter = async (kind: "setup" | "signin"): Promise<void> => {
    vi.stubGlobal("fetch", async () => Response.json({ state: "signed-in", protocolVersion: PROTOCOL_VERSION }));
    await submitSignIn(kind, {});
    await loadPreferences();
  };

  it("gives way to the saved setting after signing in", async () => {
    saved = "light";
    chooseThemeOnDevice("dark");
    expect(chosenTheme()).toBe("dark");
    await enter("signin");
    expect(chosenTheme()).toBe("light");
    expect(asked).toEqual(["settings.get"]);
  });
  it("becomes the setting of an account made on this page, once", async () => {
    chooseThemeOnDevice("dark");
    await enter("setup");
    expect([saved, chosenTheme()]).toEqual(["dark", "dark"]);
    saved = "light";
    await loadPreferences();
    expect([saved, chosenTheme()]).toEqual(["light", "light"]);
  });
  it("does not hand the last person's theme to an account made on this page", async () => {
    document.documentElement.dataset["theme"] = "dark";
    await enter("setup");
    expect([saved, chosenTheme()]).toEqual(["system", "system"]);
    expect(asked).toEqual(["settings.get"]);
  });
  it("forgets a choice made before signing in to an account that was already there", async () => {
    chooseThemeOnDevice("dark");
    await enter("signin");
    document.documentElement.dataset["theme"] = "dark";
    await enter("setup");
    expect([saved, chosenTheme()]).toEqual(["system", "system"]);
  });
  it("shows at once, and goes back when it cannot be saved", async () => {
    await updatePreferences({ theme: "light" });
    vi.spyOn(client, "request").mockRejectedValue(new Error("away"));
    const saving = chooseTheme("dark");
    expect(chosenTheme()).toBe("dark");
    await expect(saving).rejects.toThrow("away");
    expect(chosenTheme()).toBe("light");
  });
  it("takes over what was changed elsewhere, and asks for nothing before the settings were there", async () => {
    preferences.set({ settings: null });
    await settingsChanged();
    expect(asked).toEqual([]);
    await loadPreferences();
    saved = "dark";
    await settingsChanged();
    expect([chosenTheme(), preferences.get().settings?.theme]).toEqual(["dark", "dark"]);
  });
  it("is not undone by news of an earlier change while it is being saved", async () => {
    await loadPreferences();
    asked.length = 0;
    const answers: ((theme: UserSettings["theme"]) => void)[] = [];
    vi.spyOn(client, "request").mockImplementation(((method: string) => { asked.push(method); return new Promise((resolve) => answers.push((theme) => resolve({ ...settings, theme }))); }) as never);
    // Asked before the choice, answered after it.
    const early = settingsChanged();
    const choice = chooseTheme("dark");
    answers[0]?.("light");
    await early;
    expect(chosenTheme()).toBe("dark");
    await settingsChanged();
    expect(asked).toEqual(["settings.get", "settings.update"]);
    answers[1]?.("dark");
    await choice;
    expect(chosenTheme()).toBe("dark");
    // Looked at once more afterwards, because something else may have changed as well.
    await vi.waitFor(() => expect(asked).toEqual(["settings.get", "settings.update", "settings.get"]));
    answers[2]?.("light");
    await vi.waitFor(() => expect(chosenTheme()).toBe("light"));
  });
  it("keeps the last of several quick choices", async () => {
    const answers: (() => void)[] = [];
    vi.spyOn(client, "request").mockImplementation(((_method: string, params: { theme: UserSettings["theme"] }) => new Promise((resolve) => answers.push(() => resolve({ ...settings, ...params })))) as never);
    const both = [chooseTheme("light"), chooseTheme("dark")];
    answers[0]?.();
    await both[0];
    expect(chosenTheme()).toBe("dark");
    answers[1]?.();
    await both[1];
    expect(chosenTheme()).toBe("dark");
  });
});

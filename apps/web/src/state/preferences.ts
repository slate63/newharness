import type { Params, UserSettings } from "@newharness/protocol";
import { call } from "./calls.ts";
import { onLeft } from "./session.ts";
import { createStore } from "./store.ts";

export const preferences = createStore<{ settings: UserSettings | null }>({ settings: null });
const themeKey = "newharness.theme";

function applyTheme(theme: UserSettings["theme"]): void {
  if (theme === "system") document.documentElement.removeAttribute("data-theme");
  else document.documentElement.dataset["theme"] = theme;
}

/** The last theme is remembered on this device so the page does not flash before the settings arrive. */
export function applyRememberedTheme(): void {
  const remembered = readRemembered();
  if (remembered === "light" || remembered === "dark") applyTheme(remembered);
}

function readRemembered(): string | null {
  try {
    return localStorage.getItem(themeKey);
  } catch {
    return null;
  }
}

/** Only these fixed words are ever stored, never a value taken from the server's answer. */
function themeToRemember(theme: UserSettings["theme"]): UserSettings["theme"] {
  switch (theme) {
    case "light": return "light";
    case "dark": return "dark";
    default: return "system";
  }
}

function accept(settings: UserSettings): void {
  preferences.set({ settings });
  applyTheme(settings.theme);
  try {
    localStorage.setItem(themeKey, themeToRemember(settings.theme));
  } catch {
    // Storage may be switched off; the theme then arrives with the settings.
  }
}

export const loadPreferences = async (): Promise<void> => accept(await call("settings.get", {}));
export const updatePreferences = async (change: Params<"settings.update">): Promise<void> => accept(await call("settings.update", change));
onLeft(() => preferences.set({ settings: null }));

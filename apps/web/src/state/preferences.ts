import type { Params, UserSettings } from "@newharness/protocol";
import { attempt, call } from "./calls.ts";
import { onCreated, onLeft, onPushed, session } from "./session.ts";
import { createStore } from "./store.ts";

export const preferences = createStore<{ settings: UserSettings | null }>({ settings: null });
const themeKey = "newharness.theme";
const chosenHereKey = "newharness.theme-chosen-here";

function applyTheme(theme: UserSettings["theme"]): void {
  if (theme === "system") document.documentElement.removeAttribute("data-theme");
  else document.documentElement.dataset["theme"] = theme;
}

/** Only these fixed words are ever stored, never a value taken from the server's answer. */
function themeToRemember(theme: UserSettings["theme"]): UserSettings["theme"] {
  switch (theme) {
    case "light": return "light";
    case "dark": return "dark";
    default: return "system";
  }
}

/** What the page has been told to use. The mark on the page itself is the one record of it. */
export function chosenTheme(): UserSettings["theme"] {
  const chosen = document.documentElement.dataset["theme"];
  return chosen === "light" || chosen === "dark" ? chosen : "system";
}

/** Remembered on this device so public/theme.js can use it before the first paint, and before anyone has signed in. */
function remember(theme: UserSettings["theme"]): void {
  try {
    localStorage.setItem(themeKey, themeToRemember(theme));
  } catch {
    // Storage may be switched off; the theme then arrives with the settings.
  }
}

function accept(settings: UserSettings): void {
  preferences.set({ settings });
  applyTheme(settings.theme);
  remember(settings.theme);
}

/** Set while the theme showing on this page should become the person's own, instead of giving way to the saved one. */
let keepShown = false;
/**
 * Whether someone chose a theme on the pages before signing in. A theme merely remembered from the last person
 * on this device must not become a new account's. Kept for this tab only, so that it outlasts a reload.
 */
function wasChosenHere(): boolean {
  try {
    return sessionStorage.getItem(chosenHereKey) !== null;
  } catch {
    return false;
  }
}
function setChosenHere(chosen: boolean): void {
  try {
    if (chosen) sessionStorage.setItem(chosenHereKey, "yes");
    else sessionStorage.removeItem(chosenHereKey);
  } catch {
    // Without storage a new account simply starts out following the device.
  }
}
onCreated(() => { keepShown = wasChosenHere(); });

/** For the pages before the app itself, where there is no account to save to yet. */
export function chooseThemeOnDevice(theme: UserSettings["theme"]): void {
  applyTheme(theme);
  remember(theme);
  // Signed in but held up by a missing second factor: saved as soon as the server accepts it.
  if (session.get().phase === "signed-in") keepShown = true;
  else setChosenHere(true);
}

/** How many requests of this page's own are under way, and whether the settings changed meanwhile. */
let busy = 0;
let missed = false;
let latestReading = 0;
/** What is asked elsewhere waits until this page's own request is done, so that an older answer never undoes a choice. */
async function onOwnTurn<T>(work: () => Promise<T>): Promise<T> {
  busy++;
  try {
    return await work();
  } finally {
    busy--;
    if (busy === 0 && missed) void attempt(settingsChanged);
  }
}
/** The settings changed, here, on another page or through the assistant. Before they have been loaded there is nothing to renew. */
export async function settingsChanged(): Promise<void> {
  missed = busy > 0;
  if (missed || !preferences.get().settings) return;
  const mine = ++latestReading;
  const settings = await call("settings.get", {});
  if (mine !== latestReading) return;
  missed = busy > 0;
  if (!missed) accept(settings);
}
onPushed((event) => {
  if (event.type === "settings.changed") void attempt(settingsChanged);
});

let latestChoice = 0;
/** Shows the theme at once, then saves it. Only the last of several quick choices decides what stays. */
export const chooseTheme = (theme: UserSettings["theme"]): Promise<void> => onOwnTurn(async () => {
  const mine = ++latestChoice;
  applyTheme(theme);
  try {
    const settings = await call("settings.update", { theme });
    if (mine === latestChoice) accept(settings);
    else preferences.set({ settings });
  } catch (error) {
    if (mine === latestChoice) applyTheme(preferences.get().settings?.theme ?? "system");
    throw error;
  }
});

export const loadPreferences = (): Promise<void> => onOwnTurn(async () => {
  let settings = await call("settings.get", {});
  const shown = chosenTheme();
  if (keepShown && shown !== settings.theme) settings = await call("settings.update", { theme: shown });
  keepShown = false;
  setChosenHere(false);
  accept(settings);
});
export const updatePreferences = (change: Params<"settings.update">): Promise<void> => onOwnTurn(async () => accept(await call("settings.update", change)));
onLeft(() => {
  keepShown = false;
  setChosenHere(false);
  latestReading++;
  preferences.set({ settings: null });
});

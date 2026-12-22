import type { UserSettings } from "@newharness/protocol";
import { useSyncExternalStore } from "react";
import { chosenTheme } from "../state/preferences.ts";

const scheme = matchMedia("(prefers-color-scheme: dark)");
const deviceIsDark = (): boolean => scheme.matches;
const isDark = (): boolean => {
  const chosen = chosenTheme();
  return chosen === "system" ? deviceIsDark() : chosen === "dark";
};
function subscribeTheme(listener: () => void): () => void {
  const observer = new MutationObserver(listener);
  observer.observe(document.documentElement, { attributeFilter: ["data-theme"] });
  scheme.addEventListener("change", listener);
  return () => {
    observer.disconnect();
    scheme.removeEventListener("change", listener);
  };
}

/** Whether the page is dark now, whichever way that was decided. */
export const useDark = (): boolean => useSyncExternalStore(subscribeTheme, isDark);
export const useChosenTheme = (): UserSettings["theme"] => useSyncExternalStore(subscribeTheme, chosenTheme);
/** What the browser or operating system asks for, whatever has been chosen here. */
export const useDeviceDark = (): boolean => useSyncExternalStore(subscribeTheme, deviceIsDark);

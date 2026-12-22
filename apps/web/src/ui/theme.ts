import { useSyncExternalStore } from "react";

const scheme = matchMedia("(prefers-color-scheme: dark)");
const isDark = (): boolean => {
  const chosen = document.documentElement.dataset["theme"];
  return chosen ? chosen === "dark" : scheme.matches;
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

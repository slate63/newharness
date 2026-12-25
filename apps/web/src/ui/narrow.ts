import { useSyncExternalStore } from "react";

/** The same width as in the style sheets. */
const narrow = matchMedia("(max-width: 800px)");
const subscribe = (listener: () => void): (() => void) => {
  narrow.addEventListener("change", listener);
  return () => narrow.removeEventListener("change", listener);
};
export const isNarrow = (): boolean => narrow.matches;
export const useNarrow = (): boolean => useSyncExternalStore(subscribe, () => narrow.matches);

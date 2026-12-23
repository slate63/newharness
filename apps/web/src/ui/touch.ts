import { useSyncExternalStore } from "react";

/** The same as in the style sheets: this device is used with a finger first. */
const coarse = matchMedia("(pointer: coarse)");
const subscribe = (listener: () => void): (() => void) => {
  coarse.addEventListener("change", listener);
  return () => coarse.removeEventListener("change", listener);
};
export const useTouch = (): boolean => useSyncExternalStore(subscribe, () => coarse.matches);

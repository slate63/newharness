import type { Route } from "./route.ts";

/** Where the person is about to go: to another address, or away from the panel. */
export type Way = Route | "panel";
/** Whoever holds text that is not saved. Null when nothing would be lost on this way; otherwise the answer to its question. */
type Keeper = (way: Way) => Promise<boolean> | null;

let keeper: Keeper = () => null;
export const askBeforeLeaving = (next: Keeper): void => { keeper = next; };
export const askToLeave = (way: Way): Promise<boolean> | null => keeper(way);

/** Does it at once, or, where text would be lost, when the person agrees. */
export function whenLeft(asked: Promise<boolean> | null, run: () => void): void {
  if (asked) void asked.then((yes) => { if (yes) run(); });
  else run();
}

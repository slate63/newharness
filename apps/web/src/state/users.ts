import { attempt } from "./calls.ts";
import { refreshInfo } from "./info.ts";
import { onPushed } from "./session.ts";

const listeners = new Set<() => void>();
/** For the screen that lists accounts. Returns how to stop listening. */
export function onUsersChanged(listener: () => void): () => void {
  listeners.add(listener);
  return () => void listeners.delete(listener);
}

onPushed((event) => {
  if (event.type !== "users.changed") return;
  for (const listener of listeners) listener();
  // It may have been this person's own role that changed.
  void attempt(refreshInfo);
});

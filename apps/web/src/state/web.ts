import type { WebStatus } from "@newharness/protocol";
import { attempt, call } from "./calls.ts";
import { onLeft, onPushed } from "./session.ts";
import { createStore, useStore } from "./store.ts";

/** What the administrator allows of the web. Null until it has arrived, and on a server without the web. */
export const webStatus = createStore<WebStatus | null>(null);
onLeft(() => webStatus.set(null));

export async function loadWebStatus(): Promise<void> {
  webStatus.set(await call("web.status", {}));
}
onPushed((event) => {
  // Offline mode is part of it. Nobody asked for this here, so nobody is told when it fails.
  if (event.type === "web.changed" || event.type === "server.changed") void attempt(loadWebStatus, () => undefined);
});

/** Whether pages can be opened, or searches made as well. */
export const useWebReady = (level: "pages" | "search"): boolean => useStore(webStatus, (status) => status !== null && status.pages && (level === "pages" || status.provider !== "none"));

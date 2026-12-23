import type { GitHost } from "@newharness/protocol";
import { attempt, call } from "./calls.ts";
import { onLeft, onPushed } from "./session.ts";
import { createStore } from "./store.ts";

/** The person's saved git hosts. Null until they were asked for. */
export const gitHosts = createStore<GitHost[] | null>(null);
onLeft(() => gitHosts.set(null));

export const loadGitHosts = async (): Promise<void> => gitHosts.set(await call("gitHosts.list", {}));
onPushed((event) => {
  // Nobody asked for this here, so nobody is told when it fails.
  if (event.type === "gitHosts.changed" && gitHosts.get()) void attempt(loadGitHosts, () => undefined);
});

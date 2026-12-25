import type { Result } from "@newharness/protocol";
import { attempt, call } from "./calls.ts";
import { refreshInfo } from "./info.ts";
import { onLeft, onPushed } from "./session.ts";
import { createStore } from "./store.ts";

type Computers = Result<"devices.list">;
/** The computers this person may use: their own, and those that are open to everyone here. Null until they were asked for. */
export const computers = createStore<Computers | null>(null);
onLeft(() => computers.set(null));

export const loadComputers = async (): Promise<void> => computers.set(await call("devices.list", {}));
onPushed((event) => {
  if (event.type !== "devices.changed") return;
  // Nobody asked for this here, so nobody is told when it fails. It also says that the administrator changed who may add one.
  void attempt(loadComputers, () => undefined);
  void refreshInfo().catch(() => undefined);
});

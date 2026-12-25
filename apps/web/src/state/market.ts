import type { PickedServer, Service } from "@newharness/protocol";
import { attempt, call } from "./calls.ts";
import { onLeft, onPushed } from "./session.ts";
import { createStore } from "./store.ts";

/** What Discover shows. Reading it contacts nobody. `registry` is the address the administrator entered, empty without one. */
type MarketState = { picked: PickedServer[]; services: Service[]; registry: string };
export const market = createStore<MarketState | null>(null);
onLeft(() => market.set(null));

export async function loadMarket(): Promise<void> {
  const [picked, services, { address }] = await Promise.all([call("market.picked", {}), call("connectors.services", {}), call("market.registry", {})]);
  market.set({ picked, services, registry: address });
}
onPushed((event) => {
  // What blocks a service can change with the settings of the server.
  if ((event.type === "market.changed" || event.type === "server.changed") && market.get()) void attempt(loadMarket, () => undefined);
});

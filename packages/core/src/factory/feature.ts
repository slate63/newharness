import type { FeatureModule } from "../feature.ts";
import type { UserSpace } from "../users/space.ts";
import { factoryHandlers } from "./handlers.ts";
import { isBuilding } from "./states.ts";
import { type FactoryStore, factoryStore } from "./store.ts";

/** Git, copies and files, as the line needs them. */
export type Ground = object;
/** Runs checks and tests in a workspace. */
export type Judge = object;

/** Whether an order that is being built needs this workspace: that of its line, or one of its copies. */
const isNeeded = (kept: FactoryStore, space: UserSpace, workspaceId: string): boolean =>
  kept.orders(space).some((order) => isBuilding(order) && [order.workspaceId, order.cleanId, kept.line(space, order.lineId).workspaceId].includes(workspaceId));

/** A bug report becomes a checked repair. `parts` stand in for the server's own in tests. */
export const factoryOf = (_parts: { ground?: Ground; judge?: Judge } = {}): FeatureModule => ({
  name: "factory",
  create: (services) => {
    const kept = factoryStore(services);
    services.workspaceManager.refuseDelete.push((space, id) => (isNeeded(kept, space, id) ? "A work order is being built with this workspace. Turn it down first." : undefined));
    return { handlers: factoryHandlers(kept) };
  },
});
export const factoryFeature = factoryOf();

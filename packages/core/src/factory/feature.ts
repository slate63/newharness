import type { FeatureModule } from "../feature.ts";
import type { UserSpace } from "../users/space.ts";
import { factoryHandlers, type Lasting } from "./handlers.ts";
import { type Judge, judgeOf } from "./judge.ts";
import { type FactoryStore, factoryStore } from "./store.ts";

/** Git, copies and files, as the line needs them. */
export type Ground = object;

/** Whether an order that is being built needs this workspace: that of its line, or one of its copies. */
const isNeeded = (kept: FactoryStore, space: UserSpace, workspaceId: string): boolean =>
  kept.building(space).some((order) => [order.workspaceId, order.cleanId, kept.line(space, order.lineId).workspaceId].includes(workspaceId));

/** A bug report becomes a checked repair. `parts` stand in for the server's own in tests. */
export const factoryOf = (parts: { ground?: Ground; judge?: Judge } = {}): FeatureModule => ({
  name: "factory",
  create: (services) => {
    const kept = factoryStore(services), closing = new AbortController(), running = new Set<Promise<unknown>>();
    const lasting: Lasting = async (work) => {
      const going = work(closing.signal);
      running.add(going);
      try { return await going; } finally { running.delete(going); }
    };
    services.workspaceManager.refuseDelete.push((space, id) => (isNeeded(kept, space, id) ? "A work order is being built with this workspace. Turn it down first." : undefined));
    return { handlers: factoryHandlers(kept, parts.judge ?? judgeOf(services), lasting), close: async () => { closing.abort(); await Promise.allSettled(running); } };
  },
});
export const factoryFeature = factoryOf();

import type { FeatureModule } from "../feature.ts";
import { snapshotsOf } from "../snapshots/service.ts";
import type { UserSpace } from "../users/space.ts";
import { type Ground, groundOf } from "./ground.ts";
import { factoryHandlers, type Lasting } from "./handlers.ts";
import { type Judge, judgeOf } from "./judge.ts";
import { Factory } from "./line.ts";
import { lockHook } from "./lock-hook.ts";
import { type FactoryStore, factoryStore } from "./store.ts";

/** Whether an order that is being built needs this workspace: that of its line, or one of its copies. */
const isNeeded = (kept: FactoryStore, space: UserSpace, workspaceId: string): boolean =>
  kept.building(space).some((order) => [order.workspaceId, order.cleanId, kept.line(space, order.lineId).workspaceId].includes(workspaceId));

/** A bug report becomes a checked repair. `parts` stand in for the server's own in tests. */
export const factoryOf = (parts: { ground?: Ground; judge?: Judge } = {}): FeatureModule => ({
  name: "factory",
  create: (services) => {
    const kept = factoryStore(services), judge = parts.judge ?? judgeOf(services), ground = parts.ground ?? groundOf(services, judge);
    const factory = new Factory(services, kept, { ground, judge }), closing = new AbortController(), running = new Set<Promise<unknown>>();
    const lasting: Lasting = async (work) => {
      const going = work(closing.signal);
      running.add(going);
      try { return await going; } finally { running.delete(going); }
    };
    services.workspaceManager.refuseDelete.push((space, id) => (isNeeded(kept, space, id) ? "A work order is being built with this workspace. Turn it down first." : undefined));
    services.jobs.owners.set("factory", factory);
    snapshotsOf(services).keeps("factory", (space) => factory.states(space));
    return {
      handlers: factoryHandlers(kept, factory, judge, lasting), start: () => { factory.begin(); }, upkeep: () => { factory.upkeep(); }, remove: (userId) => factory.leave(userId), hooks: { beforeTool: lockHook(services, kept) },
      close: async () => { closing.abort(); await factory.close(); await Promise.allSettled(running); },
    };
  },
});
export const factoryFeature = factoryOf();

import type { FeatureModule } from "../feature.ts";
import { privateSources } from "../permissions/private-material.ts";
import type { Handlers, Services } from "../server/services.ts";
import type { UserSpace } from "../users/space.ts";
import { chooseModel } from "./choice.ts";
import { helpersOf, OwnHelpers, provideHelpers } from "./own.ts";
import { provideSources, runOneOf } from "./run-one.ts";

const changed = (s: Services, space: UserSpace) => s.bus.toUser(space.id, { type: "helpers.changed" });
const handlers: Handlers = {
  "helpers.list": { run: async (place, { space }, s) => { await helpersOf(s).prepare(space, place); return helpersOf(s).list(space, place); } },
  "helpers.read": { run: ({ id }, { space }, s) => helpersOf(s).read(space, id) },
  "helpers.save": { run: (given, { space }, s) => { const helper = helpersOf(s).save(space, given); changed(s, space); return helper; } },
  "helpers.update": { run: (change, { space }, s) => { const helper = helpersOf(s).update(space, change); changed(s, space); return helper; } },
  "helpers.delete": { run: ({ id }, { space }, s) => { helpersOf(s).delete(space, id); changed(s, space); return {}; } },
};

export const helpersFeature: FeatureModule = {
  name: "helpers",
  create: (services) => {
    provideSources(services, (space, conversationId, without) => privateSources(services, space, conversationId, without));
    provideHelpers(services, new OwnHelpers(services));
    services.skills.apart = runOneOf(services);
    services.skills.chooseModel = (userId, named) => chooseModel(services.connections, userId, named);
    return { handlers };
  },
};

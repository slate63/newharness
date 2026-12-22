import type { FeatureModule } from "../feature.ts";
import { privateSources } from "../permissions/private-material.ts";
import { chooseModel } from "./choice.ts";
import { provideSources, runOneOf } from "./run-one.ts";

export const helpersFeature: FeatureModule = {
  name: "helpers",
  create: (services) => {
    provideSources(services, (space, conversationId, without) => privateSources(services, space, conversationId, without));
    services.skills.apart = runOneOf(services);
    services.skills.chooseModel = (userId, named) => chooseModel(services.connections, userId, named);
    return {};
  },
};

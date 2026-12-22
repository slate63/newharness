import type { FeatureModule } from "../feature.ts";
import { chooseModel } from "./choice.ts";
import { runOneOf } from "./run-one.ts";

export const helpersFeature: FeatureModule = {
  name: "helpers",
  create: (services) => {
    services.skills.apart = runOneOf(services);
    services.skills.chooseModel = (userId, named) => chooseModel(services.connections, userId, named);
    return {};
  },
};

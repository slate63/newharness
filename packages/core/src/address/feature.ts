import type { FeatureModule } from "../feature.ts";
import { addressOf } from "./address.ts";

export const addressFeature: FeatureModule = {
  name: "address",
  create: (services) => {
    const address = addressOf(services);
    services.config.fronts = () => address.fronts();
    return { start: () => address.apply() };
  },
};

import { reach } from "../address/reach.ts";
import type { FeatureModule } from "../feature.ts";
import { serviceHandlers } from "./service-handlers.ts";

export const connectorsFeature: FeatureModule = {
  name: "connectors",
  create: ({ accounts, config, connectors }) => {
    connectors.equip({ reach: () => reach(config), isAdministrator: (userId) => accounts.user(userId)?.role === "administrator" });
    return { handlers: serviceHandlers };
  },
};

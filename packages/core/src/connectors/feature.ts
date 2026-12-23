import { reach } from "../address/reach.ts";
import type { FeatureModule } from "../feature.ts";
import { linkReads } from "./links.ts";
import { serviceHandlers } from "./service-handlers.ts";

export const connectorsFeature: FeatureModule = {
  name: "connectors",
  create: (services) => {
    const { accounts, config, connectors } = services;
    connectors.equip({ reach: () => reach(config), isAdministrator: (userId) => accounts.user(userId)?.role === "administrator", people: () => accounts.users().map(({ id }) => id) });
    return {
      handlers: serviceHandlers, reads: [linkReads(services)],
      upkeep: () => { for (const { id } of accounts.users()) connectors.forgetOldCalls(id); },
    };
  },
};

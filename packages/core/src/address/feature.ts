import type { FeatureModule } from "../feature.ts";
import { addressOf } from "./address.ts";
import { Checks, checkRoute, checkUpgrade } from "./check.ts";
import { addressHandlers, frontWay, type Ways } from "./handlers.ts";
import { shareRoute } from "./share-route.ts";
import { NameWay } from "./way-name.ts";
import { certificateRoute, ownWay } from "./way-own.ts";

export const addressFeature: FeatureModule = {
  name: "address",
  create: (services) => {
    const { config } = services;
    const address = addressOf(services);
    config.fronts = () => address.fronts();
    const checks = new Checks();
    const ways: Ways = { front: frontWay(address) };
    const name = new NameWay(services, address);
    ways.name = name;
    ways.own = ownWay(address);
    return {
      handlers: addressHandlers(address, checks, ways),
      routes: [checkRoute(services, address, checks), shareRoute, certificateRoute(address)],
      upgrades: [checkUpgrade(services, address, checks)],
      hosts: [{ purpose: "certificate", list: () => name.hosts() }],
      start: () => address.start(),
      // It also runs once after the start.
      upkeep: async () => { if (config.homeNetwork) for (const way of Object.values(ways)) await way.look(); },
      close: () => { name.close(); address.close(); },
    };
  },
};

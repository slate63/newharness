import type { FeatureModule } from "../feature.ts";
import { provideDevices } from "./devices.ts";
import { holderLink } from "./link.ts";

/** Computers that people add to the server, for work it cannot do itself. */
export const devicesFeature: FeatureModule = {
  name: "devices",
  create: (services) => {
    const devices = provideDevices(services);
    const { upgrade, close } = holderLink(services, devices);
    services.features.add("devices");
    services.accounts.onEverythingEnded((userId) => { devices.dropAll(userId); });
    return {
      handlers: {
        "devices.list": { run: (_p, { user }) => devices.list(user.id) },
        "devices.pair": { sensitive: true, run: ({ kind }, caller) => devices.pair(caller, kind) },
        "devices.update": { sensitive: ({ shared }) => shared !== undefined, run: (change, caller) => devices.update(caller, change) },
        "devices.remove": { run: async ({ id }, caller) => { await devices.remove(caller, id); return {}; } },
      },
      upgrades: [upgrade],
      remove: (userId) => devices.forgetPerson(userId),
      close,
    };
  },
};

import { reach } from "../address/reach.ts";
import type { FeatureModule } from "../feature.ts";
import { linkReads } from "./links.ts";
import { devicesOf } from "../devices/devices.ts";
import { RunnerPrograms } from "./runner-transport.ts";
import { serviceHandlers } from "./service-handlers.ts";

export const connectorsFeature: FeatureModule = {
  name: "connectors",
  create: (services) => {
    const { accounts, config, connectors, spaces } = services;
    connectors.equip({ reach: () => reach(config), isAdministrator: (userId) => accounts.user(userId)?.role === "administrator", people: () => accounts.users().map(({ id }) => id), runners: new RunnerPrograms({ devices: () => devicesOf(services), userFolder: (id) => spaces.get(id).folder }) });
    accounts.onEverythingEnded((userId) => { connectors.leaveComputers(userId); });
    return {
      handlers: serviceHandlers, reads: [linkReads(services)],
      upkeep: () => { for (const { id } of accounts.users()) connectors.forgetOldCalls(id); },
      start: async () => {
        const devices = devicesOf(services);
        devices.onGone((deviceId, kept) => { connectors.computersGone((userId, id) => id === deviceId && userId !== kept); });
        devices.onHere((deviceId) => { connectors.computerBack(deviceId); });
        devices.onRefused((deviceId, folderId, host) => { connectors.hostRefused(deviceId, folderId, host); });
        // A computer can have been removed beside the server while that was not running.
        connectors.computersGone((userId, id) => devices.usable(userId, id) === undefined);
      },
    };
  },
};

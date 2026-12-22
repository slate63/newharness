import type { FeatureModule } from "../feature.ts";
import { webHandlers } from "./handlers.ts";
import { webNotice } from "./switch.ts";
import { provideWeb } from "./web.ts";

export const onlineFeature: FeatureModule = {
  name: "online",
  create: (services) => {
    const web = provideWeb(services);
    return {
      handlers: webHandlers,
      hosts: [{ purpose: "search", list: () => web.hosts("search") }, { purpose: "web", list: () => web.hosts("web") }],
      // Another branch may not have heard of the switch.
      hooks: { beforeTurn: async (space, { id }, _event, append) => { const notice = webNotice(space, id); if (notice) append(notice); } },
      start: () => { if (web.guard) for (const name of ["web", "research"]) services.features.add(name); },
      upkeep: () => web.upkeep(),
      remove: (userId) => web.remove(userId),
    };
  },
};

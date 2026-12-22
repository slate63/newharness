import type { FeatureModule } from "../feature.ts";
import { markWebText } from "../conversation/web-text.ts";
import { isWebText } from "../storage/settings.ts";
import { webFind } from "./find-web.ts";
import { pagesRead, webSources } from "./citations.ts";
import { createGuard } from "./guard.ts";
import { webHandlers } from "./handlers.ts";
import { webReads } from "./read-web.ts";
import { webNotice } from "./switch.ts";
import { provideWeb } from "./web.ts";

export const onlineFeature: FeatureModule = {
  name: "online",
  create: (services) => {
    const web = provideWeb(services);
    web.guard = createGuard(services, web);
    return {
      handlers: webHandlers,
      finds: [webFind(services, web)],
      reads: webReads(services, web),
      hosts: [{ purpose: "search", list: () => web.hosts("search") }, { purpose: "web", list: () => web.hosts("web") }],
      // Another branch may not have heard of the switch.
      hooks: {
        beforeTurn: async (space, { id }, _event, append) => { const notice = webNotice(space, id); if (notice) append(notice); },
        // For the interface, and so that it stays when the person goes to another branch.
        recorded: (space, id, event) => { if ((event.kind === "user" && isWebText(space.db, event.body.text)) || (event.kind === "notice" && event.body.label.startsWith("research:"))) markWebText(services, space, id); },
        describeReply: (space, { id }, { text }) => { const sources = webSources(web, space, id, text); return sources ? { webSources: sources } : {}; },
        background: async (space, { id }, _first, compacting) => pagesRead(web, space, id, compacting),
      },
      start: () => { if (web.guard) for (const name of ["web", "research"]) services.features.add(name); },
      upkeep: () => web.upkeep(),
      remove: (userId) => web.remove(userId),
    };
  },
};

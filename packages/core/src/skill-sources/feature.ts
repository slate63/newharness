import { hostMatches } from "@newharness/nethelper";
import type { FeatureModule } from "../feature.ts";
import type { Handlers } from "../server/services.ts";
import { Copies } from "./fetch.ts";
import { Origins } from "./origins.ts";
import { forgetSource, keepSource, keptSources } from "./sources.ts";

const handlersOf = (origins: Origins, copies: Copies): Handlers => ({
  "skillSources.picked": { run: (_p, { space }, s) => origins.picked(space, (host) => s.settings().hostList.some((entry) => hostMatches(entry, host, 443))) },
  "skillSources.list": { run: (_p, { space }) => keptSources(space) },
  "skillSources.save": {
    run: async (place, { user, space }, s) => {
      // What is kept is read from the repository here, and not taken from the page.
      const kept = keepSource(space, await origins.read(space, place));
      s.bus.toUser(user.id, { type: "skillSources.changed" });
      return kept;
    },
  },
  "skillSources.delete": { run: ({ id }, { user, space }, s) => { forgetSource(space, id); s.bus.toUser(user.id, { type: "skillSources.changed" }); return {}; } },
  "skillSources.open": { run: ({ address }, { space }) => origins.open(space, address) },
  "skillSources.close": { run: async (_p, { user }) => { await copies.drop(user.id); return {}; } },
  "skillSources.stage": { run: (wanted, { space }) => origins.stage(space, wanted) },
  "skillSources.newer": { run: async (_p, { user, space }, s) => { const found = await origins.newer(space); s.bus.toUser(user.id, { type: "skills.changed" }); return found; } },
});

/** Skills in the repositories of others: the list that ships with the app, a person's own sources, and newer versions. Adding one stays with `skills.install`. */
export const skillSourcesFeature: FeatureModule = {
  name: "skill-sources",
  create: (services) => {
    const copies = new Copies(services);
    return { handlers: handlersOf(new Origins(services, copies), copies), start: () => copies.start(), remove: (userId) => copies.drop(userId), close: () => copies.close() };
  },
};

import type { FeatureModule } from "../feature.ts";
import { previewRoute, previewUpgrade } from "./files.ts";
import { previewsHandlers } from "./handlers.ts";
import { Previews, setPreviews } from "./previews.ts";

export const previewFeature: FeatureModule = {
  name: "preview",
  create: (services) => {
    const { accounts, bus, workspaceManager, spaces, config } = services;
    const all = new Previews({ accounts, bus, workspaceManager });
    setPreviews({ spaces }, all);
    // A preview belongs to one session and one workspace, and ends with either.
    accounts.onSessionsEnded((ids) => all.endSessions(ids));
    workspaceManager.onDelete(async (space, id) => all.endWorkspace(space.id, id));
    return {
      handlers: previewsHandlers,
      // What makes the addresses inside a page fit below the preview's own is given here as the third argument, once it is there.
      routes: [previewRoute({ config, spaces }, all)],
      upgrades: [previewUpgrade()],
      remove: (userId) => all.endPerson(userId),
      close: () => all.clear(),
    };
  },
};

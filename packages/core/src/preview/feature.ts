import type { FeatureModule } from "../feature.ts";
import { previewRoute, previewUpgrade } from "./files.ts";
import { previewsHandlers } from "./handlers.ts";
import { Previews, setPreviews } from "./previews.ts";
import { rewriteCss, rewriteHtml, rewriteScript } from "./rewrite.ts";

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
      routes: [previewRoute({ config, spaces }, all, { html: rewriteHtml, css: rewriteCss, script: rewriteScript })],
      upgrades: [previewUpgrade()],
      remove: (userId) => all.endPerson(userId),
      close: () => all.clear(),
    };
  },
};

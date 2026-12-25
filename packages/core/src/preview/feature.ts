import type { FeatureModule } from "../feature.ts";
import { previewRoute, previewUpgrade } from "./files.ts";
import { previewsHandlers } from "./handlers.ts";
import { Previews, setPreviews } from "./previews.ts";
import { holdsReports, reportsRead } from "./reports.ts";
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
      reads: [all.reports.address],
      hooks: { beforeTurn: async (space, { id }, _event, append) => { for (const notice of all.reports.notices(space, id)) append(notice); } },
      outsideText: holdsReports,
      privateText: reportsRead,
      remove: (userId) => all.endPerson(userId),
      close: () => all.clear(),
    };
  },
};

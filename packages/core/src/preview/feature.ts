import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { FeatureModule } from "../feature.ts";
import { terminals } from "../terminals/terminals.ts";
import { Doors } from "../workspace/door.ts";
import { previewRoute } from "./files.ts";
import { previewsHandlers } from "./handlers.ts";
import { Previews, setPreviews } from "./previews.ts";
import { programsReady } from "./programs.ts";
import { holdsReports, reportsRead } from "./reports.ts";
import { rewriteCss, rewriteHtml, rewriteScript } from "./rewrite.ts";
import { previewUpgrade } from "./upgrade.ts";

export const previewFeature: FeatureModule = {
  name: "preview",
  create: (services) => {
    const { accounts, bus, workspaceManager, workspaces, spaces, config } = services;
    const all = new Previews({ accounts, bus, workspaceManager, workspaces, spaces });
    setPreviews({ spaces }, all);
    /** The way in to programs: a folder of the server's own, and the sockets in it. */
    let opened: { folder: string; doors: Doors } | undefined;
    // A preview belongs to one session and one workspace, and ends with either.
    accounts.onSessionsEnded((ids) => all.endSessions(ids));
    workspaceManager.onDelete(async (space, id) => all.endWorkspace(space.id, id));
    return {
      handlers: previewsHandlers,
      routes: [previewRoute({ config, spaces }, all, { html: rewriteHtml, css: rewriteCss, script: rewriteScript })],
      upgrades: [previewUpgrade({ config }, all)],
      reads: [all.reports.address],
      hooks: { beforeTurn: async (space, { id }, _event, append) => { for (const notice of all.reports.notices(space, id)) append(notice); } },
      outsideText: holdsReports,
      privateText: reportsRead,
      remove: (userId) => all.endPerson(userId),
      start: async () => {
        // The preview of a program ends with it.
        workspaces.programEnded = (userId) => all.endStopped(userId);
        terminals({ spaces }).programEnded = (userId) => all.endStopped(userId);
        if (!programsReady) return;
        const folder = mkdtempSync(join(tmpdir(), "nh-doors-"));
        opened = { folder, doors: new Doors(folder) };
        workspaces.doors = opened.doors;
      },
      close: () => {
        all.clear();
        if (!opened) return;
        opened.doors.closeAll();
        if (workspaces.doors === opened.doors) workspaces.doors = undefined;
        rmSync(opened.folder, { recursive: true, force: true });
      },
    };
  },
};

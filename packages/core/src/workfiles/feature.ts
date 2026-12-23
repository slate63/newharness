import type { FeatureModule } from "../feature.ts";
import { snapshotsOf } from "../snapshots/service.ts";
import type { UserSpace } from "../users/space.ts";
import { workfilesHandlers } from "./handlers.ts";
import { Kept } from "./kept.ts";
import { sayWorked, tellModel } from "./news.ts";
import { fileRoute, fileUpload } from "./upload.ts";
import { setWorkFiles, WorkFiles } from "./workfiles.ts";

export const workfilesFeature: FeatureModule = {
  name: "workfiles",
  create: (services) => {
    const { spaces, workspaces, workspaceManager, disk, accounts, config } = services;
    const snapshots = snapshotsOf({ spaces });
    const kept = new Kept(snapshots, disk);
    const work = new WorkFiles(workspaceManager, kept);
    setWorkFiles({ spaces }, work);
    const clean = async (space: UserSpace) => { try { await snapshots.clean(space); } catch (error) { config.log(`Cleaning kept files: ${error instanceof Error ? error.message : String(error)}`); } };
    workspaceManager.keepBefore = (space, id, path, by) => work.keepBefore(space, id, path, by);
    workspaces.beforeChange = (space, conversation, action, doIt) => work.beforeChange(space, conversation, action, doIt);
    workspaceManager.onDelete(async (space, id) => {
      kept.forget(space, id);
      // Cleaning can read much, and nobody waits for it.
      void clean(space);
    });
    return {
      handlers: workfilesHandlers, routes: [fileRoute(services)], uploads: [fileUpload],
      hooks: {
        beforeTurn: async (space, conversation, _event, append) => tellModel(work, space, conversation, append),
        atTurn: async (space, conversation, _own, append) => tellModel(work, space, conversation, append),
        afterTools: async (space, conversation, calls) => { sayWorked(services, space, conversation, calls); return []; },
      },
      async upkeep() { for (const { id } of accounts.users()) { const space = spaces.get(id); if (kept.forgetOld(space)) await clean(space); } },
    };
  },
};

import type { FeatureModule } from "../feature.ts";
import { snapshotsOf } from "../snapshots/service.ts";
import type { UserSpace } from "../users/space.ts";
import { Kept } from "./kept.ts";
import { setWorkFiles, WorkFiles } from "./workfiles.ts";

export const workfilesFeature: FeatureModule = {
  name: "workfiles",
  create: ({ spaces, workspaces, workspaceManager, disk, accounts, config }) => {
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
      async upkeep() { for (const { id } of accounts.users()) { const space = spaces.get(id); if (kept.forgetOld(space)) await clean(space); } },
    };
  },
};

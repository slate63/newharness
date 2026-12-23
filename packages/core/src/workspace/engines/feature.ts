import type { FeatureModule } from "../../feature.ts";

export const enginesFeature: FeatureModule = {
  name: "engines",
  create: ({ accounts, config, spaces, workspaceManager }) => ({
    start: async () => {
      for (const { id } of accounts.users()) try { await workspaceManager.removeUnfinished(spaces.get(id)); } catch (error) { config.log(`Unfinished uploads of account ${id}: ${String(error)}`); }
    },
    close: () => workspaceManager.stopUploads(),
  }),
};

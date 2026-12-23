import type { FeatureModule } from "../feature.ts";
import { snapshotsOf } from "./service.ts";

export const snapshotsFeature: FeatureModule = {
  name: "snapshots",
  create: ({ spaces, accounts, config }) => ({
    async upkeep() {
      for (const { id } of accounts.users()) {
        try { await snapshotsOf({ spaces }).clean(spaces.get(id)); } catch (error) { config.log(`Cleaning snapshots: ${error instanceof Error ? error.message : String(error)}`); }
      }
    },
  }),
};

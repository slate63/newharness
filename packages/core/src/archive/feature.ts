import type { FeatureModule } from "../feature.ts";
import { inUse } from "../server/session-place.ts";
import type { Handlers } from "../server/services.ts";
import { countedOnce } from "./sizes.ts";

const handlers: Handlers = {
  "workspaces.sizes": {
    run: async ({ id, path }, { space }, s) => {
      const { root, below } = await s.workspaceManager.toArchive(space, id, path);
      return { ...await countedOnce(s, space.id, root, { below }), busy: inUse(s, space, id) !== undefined };
    },
  },
};

export const archiveFeature: FeatureModule = { name: "archive", create: () => ({ handlers }) };

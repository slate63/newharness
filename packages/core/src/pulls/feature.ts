import type { FeatureModule } from "../feature.ts";
import { assistantAuthor, commitWork, gitFiles, suggestCommit } from "./commit.ts";

export const pullsFeature: FeatureModule = {
  name: "pulls",
  create: ({ workspaces }) => {
    // Asked at each command, so the switch counts from the next one on.
    workspaces.authorFor = assistantAuthor;
    return {
      handlers: {
        "workspaces.gitFiles": { run: ({ id }, { space }, s) => gitFiles(s, space, id) },
        "workspaces.suggestCommit": { run: async ({ id, paths }, { space }, s) => ({ message: await suggestCommit(s, space, id, paths) }) },
        "workspaces.commit": { run: ({ id, ...input }, { space }, s) => commitWork(s, space, id, input) },
      },
    };
  },
};

import type { FeatureModule } from "../feature.ts";
import { assistantAuthor, commitWork, gitFiles, suggestCommit } from "./commit.ts";
import { PullFix } from "./fix.ts";
import { pullHandlers } from "./handlers.ts";
import { pulls } from "./pulls.ts";
import { pullWatch } from "./watch.ts";

export const pullsFeature: FeatureModule = {
  name: "pulls",
  create: (services) => {
    const { workspaces } = services, kept = pulls(services), watch = pullWatch(services), fix = new PullFix(services, kept, watch);
    // Asked at each command, so the switch counts from the next one on.
    workspaces.authorFor = assistantAuthor;
    return {
      handlers: {
        "workspaces.gitFiles": { run: ({ id }, { space }, s) => gitFiles(s, space, id) },
        "workspaces.suggestCommit": { run: async ({ id, paths }, { space }, s) => ({ message: await suggestCommit(s, space, id, paths) }) },
        "workspaces.commit": { run: ({ id, ...input }, { space }, s) => commitWork(s, space, id, input) },
        ...pullHandlers(kept, watch, fix),
      },
      hooks: { settled: (space, conversation) => { fix.settled(space, conversation); } },
      outsideText: (space, id) => fix.outsideText(space, id),
      privateText: (space, id) => fix.privateText(space, id),
      start: () => { fix.start(); watch.start(); },
      close: () => { watch.close(); },
      remove: (userId) => { watch.forget(userId); },
      upkeep: () => { for (const { id } of services.accounts.users()) kept.forgetOld(services.spaces.get(id)); },
    };
  },
};

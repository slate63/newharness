import type { FeatureModule } from "../feature.ts";
import { savedAuthor } from "../pulls/commit.ts";
import { terminalsHandlers } from "./handlers.ts";
import { setTerminals, Terminals } from "./terminals.ts";

export const terminalsFeature: FeatureModule = {
  name: "terminals",
  create: ({ accounts, bus, config, spaces, workspaceManager, workspaces }) => {
    const all = new Terminals({ accounts, bus, config, spaces, workspaceManager, workspaces }, savedAuthor);
    setTerminals({ spaces }, all);
    accounts.onSessionsEnded(() => all.endSignedOut());
    workspaceManager.onDelete((space, id) => all.endWorkspace(space, id));
    workspaces.guardFor = (space, workspaceId) => workspaceManager.guard(space, workspaceId);
    return { handlers: terminalsHandlers, remove: (userId) => all.closeAll(userId), close: () => all.closeAll() };
  },
};

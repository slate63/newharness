import { notFound } from "../../errors.ts";
import type { FeatureModule } from "../../feature.ts";
import { lastPrinted, tellEnded } from "./background.ts";

/** As much of a command's output as a person is shown. */
const mostShown = 200_000;

export const enginesFeature: FeatureModule = {
  name: "engines",
  create: ({ accounts, bus, config, spaces, workspaceManager, workspaces, sendWork }) => ({
    handlers: {
      "background.output": {
        run: async ({ conversationId, handle }, { space }) => {
          const workspace = workspaces.opened(space.conversation(conversationId).id);
          const command = workspace?.background().find((each) => each.handle === handle);
          if (!workspace || !command) throw notFound("background command");
          return lastPrinted(workspace, command, mostShown);
        },
      },
    },
    hooks: {
      atTurn: async (space, { id }, _own, append) => { const workspace = workspaces.opened(id); if (workspace) await tellEnded(workspace, () => space.storeFor(id).path(id), append); },
    },
    start: async () => {
      workspaces.backgroundEnded = (space, id) => {
        // It also ends because its conversation is deleted or the server stops, and then there is nobody to tell.
        try { if (space.has(id)) sendWork(space, id); } catch (error) { config.log(`The end of a background command in conversation ${id}: ${String(error)}`); }
      };
      workspaces.portOpened = (space, id, handle, port) => {
        const workspaceId = space.has(id) ? space.conversation(id).workspaceId : null;
        if (workspaceId !== null) bus.toUser(space.id, { type: "preview.port", workspaceId, conversationId: id, handle, port });
      };
      for (const { id } of accounts.users()) try { await workspaceManager.removeUnfinished(spaces.get(id)); } catch (error) { config.log(`Unfinished uploads of account ${id}: ${String(error)}`); }
    },
    close: () => workspaceManager.stopUploads(),
  }),
};

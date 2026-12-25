import { devicesOf } from "../../devices/devices.ts";
import { notFound } from "../../errors.ts";
import type { FeatureModule } from "../../feature.ts";
import { lastPrinted, tellEnded } from "./background.ts";
import { enginesOf } from "./engines.ts";
import { bringBack, clearCopy, placeNews } from "./place.ts";
import { runnerSource } from "./runner.ts";
import { copiesOf } from "./runner-copy.ts";

/** As much of a command's output as a person is shown. */
const mostShown = 200_000;

export const enginesFeature: FeatureModule = {
  name: "engines",
  create: (services) => {
    const { accounts, bus, config, spaces, workspaceManager, workspaces, sendWork } = services;
    enginesOf(services).set("runner", runnerSource(services));
    const eachPerson = (what: string, work: (space: ReturnType<typeof spaces.get>) => void) => {
      for (const { id } of accounts.users()) try { work(spaces.get(id)); } catch (error) { config.log(`${what} of account ${id}: ${String(error)}`); }
    };
    // What lies on other computers goes too. Nobody waits for that: one that is away is told when it is back.
    workspaceManager.onDelete(async (space, id) => {
      copiesOf(services).forget(space, id);
      void devicesOf(services).clearWorkspace(id).catch((error: unknown) => { config.log(`Copies of a deleted workspace: ${String(error)}`); });
    });
    spaces.onDeleted.push((space, conversationId) => {
      try {
        copiesOf(services).forgetConversation(space, conversationId);
        devicesOf(services).clearConversation(space.id, conversationId);
      } catch (error) { config.log(`Copies of a deleted conversation: ${String(error)}`); }
    });
    return {
      handlers: {
        "background.output": {
          run: async ({ conversationId, handle }, { space }) => {
            const workspace = workspaces.opened(space.conversation(conversationId).id);
            const command = workspace?.background().find((each) => each.handle === handle);
            if (!workspace || !command) throw notFound("background command");
            return lastPrinted(workspace, command, mostShown);
          },
        },
        "workspaces.clearCopy": { run: async ({ id }, caller) => { await clearCopy(services, caller, id); return {}; } },
      },
      hooks: {
        atTurn: async (space, conversation, _own, append) => {
          const { id } = conversation;
          const moved = placeNews(services, space, conversation);
          if (moved) append(moved);
          const workspace = workspaces.opened(id);
          if (workspace) await tellEnded(workspace, () => space.storeFor(id).path(id), append);
        },
      },
      start: async () => {
        const devices = devicesOf(services);
        devices.onGone((deviceId, kept) => { eachPerson("Workspaces", (space) => { if (space.id !== kept) bringBack(services, space, (id) => id === deviceId); }); });
        // A computer can have been removed beside the server while that was not running.
        eachPerson("Workspaces", (space) => { bringBack(services, space, (id) => devices.usable(space.id, id) === undefined); });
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
    };
  },
};

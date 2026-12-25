import type { FeatureModule } from "../feature.ts";
import { inUse } from "../server/session-place.ts";
import { BringBack } from "./bring-back.ts";
import { CopyWork, provideCopyWork } from "./copy-work.ts";
import { Copies, provideCopies } from "./copies.ts";

export const copiesFeature: FeatureModule = {
  name: "copies",
  create: (services) => {
    const copies = new Copies(services, (space, id, except) => inUse(services, space, id, except) !== undefined || services.workspaceManager.commandRuns(id));
    provideCopies(services, copies);
    const back = new BringBack(services, copies);
    const work = new CopyWork(services, copies, back);
    provideCopyWork(services, work);
    services.engine.onForget.push((space, id) => work.leave(space, id));
    services.workspaceManager.changesIn = (space, id) => back.count(space, id);
    return {
      handlers: {
        "workspaces.copy": { run: ({ id, conversationId }, { space }) => copies.make(space, id, conversationId ?? null) },
        "workspaces.compare": { run: ({ id }, { space }) => back.compare(space, id) },
        "workspaces.bringBack": { run: async ({ id, stamp, way, choices }, { space }) => (way === "branch" ? work.branch(space, id, stamp) : { files: await back.files(space, id, stamp, choices), branch: null }) },
        "workspaces.refresh": { run: ({ id, stamp }, { space }) => back.refresh(space, id, stamp) },
      },
      upkeep: async () => { for (const { id } of services.accounts.users()) await work.clean(services.spaces.get(id)); },
      hooks: {
        settled: (space, { workspaceId }) => { if (workspaceId && services.workspaceManager.has(space, workspaceId)) services.workspaceManager.touch(space, workspaceId); },
        beforeTurn: async (space, conversation, _event, append) => copies.tell(space, conversation, append),
        // Also where a message is answered again, or a conversation goes on in a copy it did not begin in.
        atTurn: async (space, conversation, _own, append) => copies.tell(space, conversation, append),
      },
    };
  },
};

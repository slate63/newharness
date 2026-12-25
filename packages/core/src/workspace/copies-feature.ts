import type { FeatureModule } from "../feature.ts";
import { inUse } from "../server/session-place.ts";
import { BringBack } from "./bring-back.ts";
import { Copies, provideCopies } from "./copies.ts";

export const copiesFeature: FeatureModule = {
  name: "copies",
  create: (services) => {
    const copies = new Copies(services, (space, id) => inUse(services, space, id) !== undefined);
    provideCopies(services, copies);
    const back = new BringBack(services, copies);
    services.workspaceManager.changesIn = (space, id) => back.count(space, id);
    return {
      handlers: {
        "workspaces.copy": { run: ({ id, conversationId }, { space }) => copies.make(space, id, conversationId ?? null) },
        "workspaces.compare": { run: ({ id }, { space }) => back.compare(space, id) },
        "workspaces.bringBack": { run: async ({ id, stamp, choices }, { space }) => ({ files: await back.files(space, id, stamp, choices), branch: null }) },
        "workspaces.refresh": { run: ({ id, stamp }, { space }) => back.refresh(space, id, stamp) },
      },
      hooks: {
        beforeTurn: async (space, conversation, _event, append) => copies.tell(space, conversation, append),
        // Also where a message is answered again, or a conversation goes on in a copy it did not begin in.
        atTurn: async (space, conversation, _own, append) => copies.tell(space, conversation, append),
      },
    };
  },
};

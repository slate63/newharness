import type { FeatureModule } from "../feature.ts";
import { inUse } from "../server/session-place.ts";
import { Copies, provideCopies } from "./copies.ts";

export const copiesFeature: FeatureModule = {
  name: "copies",
  create: (services) => {
    const copies = new Copies(services, (space, id) => inUse(services, space, id) !== undefined);
    provideCopies(services, copies);
    return {
      handlers: { "workspaces.copy": { run: ({ id, conversationId }, { space }) => copies.make(space, id, conversationId ?? null) } },
      hooks: {
        beforeTurn: async (space, conversation, _event, append) => copies.tell(space, conversation, append),
        // Also where a message is answered again, or a conversation goes on in a copy it did not begin in.
        atTurn: async (space, conversation, _own, append) => copies.tell(space, conversation, append),
      },
    };
  },
};

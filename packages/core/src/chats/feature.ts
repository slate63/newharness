import type { FeatureModule } from "../feature.ts";
import { givenForeign, givenNames, givePicked } from "./picked.ts";
import { chatsOfReply, chatsWithin, pastChats } from "./tool.ts";

export const chatsFeature: FeatureModule = {
  name: "chats",
  create: (services) => {
    const { find, read } = pastChats(services);
    return {
      finds: [find], reads: [read],
      hooks: {
        describeReply: (_space, _conversation, { path }) => { const chats = chatsOfReply(path); return chats.length ? { chats } : {}; },
        // Not with the message itself, because "Answer again" begins below it and needs the chat anew.
        atTurn: async (space, conversation, _own, append) => givePicked(services, space, conversation, append),
      },
      outsideText: (space, id) => givenForeign(space.storeFor(id).path(id)),
      privateText: (space, id) => { const path = space.storeFor(id).path(id); return [...new Set([...chatsWithin(path), ...givenNames(path)])]; },
    };
  },
};

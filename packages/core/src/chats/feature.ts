import type { FeatureModule } from "../feature.ts";
import { chatsOfReply, chatsWithin, pastChats } from "./tool.ts";

export const chatsFeature: FeatureModule = {
  name: "chats",
  create: (services) => {
    const { find, read } = pastChats(services);
    return {
      finds: [find], reads: [read],
      hooks: { describeReply: (_space, _conversation, { path }) => { const chats = chatsOfReply(path); return chats.length ? { chats } : {}; } },
      privateText: (space, id) => chatsWithin(space.storeFor(id).path(id)),
    };
  },
};

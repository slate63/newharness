import type { FeatureModule } from "../feature.ts";
import type { Handlers } from "../server/services.ts";
import { giveAgain, isCommentsNotice, lineComments } from "./line-comments.ts";

const handlers: Handlers = {
  "comments.list": { run: ({ conversationId }, { space }, s) => lineComments(s).list(space, conversationId) },
  "comments.save": { run: ({ conversationId, ...comment }, { space }, s) => lineComments(s).save(space, conversationId, comment) },
  "comments.remove": { run: ({ conversationId, id }, { space }, s) => { lineComments(s).remove(space, conversationId, id); return {}; } },
};

export const commentsFeature: FeatureModule = {
  name: "comments",
  create: () => ({
    handlers,
    hooks: { atTurn: async (space, { id }, _own, append) => giveAgain(space, id, append) },
    // The quoted lines can be anybody's.
    outsideText: (space, id) => space.storeFor(id).path(id).some(isCommentsNotice),
  }),
};

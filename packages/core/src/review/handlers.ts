import type { Handlers } from "../server/services.ts";
import type { Reviews } from "./reviews.ts";

export const reviewHandlers = (kept: Reviews): Handlers => ({
  "reviews.start": { run: (input, { space }) => kept.start(space, input) },
  "reviews.stop": { run: ({ id }, { space }) => kept.stop(space, id) },
  "reviews.goOn": { run: ({ id }, { space }) => kept.goOn(space, id) },
  "reviews.decide": { run: ({ id, findingId, state }, { space }) => kept.decide(space, id, findingId, state) },
  "reviews.list": { run: ({ workspaceId }, { space }) => kept.list(space, workspaceId) },
  "reviews.get": { run: ({ id }, { space }) => kept.get(space, id) },
});

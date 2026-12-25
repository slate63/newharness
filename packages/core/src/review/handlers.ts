import { ModelError } from "@newharness/runtime";
import { UserError } from "../errors.ts";
import type { Handlers } from "../server/services.ts";
import { refuseKey } from "../workfiles/questions.ts";
import { outline } from "./collect.ts";
import { post } from "./post.ts";
import { apply, propose } from "./propose.ts";
import type { Reviews } from "./reviews.ts";

const longestProposal = 15 * 60_000;

export const reviewHandlers = (kept: Reviews): Handlers => ({
  "reviews.start": { run: (input, { space }) => kept.start(space, input) },
  "reviews.files": { run: ({ workspaceId, of }, { space }, s) => outline(s, space, workspaceId, of) },
  // What everybody who can see the pull request gets is what a person clicked in a browser.
  "reviews.post": { run: ({ id, findingIds }, caller, s) => { refuseKey(caller); return post(s, kept, caller.space, id, findingIds); } },
  "reviews.stop": { run: ({ id }, { space }) => kept.stop(space, id) },
  "reviews.goOn": { run: ({ id }, { space }) => kept.goOn(space, id) },
  "reviews.decide": { run: ({ id, findingId, state }, { space }) => kept.decide(space, id, findingId, state) },
  "reviews.propose": {
    run: ({ id, findingId }, { space }, s) => propose(s, kept, space, id, findingId, kept.atModel(space, kept.kept(space, id).conversationId, AbortSignal.timeout(longestProposal))).catch((error: unknown) => {
      throw error instanceof ModelError || (error instanceof DOMException && error.name === "TimeoutError") ? new UserError("unavailable", "The model did not answer. Try again when it is back.") : error;
    }),
  },
  "reviews.apply": { run: ({ id, findingId }, caller, s) => apply(s, kept, caller, id, findingId) },
  "reviews.list": { run: ({ workspaceId }, { space }) => kept.list(space, workspaceId) },
  "reviews.get": { run: ({ id }, { space }) => kept.get(space, id) },
});

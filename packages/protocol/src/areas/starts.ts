import { z } from "zod";
import { type AccessOf, done, id, method } from "../method.ts";

export const startsMethods = {
  /** Lets work go on that was paused after a number of steps. For a job it is the same as resuming it. */
  "conversations.goOn": method(z.object({ id }), done),
};
export const startsAccess = { "conversations.goOn": "change" } as const satisfies AccessOf<typeof startsMethods>;
export const startsEvents = [] as const;

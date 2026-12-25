import { z } from "zod";
import { Workspace } from "../entities.ts";
import { type AccessOf, id, method } from "../method.ts";

export const copiesMethods = {
  /**
   * Makes a copy of a workspace with all its files, in which work disturbs nobody. Nothing of it reaches the original until it is brought back.
   * `conversationId` names the conversation the copy is for.
   */
  "workspaces.copy": method(z.object({ id, conversationId: id.optional() }), Workspace),
};
export const copiesAccess = { "workspaces.copy": "change" } as const satisfies AccessOf<typeof copiesMethods>;
export const copiesEvents = [] as const;

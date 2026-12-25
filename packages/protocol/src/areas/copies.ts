import { z } from "zod";
import { FileChange, Workspace } from "../entities.ts";
import { type AccessOf, id, method } from "../method.ts";

export const copiesMethods = {
  /**
   * Makes a copy of a workspace with all its files, in which work disturbs nobody. Nothing of it reaches the original until it is brought back.
   * `conversationId` names the conversation the copy is for.
   */
  "workspaces.copy": method(z.object({ id, conversationId: id.optional() }), Workspace),
  /**
   * What changed in a copy and is not in its original. `both`: a conflict can be settled by keeping both versions, with marks. `left` names what git
   * ignores, and `protected` the protected files that changed; neither is brought back. `more`: there are more files than are listed.
   */
  "workspaces.compare": method(z.object({ id }), z.object({
    stamp: z.string(), more: z.boolean(), left: z.array(z.string()).max(200), protected: z.array(z.string()).max(200),
    files: z.array(FileChange.extend({ state: z.enum(["only-here", "joined", "conflict"]), both: z.boolean() })).max(2000),
  })),
  /** `stamp` is that of the comparison the person looked at, and `choices` names a version for each file in conflict, by its path. */
  "workspaces.bringBack": method(
    z.object({ id, stamp: z.string().max(100), way: z.enum(["files", "branch"]), choices: z.record(z.string(), z.enum(["copy", "original", "both"])) }),
    z.object({ files: z.number().int(), branch: z.string().nullable() }),
  ),
  /** Brings what changed in the original into the copy. `conflicts` names the files that changed in both. */
  "workspaces.refresh": method(z.object({ id, stamp: z.string().max(100) }), z.object({ files: z.number().int(), conflicts: z.array(z.string()) })),
};
export const copiesAccess = { "workspaces.copy": "change", "workspaces.compare": "read", "workspaces.bringBack": "change", "workspaces.refresh": "change" } as const satisfies AccessOf<typeof copiesMethods>;
export const copiesEvents = [] as const;

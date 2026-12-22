import { z } from "zod";
import { type AccessOf, id, method, none } from "../method.ts";

/**
 * A folder of the machine that runs the server, which the administrator can offer to people. Without people it is offered to nobody. `problem` says
 * in words what `state` means: it is not there, may not be read, may not be written although it was offered so, or holds the server's own data.
 */
export const OfferedFolder = z.object({
  name: z.string(), state: z.enum(["ready", "gone", "no-read", "no-write", "own"]), problem: z.string(),
  writable: z.boolean(), people: z.array(id), empty: z.boolean(), version: z.number(),
});
export type OfferedFolder = z.infer<typeof OfferedFolder>;

export const foldersMethods = {
  /** `place` is the folder inside the container; `found` is false when nothing is mounted there. `more` says that not all are listed. */
  "folders.list": method(none, z.object({ place: z.string(), found: z.boolean(), more: z.boolean(), folders: z.array(OfferedFolder) })),
  /** An empty list of people stops offering it. */
  "folders.save": method(z.object({ name: z.string().min(1).max(100), writable: z.boolean(), people: z.array(id).max(200) }), OfferedFolder),
  /** What the caller may use, with the workspace that stands for it, if there is one. */
  "folders.mine": method(none, z.array(z.object({ name: z.string(), writable: z.boolean(), problem: z.string(), workspaceId: id.nullable() }))),
};
export const foldersAccess = { "folders.list": "browser", "folders.save": "browser", "folders.mine": "read" } as const satisfies AccessOf<typeof foldersMethods>;
export const foldersEvents = [
  /** Which folders are offered, or to whom. Sent to administrators and to those it concerns, and it names no folder. */
  z.object({ type: z.literal("folders.changed") }),
] as const;

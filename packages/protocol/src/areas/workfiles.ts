import { z } from "zod";
import { type AccessOf, id } from "../method.ts";

/** One change to a file, as its history shows it. `undoable` is false when what was there before is not kept. */
export const FileAct = z.object({ act: id, at: z.string(), by: z.enum(["person", "assistant"]), what: z.enum(["made", "changed", "moved", "removed"]), undoable: z.boolean() });
export type FileAct = z.infer<typeof FileAct>;

export const workfilesMethods = {};
export const workfilesAccess = {} as const satisfies AccessOf<typeof workfilesMethods>;
export const workfilesEvents = [] as const;

import { z } from "zod";
import { type AccessOf, id, method, none } from "../method.ts";

const day = z.string().regex(/^\d{4}-\d\d-\d\d$/);
/** One line of a list of memories that was read and is not kept yet. */
export const MemoryDraft = z.object({
  text: z.string().max(2000), at: day.nullable(), state: z.enum(["new", "known", "similar", "secret", "instruction", "long"]),
  /** The memory it is much like. */
  resembles: z.string().optional(),
});
export type MemoryDraft = z.infer<typeof MemoryDraft>;
export const MemoryDrafts = z.object({
  drafts: z.array(MemoryDraft).max(500), total: z.number().int(), left: z.number().int(),
  /** Who would split prose into facts. Null: there is no model that could. */
  splitBy: z.object({ machine: z.string(), outside: z.boolean() }).nullable(),
});
export type MemoryDrafts = z.infer<typeof MemoryDrafts>;

export const importMethods = {
  /** Saves nothing. A file is read with `POST /api/memory-import?name=<file name>&skip=<number>`, which answers the same. */
  "memory.readImport": method(z.object({ text: z.string().min(1).max(200_000), skip: z.number().int().min(0).optional() }), MemoryDrafts),
  /** Has a model take the single facts from prose, and saves nothing. `machine`: the one named in `splitBy`. If another would read the text by now, none does. */
  "memory.splitText": method(z.object({ text: z.string().min(1).max(2000), machine: z.string().max(300) }), z.object({ facts: z.array(z.string().max(500)).max(20), dropped: z.number().int() })),
  /** Keeps exactly these. A line that cannot be kept is named with the reason and does not stop the others. */
  "memory.import": method(
    z.object({ source: z.string().trim().min(1).max(60), items: z.array(z.object({ text: z.string().min(1).max(2000), at: day.nullable().optional() })).min(1).max(500) }),
    z.object({ importId: id, kept: z.number().int(), known: z.number().int(), refused: z.array(z.object({ text: z.string(), why: z.string() })) })),
  /** Removes what came with one list, except what was edited since. */
  "memory.undoImport": method(z.object({ importId: id }), z.object({ removed: z.number().int(), left: z.number().int() })),
  "memory.export": method(none, z.object({ ticket: z.string() })),
};
export const importAccess = { "memory.readImport": "read", "memory.splitText": "change", "memory.import": "change", "memory.undoImport": "change", "memory.export": "read" } as const satisfies AccessOf<typeof importMethods>;
export const importEvents = [] as const;

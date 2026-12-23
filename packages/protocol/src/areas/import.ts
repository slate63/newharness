import { z } from "zod";
import type { AccessOf } from "../method.ts";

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

export const importMethods = {};
export const importAccess = {} as const satisfies AccessOf<typeof importMethods>;
export const importEvents = [] as const;

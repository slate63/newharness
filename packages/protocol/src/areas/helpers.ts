import { z } from "zod";
import { PermissionMode, ReasoningEffort } from "../entities.ts";
import { type AccessOf, done, id, method } from "../method.ts";

/** A helper that somebody described in a file. */
export const OwnHelper = z.object({
  /** For a helper that lies elsewhere it names the place and the helper, so it stays the same when the file changes. */
  id, version: z.number().int(), name: z.string(), description: z.string(), source: z.enum(["user", "project", "workspace", "plugin", "everyone"]), /** The project, workspace or plugin. */ placeId: id.nullable(),
  /** Whether it can be used now. */ enabled: z.boolean(), pinned: z.boolean(), /** The source of the one with the same name that is used instead. */ shadowedBy: z.string().nullable(),
  tools: z.array(z.string()), writes: z.boolean(), model: z.string(), effort: ReasoningEffort.nullable(), steps: z.number().int(), mode: PermissionMode.nullable(), skills: z.array(z.string()), servers: z.array(z.string()),
  keepsNotes: z.boolean(), notes: z.string(),
  hash: z.string(), /** The person switched it on with other content, so it is off until they look again. */ changed: z.boolean(),
  tokens: z.number().int(), /** Keys of the file that change nothing. */ unused: z.array(z.string()), /** Why it cannot be used, or "". */ problem: z.string(), warnings: z.array(z.string()),
  offer: z.object({ id, newer: z.boolean() }).nullable(),
});
export type OwnHelper = z.infer<typeof OwnHelper>;

export const helpersMethods = {
  /** The person's own, and those of the project and the workspace that are named. A workspace that is not trusted gives none. */
  "helpers.list": method(z.object({ projectId: id.nullable().optional(), workspaceId: id.nullable().optional() }), z.array(OwnHelper)),
  /** The hash is that of this very text. Whoever switches the helper on after reading it sends this one. */
  "helpers.read": method(z.object({ id }), z.object({ text: z.string(), hash: z.string() })),
  /** With an `id` it changes that one. A `projectId` puts it into the project, null among the person's own. */
  "helpers.save": method(z.object({ id: id.optional(), projectId: id.nullable().optional(), text: z.string().max(32_768) }), OwnHelper),
  /** To switch on a helper that the person did not write, the hash they were shown is needed. */
  "helpers.update": method(z.object({ id, enabled: z.boolean().optional(), hash: z.string().optional(), pinned: z.boolean().optional(), notes: z.string().max(4000).optional() }), OwnHelper),
  "helpers.delete": method(z.object({ id }), done),
  /** Which helper the assistant would hand this message to at the start of agent work there, or none. It asks the model once, and starts and keeps nothing. */
  "helpers.tryChoice": method(z.object({ text: z.string().min(1).max(4000), projectId: id.nullable().optional(), workspaceId: id.nullable().optional() }), z.object({ helper: z.string().nullable(), /** What it wrote besides. */ said: z.string() })),
};
export const helpersAccess = {
  "helpers.list": "read", "helpers.read": "read", "helpers.save": "change", "helpers.update": "change", "helpers.delete": "change", "helpers.tryChoice": "read",
} as const satisfies AccessOf<typeof helpersMethods>;
export const helpersEvents = [z.object({ type: z.literal("helpers.changed") })] as const;

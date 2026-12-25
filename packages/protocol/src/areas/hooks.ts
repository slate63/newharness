import { z } from "zod";
import { type AccessOf, done, id, method } from "../method.ts";

/** The fixed points of the work at which something of the person's happens. */
export const HookPoint = z.enum(["start", "message", "before-tool", "after-tool", "end", "question"]);
export type HookPoint = z.infer<typeof HookPoint>;
export const HookAction = z.discriminatedUnion("kind", [
  /** Fixed text for the model. */
  z.object({ kind: z.literal("note"), text: z.string().trim().min(1).max(4000) }),
  z.object({ kind: z.literal("refuse"), reason: z.string().trim().min(1).max(500) }),
  z.object({ kind: z.literal("helper"), helper: z.string().min(1).max(100), task: z.string().trim().min(1).max(4000), rounds: z.number().int().min(1).max(3) }),
  z.object({ kind: z.literal("command"), command: z.string().trim().min(1).max(4000) }),
  /** `content`: what was said, read and written goes along. Without it only facts do. */
  z.object({ kind: z.literal("address"), url: z.string().max(2000), content: z.boolean() }),
]);
export type HookAction = z.infer<typeof HookAction>;
/** What can happen at each point. */
export const hookActionsAt: Readonly<Record<HookPoint, readonly HookAction["kind"][]>> = {
  start: ["note", "command", "address"], message: ["note", "command", "address"], "before-tool": ["refuse", "command", "address"],
  "after-tool": ["note", "command", "address"], end: ["note", "helper", "command", "address"], question: ["address"],
};
export const HookDraft = z.object({
  name: z.string().trim().min(1).max(60), point: HookPoint,
  /** This app's names. None means all. */ tools: z.array(z.string().max(100)).max(20),
  /** A glob on the path or on the full name of an MCP server's tool. For `run`, text to find in the command. Empty fits every call. */ pattern: z.string().max(300),
  in: z.enum(["agent", "chat", "both"]), action: HookAction,
  /** Null takes the usual time of the point. */ seconds: z.number().int().min(1).max(120).nullable(),
  /** A call that it could not check is refused. */ required: z.boolean(),
});
export type HookDraft = z.infer<typeof HookDraft>;
export const Hook = HookDraft.extend({
  /** The command is empty in an entry of a file that holds none this app can run. */ action: z.union([HookAction, z.object({ kind: z.literal("command"), command: z.literal("") })]),
  id, version: z.number().int(), source: z.enum(["user", "project", "workspace", "plugin"]), /** The project, workspace or plugin. */ placeId: id.nullable(), enabled: z.boolean(),
  state: z.enum(["ready", "needs-agreement", "unusable"]), /** Why it cannot be used, or "". */ why: z.string(), /** It was agreed to with other content. */ changed: z.boolean(),
  hash: z.string(), /** What of its file changes nothing here. */ unused: z.array(z.string()), /** Files that an agreement covers. */ files: z.array(z.object({ path: z.string(), bytes: z.number().int() })), hasSecret: z.boolean(),
});
export type Hook = z.infer<typeof Hook>;

export const hooksMethods = {
  /** The person's own, and those of the project and the workspace that are named. A workspace that is not trusted gives none. */
  "hooks.list": method(z.object({ projectId: id.nullable().optional(), workspaceId: id.nullable().optional() }), z.array(Hook)),
  /** All that an agreement covers. A file without a text is no text. Whoever agrees after reading it sends this hash. */
  "hooks.read": method(z.object({ id }), z.object({ hash: z.string(), definition: z.string(), files: z.array(z.object({ path: z.string(), bytes: z.number().int(), text: z.string().nullable() })) })),
  /** With an `id` it changes that one. A `projectId` puts it into the project, null among the person's own. A `secret` signs what is sent to an address; null takes it away. */
  "hooks.save": method(z.object({ id: id.optional(), projectId: id.nullable().optional(), hook: HookDraft, secret: z.string().trim().min(1).max(500).nullable().optional() }), Hook),
  "hooks.update": method(z.object({ id, enabled: z.boolean() }), Hook),
  /** Switches on a hook from a file, with exactly the content that has this hash. */
  "hooks.agree": method(z.object({ id, hash: z.string() }), Hook),
  "hooks.delete": method(z.object({ id }), done),
  /** Does it once with something made up. A command needs a workspace that the person trusts. */
  "hooks.try": method(z.object({ id, workspaceId: id.optional() }), z.object({ ok: z.boolean(), seconds: z.number(), text: z.string() })),
};
export const hooksAccess = {
  "hooks.list": "read", "hooks.read": "read", "hooks.save": "change", "hooks.update": "change", "hooks.agree": "change", "hooks.delete": "change", "hooks.try": "change",
} as const satisfies AccessOf<typeof hooksMethods>;
export const hooksEvents = [z.object({ type: z.literal("hooks.changed") })] as const;

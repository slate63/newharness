import { z } from "zod";
import { type AccessOf, done, id, method } from "../method.ts";

const time = z.string();

export const PluginPartType = z.enum(["skill", "command", "helper", "hook", "mcp-server", "other"]);
export type PluginPartType = z.infer<typeof PluginPartType>;
/** One thing that a plugin brings. */
export const PluginPart = z.object({
  id: z.string().max(300), type: PluginPartType, name: z.string(), about: z.string(),
  state: z.enum(["ready", "needs-agreement", "needs-values", "unusable"]), /** Why it cannot be used, or "". */ why: z.string(), hash: z.string(),
  /** Against the plugin of this name that is installed. Without one, everything is new. */ change: z.enum(["new", "changed", "removed", "same"]),
  /** It runs something or reaches somewhere without a decision of the model. */ actsAlone: z.boolean(),
  /** Of an installed plugin: what the lists of skills, helpers, hooks and MCP servers know it by. */ itemId: z.string().nullable(),
});
export type PluginPart = z.infer<typeof PluginPart>;
/** What a plugin that was unpacked would bring. Nothing of it is used before it is installed. */
export const PluginScan = z.object({
  stagingId: z.string(), name: z.string(), title: z.string(), description: z.string(), pluginVersion: z.string(), author: z.string(), licence: z.string(),
  /** The file or the address it came from. */ from: z.string(), commit: z.string().nullable(), parts: z.array(PluginPart), warnings: z.array(z.string()),
  /** The installed plugin that this one would update. */ replaces: id.nullable(),
});
export type PluginScan = z.infer<typeof PluginScan>;
export const Plugin = PluginScan.omit({ stagingId: true, replaces: true, warnings: true }).extend({
  id, version: z.number().int(), enabled: z.boolean(), /** It belongs to the server, and everyone on it has it. */ forAll: z.boolean(),
  checkWeekly: z.boolean(), checkedAt: time.nullable(), /** What was found when somebody last looked, or null. */ newer: z.string().nullable(),
  /** The version that "Go back" brings. */ before: z.string().nullable(), installedAt: time, /** Whether there is an address to look at for a newer one. */ canLook: z.boolean(),
});
export type Plugin = z.infer<typeof Plugin>;
/** A list of plugins in a repository. */
export const Catalogue = z.object({ id, url: z.string(), title: z.string(), readAt: time.nullable(), problem: z.string() });
export type Catalogue = z.infer<typeof Catalogue>;
/** Without a `url` it cannot be added here, and `why` says it. */
export const CatalogueEntry = z.object({ name: z.string(), about: z.string(), url: z.string().nullable(), why: z.string() });
export type CatalogueEntry = z.infer<typeof CatalogueEntry>;

export const pluginsMethods = {
  "plugins.list": method(z.object({}), z.array(Plugin)),
  /** Fetches and unpacks one. Nothing of it is used before `plugins.install`. */
  "plugins.stage": method(z.object({ url: z.string().trim().min(1).max(2000), catalogueId: id.optional() }), PluginScan),
  /** The whole text of a part, of a plugin that was shown or of one that is installed. `before` is that of the installed one, when they differ. */
  "plugins.part": method(z.object({ stagingId: z.string().max(64).optional(), id: id.optional(), part: z.string().max(300) }), z.object({ text: z.string(), before: z.string().nullable() })),
  /** Installs exactly what was shown. */
  "plugins.install": method(z.object({ stagingId: z.string().max(64), forAll: z.boolean() }), Plugin),
  "plugins.discard": method(z.object({ stagingId: z.string().max(64) }), done),
  "plugins.update": method(z.object({ id, enabled: z.boolean().optional(), checkWeekly: z.boolean().optional() }), Plugin),
  /** Looks for a newer version and shows it. Null when there is none. */
  "plugins.look": method(z.object({ id }), PluginScan.nullable()),
  "plugins.goBack": method(z.object({ id }), Plugin),
  "plugins.remove": method(z.object({ id }), done),
  "catalogues.list": method(z.object({}), z.array(Catalogue)),
  "catalogues.read": method(z.object({ id }), z.array(CatalogueEntry)),
  "catalogues.save": method(z.object({ url: z.string().trim().min(1).max(2000) }), Catalogue),
  "catalogues.delete": method(z.object({ id }), done),
};
export const pluginsAccess = {
  "plugins.list": "read", "plugins.stage": "change", "plugins.part": "read", "plugins.install": "change", "plugins.discard": "change", "plugins.update": "change",
  "plugins.look": "change", "plugins.goBack": "change", "plugins.remove": "change",
  "catalogues.list": "read", "catalogues.read": "read", "catalogues.save": "change", "catalogues.delete": "change",
} as const satisfies AccessOf<typeof pluginsMethods>;
export const pluginsEvents = [z.object({ type: z.literal("plugins.changed") })] as const;

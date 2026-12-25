import { z } from "zod";
import { type AccessOf, done, id, method } from "../method.ts";

/**
 * A page of a workspace, shown in a frame of its own. `address` is the permission itself, so it is given only in the answer to the browser that asked,
 * and is empty in events and once the preview has ended. `file` is relative to the workspace. `why` says why it waits, ended, or is shown without scripts.
 */
export const Preview = z.object({
  id, workspaceId: id, conversationId: id.nullable(), port: z.number().int().nullable(), file: z.string().nullable(), address: z.string(), state: z.enum(["waiting", "ready", "ended"]), why: z.string(),
  /** False when this browser is shown the page without its scripts; `why` says so then. */
  scripts: z.boolean(), errors: z.number().int(), lastLines: z.string(),
});
export type Preview = z.infer<typeof Preview>;
/** Something a page said of itself. It is the page's word, and nothing more. */
export const PreviewEntry = z.object({ level: z.enum(["error", "warning", "info"]), text: z.string().max(2000) });
export type PreviewEntry = z.infer<typeof PreviewEntry>;

export const previewsMethods = {
  /**
   * Either `file`, or `port` with a `handle`: the id of a terminal, or the handle of a background command. Those are `bg1`, `bg2` in every conversation, so they need
   * `conversationId`, whose conversation must belong to `workspaceId`. A terminal must belong to it too. Else: not found.
   */
  "previews.open": method(z.object({ workspaceId: id, conversationId: id.optional(), file: z.string().max(1000).optional(), handle: z.string().max(64).optional(), port: z.number().int().min(1024).max(65_535).optional() }), Preview),
  /** Those this browser opened in the workspace and that have not ended. */
  "previews.list": method(z.object({ workspaceId: id }), z.array(Preview)),
  /** Said every minute by the page that shows it. */
  "previews.renew": method(z.object({ id }), Preview),
  "previews.close": method(z.object({ id }), done),
  /** What the page that is shown reported, for the model of the conversation it was opened from. `text` is what can be seen on it now. */
  "previews.report": method(z.object({ id, entries: z.array(PreviewEntry).max(50), text: z.string().max(20_000).optional() }), done),
};
export const previewsAccess = { "previews.open": "browser", "previews.list": "browser", "previews.renew": "browser", "previews.close": "browser", "previews.report": "browser" } as const satisfies AccessOf<typeof previewsMethods>;
export const previewsEvents = [
  /** A preview was opened or has ended. Its address is left out here. */
  z.object({ type: z.literal("preview.changed"), preview: Preview }),
  /** A program opened a port that a preview could show. `handle` is that of a background command. Not sent yet, because programs have no preview. */
  z.object({ type: z.literal("preview.port"), workspaceId: id, conversationId: id.nullable(), handle: z.string(), port: z.number().int() }),
] as const;

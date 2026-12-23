import { z } from "zod";
import { type AccessOf, done, id, method } from "../method.ts";

/** The lines a comment is about. `path` is relative to the workspace, and empty for a plan. `side`: `old` for lines that a change removed. */
export const CommentTarget = z.object({
  kind: z.enum(["change", "file", "plan", "finding"]), path: z.string().max(1000), side: z.enum(["old", "new"]), from: z.number().int().min(1), to: z.number().int().min(1),
  /** The lines as they were shown, and the hash of the whole file at that time; empty when it is not known. */
  quote: z.string().max(4000), hash: z.string().max(64), /** For a plan: the reply that holds it. */ eventId: id.optional(),
});
export type CommentTarget = z.infer<typeof CommentTarget>;
/** `sent`: its message is in the history, waits to be read, or is being sent now. Otherwise it is a draft, also when it was sent and the message was taken back. */
export const LineComment = z.object({
  id, version: z.number().int(), conversationId: id, target: CommentTarget, text: z.string().max(2000), state: z.enum(["draft", "sent"]), /** The message it went with. */ eventId: id.nullable(),
});
export type LineComment = z.infer<typeof LineComment>;

export const commentsMethods = {
  "comments.list": method(z.object({ conversationId: id }), z.array(LineComment)),
  /** A new one without `id`. To change one, give its `id` and the `version` that was shown. */
  "comments.save": method(z.object({ conversationId: id, id: id.optional(), version: z.number().int().optional(), target: CommentTarget, text: z.string().trim().min(1).max(2000) }), LineComment),
  "comments.remove": method(z.object({ conversationId: id, id: id.nullable().describe("Null removes all that are not sent.") }), done),
};
export const commentsAccess = { "comments.list": "read", "comments.save": "change", "comments.remove": "change" } as const satisfies AccessOf<typeof commentsMethods>;
export const commentsEvents = [
  /** Comments of this conversation were written, changed, removed, sent, or are drafts again. */
  z.object({ type: z.literal("comments.changed"), conversationId: id }),
] as const;

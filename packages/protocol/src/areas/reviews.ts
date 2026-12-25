import { z } from "zod";
import { type AccessOf, id, method } from "../method.ts";

/** `set-aside`: a second look did not agree, or there were more serious ones. */
export const Finding = z.object({
  id, path: z.string(), line: z.number().int(), quote: z.string().max(1000), problem: z.string().max(1000), seriousness: z.enum(["high", "medium", "low"]),
  state: z.enum(["open", "set-aside", "dismissed", "applied", "posted"]), proposal: z.object({ old: z.string(), new: z.string(), /** The file it was made from. */ hash: z.string() }).nullable(),
  /** The file is another now than when it was reviewed. */
  stale: z.boolean(),
});
export type Finding = z.infer<typeof Finding>;
export const ReviewSubject = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("changes"), conversationId: id }), z.object({ kind: z.literal("branch"), base: z.string().min(1).max(200) }),
  z.object({ kind: z.literal("pull"), pullId: id }), z.object({ kind: z.literal("files"), paths: z.array(z.string().max(1000)).min(1).max(100) }),
]);
export type ReviewSubject = z.infer<typeof ReviewSubject>;
/** `done` and `total` count pieces. `notReviewed` names the pieces that got no usable answer or were too long, and `leftOut` the files nobody asked about, with the reason. */
export const Review = z.object({
  id, version: z.number().int(), workspaceId: id, conversationId: id.nullable(), of: ReviewSubject, depth: z.enum(["quick", "full"]), state: z.enum(["waiting", "running", "done", "stopped", "failed"]), why: z.string(),
  done: z.number().int(), total: z.number().int(), leftOut: z.array(z.string()), notReviewed: z.array(z.string()), findings: z.array(Finding), createdAt: z.string(),
});
export type Review = z.infer<typeof Review>;

export const reviewsMethods = {
  /** `only`: of a large change, the files that matter. `wish`: what to look for especially. */
  "reviews.start": method(z.object({
    workspaceId: id, conversationId: id.optional(), of: ReviewSubject, depth: z.enum(["quick", "full"]), only: z.array(z.string().max(1000)).max(500).optional(), wish: z.string().trim().max(500).optional(),
  }), Review),
  /** The changed files to choose from, without those that are never reviewed. */
  "reviews.files": method(z.object({ workspaceId: id, of: ReviewSubject }), z.array(z.object({ path: z.string(), lines: z.number().int() }))),
  "reviews.stop": method(z.object({ id }), Review),
  /** Asks about the pieces that are not done. */
  "reviews.goOn": method(z.object({ id }), Review),
  "reviews.decide": method(z.object({ id, findingId: id, state: z.enum(["open", "dismissed"]) }), Review),
  /** Asks for a repair of one finding. It is only shown, as its `proposal`. */
  "reviews.propose": method(z.object({ id, findingId: id }), Review),
  /** Writes the proposed repair into the file, as a change of the person's own. */
  "reviews.apply": method(z.object({ id, findingId: id }), Review),
  /** Writes findings about a pull request to its host, in the name of the person, as one review that neither approves nor refuses. */
  "reviews.post": method(z.object({ id, findingIds: z.array(id).min(1).max(20) }), Review),
  "reviews.list": method(z.object({ workspaceId: id }), z.array(Review.omit({ findings: true }))),
  "reviews.get": method(z.object({ id }), Review),
};
export const reviewsAccess = {
  "reviews.start": "change", "reviews.stop": "change", "reviews.goOn": "change", "reviews.decide": "change", "reviews.propose": "change", "reviews.apply": "change", "reviews.files": "change", "reviews.post": "browser", "reviews.list": "read", "reviews.get": "read",
} as const satisfies AccessOf<typeof reviewsMethods>;
export const reviewsEvents = [
  /** It went on, ended, or something of its findings changed. */
  z.object({ type: z.literal("review.changed"), id, state: Review.shape.state, done: z.number().int(), total: z.number().int() }),
] as const;

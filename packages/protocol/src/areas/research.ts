import { z } from "zod";
import { ModelRef } from "../entities.ts";
import { type AccessOf, id, method, none } from "../method.ts";

export const ResearchSize = z.enum(["short", "standard", "thorough"]);
export type ResearchSize = z.infer<typeof ResearchSize>;
/** What the research will look into. A person can change all of it before the work starts, and answer the questions. */
export const ResearchPlan = z.object({
  title: z.string().max(200),
  questions: z.array(z.object({ text: z.string().max(300), answer: z.string().max(2000) })).max(3),
  parts: z.array(z.object({ text: z.string().min(1).max(300), queries: z.array(z.string().min(1).max(300)).min(1).max(3) })).min(1).max(8),
});
export type ResearchPlan = z.infer<typeof ResearchPlan>;
export const Research = z.object({
  id, conversationId: id, question: z.string(), size: ResearchSize, useProject: z.boolean(),
  /** `asking`: the plan waits for the person. `paused` by the person, or with a problem that has to pass first. */
  state: z.enum(["planning", "asking", "queued", "running", "paused", "finished", "failed", "cancelled"]),
  step: z.enum(["plan", "search", "read", "gaps", "outline", "write", "check", "summary"]).nullable(),
  plan: ResearchPlan.nullable(), /** In the person's own queue, from 1. Null unless it is queued. */ position: z.number().int().nullable(),
  counts: z.object({ searches: z.number().int(), pages: z.number().int(), facts: z.number().int(), sections: z.number().int(), sectionsDone: z.number().int(), removed: z.number().int() }),
  /** The most it may use. */
  limits: z.object({ searches: z.number().int(), pages: z.number().int(), minutes: z.number().int() }),
  reportItemId: id.nullable(), problem: z.string(), createdAt: z.string(), endedAt: z.string().nullable(),
});
export type Research = z.infer<typeof Research>;

const one = z.object({ id });
export const researchMethods = {
  /** Without a conversation it makes a chat; only then `projectId` and `model` count. `askFirst` left out means the person's setting. */
  "research.start": method(z.object({
    conversationId: id.nullable(), projectId: id.nullable().optional(), question: z.string().min(3).max(4000), size: ResearchSize, askFirst: z.boolean().optional(),
    /** The reference files of the project are used too, after the last search. */ useProject: z.boolean().optional(), model: ModelRef.optional(),
  }), Research),
  /** Accepts the plan, as the person changed it, and starts the work. */
  "research.answer": method(z.object({ id, plan: ResearchPlan }), Research),
  "research.pause": method(one, Research),
  /** Also takes up one that failed. */
  "research.resume": method(one, Research),
  /** Ends searching and reading, and writes the report from what there is. */
  "research.finishNow": method(one, Research),
  "research.cancel": method(one, Research),
  "research.list": method(none, z.array(Research)),
  "research.get": method(one, Research),
};
export const researchAccess = {
  "research.start": "change", "research.answer": "change", "research.pause": "change", "research.resume": "change", "research.finishNow": "change", "research.cancel": "change",
  "research.list": "read", "research.get": "read",
} as const satisfies AccessOf<typeof researchMethods>;
export const researchEvents = [z.object({ type: z.literal("research.changed"), research: Research })] as const;

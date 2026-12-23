import type { ResearchPlan } from "@newharness/protocol";
import { strings } from "../strings.ts";

const words = strings.research.plan.problems;
/** The plan as it stands in the form: the searches of a part are lines of one field. */
export type PlanDraft = { title: string; questions: ResearchPlan["questions"]; parts: { key: number; text: string; queries: string }[] };
/** What is wrong with a part, by its key. */
export type PlanProblems = Record<number, { text?: string; queries?: string }>;
export const mostParts = 8;
const mostQueries = 3, longestQuery = 300;

export const draftOfPlan = ({ title, questions, parts }: ResearchPlan): PlanDraft => ({ title, questions, parts: parts.map(({ text, queries }, key) => ({ key, text, queries: queries.join("\n") })) });

export function planOfDraft({ title, questions, parts }: PlanDraft): { plan: ResearchPlan } | { problems: PlanProblems } {
  const problems: PlanProblems = {};
  const written = parts.map(({ key, text, queries }) => ({ key, text: text.trim(), queries: queries.split("\n").map((line) => line.trim()).filter(Boolean) }));
  const filled = written.filter(({ text, queries }) => text || queries.length > 0);
  for (const { key, text, queries } of filled.length > 0 ? filled : written) {
    const wrong = queries.length === 0 || queries.length > mostQueries ? words.queries : queries.some((query) => query.length > longestQuery) ? words.long : undefined;
    if (!text || wrong) problems[key] = { ...(!text && { text: words.text }), ...(wrong && { queries: wrong }) };
  }
  if (Object.keys(problems).length > 0) return { problems };
  return { plan: { title: title.trim(), questions: questions.map(({ text, answer }) => ({ text, answer: answer.trim() })), parts: filled.map(({ text, queries }) => ({ text, queries })) } };
}

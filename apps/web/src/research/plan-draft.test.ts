import type { ResearchPlan } from "@newharness/protocol";
import { expect, it } from "vitest";
import { strings } from "../strings.ts";
import { draftOfPlan, planOfDraft } from "./plan-draft.ts";

const { problems } = strings.research.plan;
const plan: ResearchPlan = { title: "Herons", questions: [{ text: "Which country?", answer: "" }], parts: [{ text: "Where they live", queries: ["heron habitat", "heron nests"] }, { text: "What they eat", queries: ["heron food"] }] };

it("gives back the plan that nobody changed", () => {
  expect(planOfDraft(draftOfPlan(plan))).toEqual({ plan });
});

it("takes what the person wrote, one search on each line, and leaves out parts that are empty", () => {
  const draft = draftOfPlan(plan);
  const [first] = draft.parts;
  expect(planOfDraft({ title: " Grey herons ", questions: [{ text: "Which country?", answer: " Norway " }], parts: [{ ...first!, queries: " heron nests \n\n  grey heron " }, { key: 9, text: " ", queries: "\n" }] })).toEqual({
    plan: { title: "Grey herons", questions: [{ text: "Which country?", answer: "Norway" }], parts: [{ text: "Where they live", queries: ["heron nests", "grey heron"] }] },
  });
});

it("says what is missing or too much, by the part it is in", () => {
  const draft = draftOfPlan(plan);
  const [first, second] = draft.parts;
  const of = (change: Partial<NonNullable<typeof first>>) => planOfDraft({ ...draft, parts: [first!, { ...second!, ...change }] });
  const key = second!.key;
  expect(of({ text: "" })).toEqual({ problems: { [key]: { text: problems.text } } });
  expect(of({ queries: " " })).toEqual({ problems: { [key]: { queries: problems.queries } } });
  expect(of({ queries: "a\nb\nc\nd" })).toEqual({ problems: { [key]: { queries: problems.queries } } });
  expect(of({ queries: "x".repeat(301) })).toEqual({ problems: { [key]: { queries: problems.long } } });
  expect(planOfDraft({ ...draft, parts: [{ key: 3, text: "", queries: "" }] })).toEqual({ problems: { 3: { text: problems.text, queries: problems.queries } } });
});

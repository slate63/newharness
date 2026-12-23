import type { Research } from "@newharness/protocol";
import { useState, type ReactNode } from "react";
import { call } from "../state/calls.ts";
import { changeResearch, research, writePlan } from "../state/research.ts";
import { useStore } from "../state/store.ts";
import { strings } from "../strings.ts";
import { Button, IconButton } from "../ui/button.tsx";
import { TextArea, TextField } from "../ui/field.tsx";
import { ActionButton } from "../ui/parts.tsx";
import { draftOfPlan, mostParts, planOfDraft, type PlanDraft, type PlanProblems } from "./plan-draft.ts";

const words = strings.research.plan;

/** What the research will look into. All of it can be changed before the work starts. `cancel` stands beside Start. */
export function PlanForm({ id, plan, cancel, onStarted }: { id: string; plan: NonNullable<Research["plan"]>; cancel: ReactNode; onStarted: () => void }) {
  const written = useStore(research, ({ plans }) => plans[id]);
  const draft = written ?? draftOfPlan(plan);
  const [problems, setProblems] = useState<PlanProblems>({});
  const change = (next: Partial<PlanDraft>): void => writePlan(id, { ...draft, ...next });
  const changePart = (key: number, next: Partial<PlanDraft["parts"][number]>): void => {
    change({ parts: draft.parts.map((part) => (part.key === key ? { ...part, ...next } : part)) });
    // What was wrong may be right now. Start looks at it again.
    setProblems(({ [key]: _looked, ...others }) => others);
  };
  const start = async (): Promise<void> => {
    const read = planOfDraft(draft);
    setProblems("problems" in read ? read.problems : {});
    if ("plan" in read && await changeResearch(call("research.answer", { id, plan: read.plan }))) onStarted();
  };
  return (
    <form className="research-plan" onSubmit={(event) => event.preventDefault()}>
      <TextField label={words.title} maxLength={200} value={draft.title} onChange={(title) => change({ title })} />
      {draft.questions.map((question, index) => (
        <TextField key={index} label={question.text} help={words.answer} maxLength={2000} value={question.answer} onChange={(answer) => change({ questions: draft.questions.map((each, at) => (at === index ? { ...each, answer } : each)) })} />
      ))}
      <p className="field-label">{words.parts}</p>
      {draft.parts.map(({ key, text, queries }, index) => (
        <fieldset key={key} className="research-part" aria-label={words.part(index + 1)}>
          <TextArea label={words.part(index + 1)} rows={1} maxLength={300} value={text} problem={problems[key]?.text} onChange={(next) => changePart(key, { text: next })} />
          <TextArea label={words.queries} rows={2} help={words.queriesHelp} value={queries} problem={problems[key]?.queries} onChange={(next) => changePart(key, { queries: next })} />
          <IconButton small icon="close" label={words.remove(index + 1)} blocked={draft.parts.length === 1 ? words.last : null} onClick={() => change({ parts: draft.parts.filter((part) => part.key !== key) })} />
        </fieldset>
      ))}
      <Button small icon="plus" className="research-add" blocked={draft.parts.length >= mostParts ? words.full : null} onClick={() => change({ parts: [...draft.parts, { key: 1 + Math.max(...draft.parts.map(({ key }) => key)), text: "", queries: "" }] })}>{words.add}</Button>
      <div className="card-actions"><ActionButton look="primary" action={start}>{strings.research.start}</ActionButton>{cancel}</div>
    </form>
  );
}

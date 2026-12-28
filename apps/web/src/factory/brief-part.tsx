import type { Brief, WorkOrder } from "@newharness/protocol";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { Part } from "../settings/part.tsx";
import { call } from "../state/calls.ts";
import { briefDrafts, putOrder } from "../state/factory.ts";
import { useStore } from "../state/store.ts";
import { strings } from "../strings.ts";
import { useAttemptHere } from "../ui/attempt-here.tsx";
import { Button, IconButton } from "../ui/button.tsx";
import { TextArea } from "../ui/field.tsx";
import { Notice } from "../ui/parts.tsx";
import { briefIn, briefProblem, draftOf, fewestStatements, mostStatements, type BriefDraft } from "./brief-draft.ts";

const words = strings.factory.brief;
export const useBriefDraft = (id: string): BriefDraft | null => useStore(briefDrafts, (all) => all[id] ?? null);
export const setBriefDraft = (id: string, draft: BriefDraft | null): void => briefDrafts.set((all) => {
  const { [id]: _before, ...others } = all;
  return draft ? { ...others, [id]: draft } : others;
});

/** The brief as it is on the server, or the fields while the person changes it. `onSaved` gets the hash of the brief that was saved. */
export function BriefPart({ order, onSaved }: { order: WorkOrder; onSaved: (hash: string | null) => void }) {
  const draft = useBriefDraft(order.id);
  if (draft) return <Part title={words.title}><BriefForm order={order} draft={draft} onSaved={onSaved} /></Part>;
  return order.brief && <Part title={words.title}><BriefText brief={order.brief} /></Part>;
}

function BriefText({ brief: { happens, should, show, files, statements, outOfScope } }: { brief: Brief }) {
  const section = (title: string, content: ReactNode): ReactNode => <div><h3>{title}</h3>{content}</div>;
  const text = (value: string): ReactNode => <p className="factory-text" dir="auto">{value.trim() || words.nothing}</p>;
  return (
    <div className="factory-brief">
      {section(words.happens, text(happens))}
      {section(words.should, text(should))}
      {section(words.show, text(show))}
      {section(words.statements, <ul className="plain-list">{statements.map((each, index) => <li key={index} className="factory-text" dir="auto">{each}</li>)}</ul>)}
      {section(words.files, files.length > 0 ? <ul className="names">{files.map((path) => <li key={path}><code>{path}</code></li>)}</ul> : text(""))}
      {section(words.outOfScope, text(outOfScope))}
    </div>
  );
}

function BriefForm({ order, draft, onSaved }: { order: WorkOrder; draft: BriefDraft; onSaved: (hash: string | null) => void }) {
  const { id, version, state, brief, briefHash } = order;
  const [busy, setBusy] = useState(false);
  const [problem, attemptHere] = useAttemptHere();
  const form = useRef<HTMLFormElement>(null);
  // The button that opened the fields is gone.
  useEffect(() => { if (document.activeElement === document.body) form.current?.querySelector("textarea")?.focus(); }, []);
  const change = (next: Partial<BriefDraft>): void => setBriefDraft(id, { ...draft, ...next });
  const { statements } = draft;
  const isOver = state !== "approve", isOther = !isOver && briefHash !== draft.hash;
  const wrong = briefProblem(draft);
  const blocked = busy ? strings.saving : isOver ? words.over : isOther ? words.choose : wrong && words.problems[wrong];
  const save = async (): Promise<void> => {
    setBusy(true);
    const next = await attemptHere(() => call("factory.saveBrief", { id, version, brief: briefIn(draft) }));
    setBusy(false);
    if (!next) return;
    onSaved(next.briefHash);
    putOrder(next);
    setBriefDraft(id, null);
  };
  const area = (field: "happens" | "should" | "show" | "outOfScope", rows: number): ReactNode => <TextArea label={words[field]} rows={rows} maxLength={20_000} value={draft[field]} onChange={(value) => change({ [field]: value })} />;
  return (
    <form ref={form} className="factory-form" onSubmit={(event) => { event.preventDefault(); if (blocked === null) void save(); }}>
      {isOver && <Notice tone="warn">{words.over}</Notice>}
      {isOther && brief && briefHash !== null && (
        <div role="alert">
          <Notice tone="warn">
            <p>{words.changed}</p>
            <details><summary>{words.newOne}</summary><BriefText brief={brief} /></details>
            <div className="row-actions"><Button small onClick={() => change({ hash: briefHash })}>{words.keep}</Button><Button small onClick={() => setBriefDraft(id, draftOf(brief, briefHash))}>{words.take}</Button></div>
          </Notice>
        </div>
      )}
      {area("happens", 4)}
      {area("should", 3)}
      {area("show", 4)}
      <fieldset className="factory-statements">
        <legend>{words.statements}</legend>
        {statements.map((statement, index) => (
          // Only their order tells them apart.
          <div key={index} className="factory-statement">
            <TextArea label={words.statement(index + 1)} rows={2} maxLength={2000} value={statement} onChange={(value) => change({ statements: statements.map((each, at) => (at === index ? value : each)) })} />
            <IconButton icon="close" label={words.removeStatement(index + 1)} blocked={statements.length <= fewestStatements ? words.fewest : null} onClick={() => change({ statements: statements.filter((_, at) => at !== index) })} />
          </div>
        ))}
        <div className="row-actions"><Button small icon="plus" blocked={statements.length >= mostStatements ? words.most : null} onClick={() => change({ statements: [...statements, ""] })}>{words.addStatement}</Button></div>
      </fieldset>
      <TextArea label={words.files} help={words.filesHelp} className="mono" spellCheck={false} rows={3} value={draft.files} onChange={(files) => change({ files })} />
      {area("outOfScope", 2)}
      {problem}
      {wrong && !isOver && <p className="help">{words.problems[wrong]}</p>}
      <div className="row-actions">
        <Button type="submit" look="primary" needsServer blocked={blocked}>{strings.save}</Button>
        <Button onClick={() => setBriefDraft(id, null)}>{strings.cancel}</Button>
      </div>
    </form>
  );
}

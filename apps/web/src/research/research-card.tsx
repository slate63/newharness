import "../styles/research.css";
import type { Research, WebPage } from "@newharness/protocol";
import { useEffect, useMemo, useRef, useState } from "react";
import { PageLine } from "../conversation/web-row.tsx";
import { attempt, call } from "../state/calls.ts";
import { openItem } from "../state/panel.ts";
import { changeResearch, dismissResearch, research as known, sayOnce, shownOf } from "../state/research.ts";
import { useStore } from "../state/store.ts";
import { strings } from "../strings.ts";
import { Button, IconButton } from "../ui/button.tsx";
import { ConfirmDialog } from "../ui/dialog.tsx";
import { ActionButton, Notice } from "../ui/parts.tsx";
import { StateMark, type StateShape } from "../ui/state-mark.tsx";
import { PlanForm } from "./plan-form.tsx";

const words = strings.research;
const shapes: Record<Research["state"], StateShape> = { planning: "busy", asking: "waiting", queued: "off", running: "busy", paused: "off", finished: "ready", failed: "failed", cancelled: "off" };
/** From the outline on nothing more is searched or read, so there is nothing left to cut short. */
const writes = (step: Research["step"]): boolean => step === "outline" || step === "write" || step === "check" || step === "summary";

function statusOf({ state, step, position }: Research): string {
  switch (state) {
    case "planning": return words.steps.plan;
    case "queued": return position === null ? words.states.waiting : words.states.queued(position);
    case "running": return step === null || step === "plan" ? words.states.starting : words.steps[step];
    case "cancelled": return "";
    default: return words.states[state];
  }
}
function countsOf({ step, counts, limits }: Research): string {
  const { pages, facts, searches, sections, sectionsDone } = counts;
  return [words.counts.pages(pages, limits.pages), words.counts.facts(facts), words.counts.searches(searches, limits.searches), ...(writes(step) && sections > 0 ? [words.counts.sections(sectionsDone, sections)] : [])].join(", ");
}

/** The research of this chat, above the message box. `asked`: when the person last wrote something here. */
export function ResearchCards({ conversationId, asked }: { conversationId: string; asked: string | null }) {
  const state = useStore(known);
  const shown = useMemo(() => shownOf(state, conversationId, asked), [state, conversationId, asked]);
  return shown.map((research) => <ResearchCard key={research.id} research={research} />);
}

/** How research stands, and what can be done with it. Its step is read out once, and it never takes the focus by itself. */
export function ResearchCard({ research }: { research: Research }) {
  const { id, state, step, plan, question, problem, counts, reportItemId } = research;
  const card = useRef<HTMLElement>(null);
  const [asking, setAsking] = useState(false);
  const [finishing, setFinishing] = useState(false);
  const title = words.one(plan?.title || question);
  const status = statusOf(research);
  const said = state === "running" ? `running ${step}` : state;
  useEffect(() => sayOnce(id, said, `${title}. ${status}`), [id, said, title, status]);

  const change = (method: "research.pause" | "research.resume" | "research.finishNow" | "research.cancel") => () => changeResearch(call(method, { id }));
  const underWay = state === "queued" || state === "running";
  const begun = counts.searches + counts.pages > 0;
  const confirm = async (): Promise<void> => { await change("research.cancel")(); setAsking(false); };
  // Before anything was found there is nothing to lose.
  const cancel = begun ? <Button small needsServer onClick={() => setAsking(true)}>{words.cancel}</Button> : <ActionButton small action={change("research.cancel")}>{words.cancel}</ActionButton>;
  return (
    <section ref={card} tabIndex={-1} className="card research-card" aria-label={title}>
      <div className="research-head">
        <p className="card-title">{title}</p>
        {state !== "asking" && (
          <span className="row-actions">
            {(underWay || state === "planning") && <ActionButton small action={change("research.pause")}>{words.pause}</ActionButton>}
            {state === "paused" && <ActionButton small look="primary" action={change("research.resume")}>{words.resume}</ActionButton>}
            {state === "failed" && <ActionButton small action={change("research.resume")}>{words.again}</ActionButton>}
            {(underWay || (state === "paused" && plan)) && !writes(step) && (
              <ActionButton small blocked={finishing ? words.finishing : null} action={async () => { if (await change("research.finishNow")()) setFinishing(true); }}>{words.finishNow}</ActionButton>
            )}
            {(underWay || state === "planning" || state === "paused") && cancel}
            {state === "finished" && reportItemId && <Button small look="primary" onClick={() => openItem(reportItemId, null)}>{words.open}</Button>}
            {(state === "finished" || state === "failed") && <IconButton small icon="close" label={words.hide} onClick={() => dismissResearch(id)} />}
          </span>
        )}
      </div>
      <p className="research-state"><StateMark shape={shapes[state]} label={status} />{plan && state !== "asking" && (begun || state === "running") && <span className="help">{countsOf(research)}</span>}</p>
      {finishing && underWay && !writes(step) && <p className="help">{words.finishing}</p>}
      {problem && <Notice tone={state === "failed" ? "error" : "warn"}>{problem}</Notice>}
      {state === "asking" && plan && <PlanForm id={id} plan={plan} cancel={cancel} onStarted={() => card.current?.focus({ preventScroll: true })} />}
      {begun && <Pages research={research} />}
      {asking && <ConfirmDialog danger title={words.cancelTitle} text={words.cancelText} action={words.cancelAction} onClose={() => setAsking(false)} onConfirm={() => void confirm()} />}
    </section>
  );
}

/** The pages it chose, with what became of each. Asked for only while somebody looks. */
function Pages({ research: { conversationId, state, step, counts } }: { research: Research }) {
  const [open, setOpen] = useState(false);
  const [pages, setPages] = useState<WebPage[] | null>(null);
  useEffect(() => {
    if (!open) return undefined;
    let wanted = true;
    void attempt(async () => {
      const list = await call("web.pages", { conversationId });
      if (wanted) setPages(list.filter(({ from }) => from === "research"));
    });
    return () => { wanted = false; };
  }, [open, conversationId, state, step, counts.pages, counts.searches]);
  return (
    <details className="research-pages" onToggle={(event) => setOpen(event.currentTarget.open)}>
      <summary>{words.pages}</summary>
      {pages && (pages.length > 0 ? <ul className="web-pages" aria-label={words.pages}>{pages.map((page) => <PageLine key={page.number} page={page} />)}</ul> : <p className="help">{words.noPages}</p>)}
    </details>
  );
}

import type { HelperStep, ToolCall } from "@newharness/protocol";
import { useEffect, useId, useRef, useState } from "react";
import { Markdown } from "../markdown/markdown.tsx";
import { announce } from "../state/announcer.ts";
import { attempt, call as request } from "../state/calls.ts";
import { forgetHelper, helperWork, type HelperRef, lookAt, lookAway, workOf } from "../state/helper-work.ts";
import { openConversation } from "../state/open-conversation.ts";
import { link } from "../state/session.ts";
import { useStore } from "../state/store.ts";
import { strings } from "../strings.ts";
import { formatSpan } from "../ui/format.ts";
import { Icon } from "../ui/icons.tsx";
import { ActionButton, Badge, Loading } from "../ui/parts.tsx";
import { loneTask } from "./describe-call.ts";
import { besides, filesLine, hasEnded, isAtWork, lineOf, namesOf, type Row, rowsOf, stepLine, summaryOf } from "./helper-rows.ts";
import type { ToolUse } from "./history.ts";
import { stayHere } from "./use-following.ts";

const words = strings.tools;
const tones: Record<string, "plain" | "accent" | "ok" | "warn" | "danger"> = { running: "accent", asking: "warn", done: "ok", failed: "danger", stopped: "warn", interrupted: "warn" };
/** Several can end together, and one sentence for all of them is enough. */
const announceAfter = 1500;

/** The tasks of a `delegate` call and how far each is; empty for any other call, and when there is no map to show. */
export function useHelperRows({ call, result }: ToolUse, running: boolean): { rows: Row[]; live: boolean } {
  const progress = useStore(openConversation, (state) => (state.current?.helpers?.callId === call.id ? state.current.helpers : null));
  const arrived = useStore(openConversation, (state) => state.current?.helpersAt ?? 0);
  const live = progress !== null && !result;
  const now = useSeconds(live);
  return { rows: call.name === "delegate" ? rowsOf(call, result, progress, running, Math.max(0, now - arrived)) : [], live };
}

/** The time, looked at again every second while something runs. */
function useSeconds(active: boolean): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!active) return;
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [active]);
  return now;
}

/** Work that was handed to helpers: one line that says how far it is, and under it every task. It is open while they work. */
export function HelpersCard({ conversationId, call, rows, live, note }: { conversationId: string; call: ToolCall; rows: Row[]; live: boolean; note: string }) {
  const [open, setOpen] = useState(live);
  const [looking, setLooking] = useState<ReadonlySet<string>>(new Set());
  const [inside, setInside] = useState(false);
  const [was, setWas] = useState(live);
  if (was !== live) {
    setWas(live);
    // It closes when the work is over, but not on somebody who is in the middle of it.
    if (live) setOpen(true);
    else if (looking.size === 0 && !inside) setOpen(false);
  }
  const summary = summaryOf(rows);
  useSparingly(summary, rows.filter(hasEnded).length, live);
  const toggle = (id: string) => (): void => setLooking((before) => { const next = new Set(before); if (!next.delete(id)) next.add(id); return next; });
  const asking = rows.some((row) => row.state === "asking");
  const interrupted = rows.some((row) => row.state === "interrupted");
  const total = Math.max(1, ...rows.map((row) => (row.startedMs ?? 0) + (row.ms ?? 0)));
  const allDone = rows.every((row) => row.state === "done");
  return (
    <details className="tool helpers-card" open={open} onToggle={(event) => setOpen(event.currentTarget.open)}>
      <summary>
        <Icon name="tool" size={16} />
        <span className="tool-name">{words.names["delegate"]}</span>
        <span className="tool-subject only-wide">{words.handed(rows.length)}</span>
        <Badge tone={asking || interrupted ? "warn" : live ? "accent" : allDone ? "ok" : "warn"}>{interrupted ? words.helperStates["interrupted"] : summary}</Badge>
      </summary>
      <div className="tool-body">
        {note && <p className="help">{note}</p>}
        <ul className="helpers" aria-label={words.helperList} onFocus={() => setInside(true)} onBlur={(event) => setInside(event.currentTarget.contains(event.relatedTarget))}>
          {rows.map((row) => <Helper key={row.id} helper={{ id: conversationId, callId: call.id, taskId: row.id }} row={row} rows={rows} total={total} live={live} shown={open} open={looking.has(row.id)} onToggle={toggle(row.id)} />)}
        </ul>
      </div>
    </details>
  );
}

/** Says how far the work is when a task has ended, and nothing about the steps in between. */
function useSparingly(summary: string, count: number, live: boolean): void {
  const newest = useRef(summary);
  useEffect(() => { newest.current = summary; }, [summary]);
  const before = useRef({ count, live });
  useEffect(() => {
    const { current: last } = before;
    before.current = { count, live };
    if (last.live && !live) return announce(words.helpersOver(newest.current));
    if (!live || count <= last.count) return;
    const timer = setTimeout(() => announce(newest.current), announceAfter);
    return () => clearTimeout(timer);
  }, [count, live]);
}

function Helper({ helper, row, rows, total, live, shown, open, onToggle }: { helper: HelperRef; row: Row; rows: Row[]; total: number; live: boolean; shown: boolean; open: boolean; onToggle: () => void }) {
  const body = useId();
  const button = useRef<HTMLButtonElement>(null);
  const { state, startedMs, ms } = row;
  const kind = words.helpers[row.helper] ?? row.helper;
  const lone = row.id === loneTask;
  const beside = isAtWork(row) ? besides(row, rows).filter(isAtWork) : [];
  const line = lineOf(row, rows);
  const stop = async (): Promise<void> => {
    await attempt(() => request("conversations.stopHelper", helper));
    // Its button goes away with it, so the focus moves to the task instead of being lost.
    button.current?.focus({ preventScroll: true });
  };
  return (
    <li className={`helper helper-${state}`}>
      <div className="helper-line">
        <button type="button" className="helper-toggle" ref={button} aria-expanded={open} aria-controls={open ? body : undefined} onClick={(event) => { if (!open) stayHere(event.currentTarget); onToggle(); }}>
          <Icon name={open ? "chevronDown" : "chevronRight"} size={14} /><strong>{row.name}</strong>
        </button>
        <span className="help">{kind}</span>
        <Badge tone={tones[state] ?? "plain"}>{words.helperStates[state] ?? state}</Badge>
        {startedMs !== null && ms !== null ? <span className="help helper-time">{formatSpan(ms)}</span> : row.report && row.report.turns > 0 && <span className="help">{words.steps(row.report.turns)}</span>}
        {live && !hasEnded(row) && <ActionButton small look="quiet" icon="stop" className="helper-stop" aria-label={lone ? words.stopLone : words.stopHelper(row.id)} hint={lone ? words.stopLone : words.stopHelper(row.id)} action={stop} />}
      </div>
      {!lone && <p className="helper-title">{row.title}</p>}
      {line && <p className="helper-now">{state === "running" && <span className="spinner" aria-hidden="true" />}<span>{line}</span></p>}
      {beside.length > 0 && <p className="help">{words.sideBySide(namesOf(beside.map((other) => other.id)))}</p>}
      {rows.length > 1 && rows.some((other) => other.startedMs !== null) && (
        <div className="helper-track" aria-hidden="true">{startedMs !== null && <span style={{ insetInlineStart: `min(${(startedMs / total) * 100}%, 100% - 4px)`, width: `${((ms ?? 0) / total) * 100}%` }} />}</div>
      )}
      {open && <HelperBody id={body} helper={helper} row={row} rows={rows} live={live} look={live && shown} />}
    </li>
  );
}

/** All there is to read about one task. There is nothing to write here: a helper takes no messages. */
function HelperBody({ id, helper, row, rows, live, look }: { id: string; helper: HelperRef; row: Row; rows: Row[]; live: boolean; look: boolean }) {
  const { id: conversationId, callId, taskId } = helper;
  const online = useStore(link, ({ status }) => status === "open");
  useEffect(() => {
    if (!look || !online) return;
    const ref = { id: conversationId, callId, taskId };
    void lookAt(ref);
    return () => lookAway(ref);
  }, [look, online, conversationId, callId, taskId]);
  useEffect(() => () => forgetHelper({ id: conversationId, callId, taskId }), [conversationId, callId, taskId]);
  const work = useStore(helperWork, workOf(helper));
  const report = row.report ?? work?.report ?? null;
  const steps = row.steps.length > 0 ? row.steps : (work?.steps ?? []);
  const earlier = row.steps.length > 0 ? row.earlier : (work?.earlier ?? 0);
  const began = row.startedMs !== null;
  const beside = hasEnded(row) ? besides(row, rows) : [];
  return (
    <div className="helper-body" id={id}>
      <h4>{words.taskAsked}</h4>
      <p className="pre-line">{row.task}</p>
      {row.check && <p className="pre-line">{words.taskCheck(row.check)}</p>}
      <p className="help">{filesLine(row)}</p>
      {row.needs.length > 0 && <p className="help">{words.taskNeeds(namesOf(row.needs))}</p>}
      {live && !work && !report ? <Loading label={words.openingHelper} /> : (
        <>
          {(began || steps.length > 0) && (
            <>
              <h4>{words.helperSteps}</h4>
              {earlier > 0 && <p className="help">{words.earlierSteps(earlier)}</p>}
              {steps.length > 0 ? <ol className="helper-steps">{steps.map((step) => <Step key={step.n} step={step} />)}</ol> : <p className="help">{words.noSteps}</p>}
              {beside.length > 0 && <p className="help">{words.workedBeside(namesOf(beside.map((other) => other.id)))}</p>}
            </>
          )}
          {live && !began && !hasEnded(row) && <p className="help">{words.notStarted}</p>}
          {!report && work?.text && (
            <>
              <h4>{words.helperText}</h4>
              {work.textCut && <p className="help">{words.textCut}</p>}
              <div className="helper-text" tabIndex={0} role="region" aria-label={`${words.helperText}: ${row.name}`}><Markdown text={work.text} streaming={row.state === "running"} /></div>
            </>
          )}
          {report && <><h4>{words.helperReport}</h4><Markdown text={report.text} />{report.cut && <p className="help">{words.reportCut}</p>}</>}
        </>
      )}
    </div>
  );
}

function Step({ step }: { step: HelperStep }) {
  const line = stepLine(step);
  return (
    <li className={`helper-step helper-step-${step.state}`}>
      {step.state === "running" ? <span className="spinner" aria-hidden="true" /> : <Icon name={step.state === "done" ? "check" : "warning"} size={14} />}
      <span className="visually-hidden">{step.state === "running" ? words.running : step.state === "done" ? words.ok : words.failed}: </span>
      <span className="helper-step-name">{words.names[step.tool] ?? step.tool}</span>
      <span className="helper-step-line">{line}</span>
    </li>
  );
}

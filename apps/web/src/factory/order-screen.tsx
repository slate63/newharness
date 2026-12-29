import { mostTries, type OrderLog, type Result, type WorkOrder } from "@newharness/protocol";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { ScreenHead } from "../conversation/conversation-screen.tsx";
import { Part } from "../settings/part.tsx";
import { attempt, call, explain } from "../state/calls.ts";
import { dropOrder, factory, loadFactory, openOrder, putOrder, useLine } from "../state/factory.ts";
import { go, routeAddress } from "../state/route.ts";
import { useStore } from "../state/store.ts";
import { showToast } from "../state/toasts.ts";
import { useIsThere } from "../state/workspaces.ts";
import { strings } from "../strings.ts";
import { Button } from "../ui/button.tsx";
import { ConfirmDialog } from "../ui/dialog.tsx";
import { DiffCount, DiffView } from "../ui/diff-view.tsx";
import { formatAgo, formatFull, formatSpan, formatWhen } from "../ui/format.ts";
import { Icon } from "../ui/icons.tsx";
import { ActionButton, Badge, Loading, Notice } from "../ui/parts.tsx";
import { draftOf } from "./brief-draft.ts";
import { BriefPart, setBriefDraft, useBriefDraft } from "./brief-part.tsx";
import { stepsOf } from "./groups.ts";
import { LineDialog } from "./line-dialog.tsx";
import { standOf, tryNow } from "./order-words.ts";
import { Results } from "./results.tsx";
import { TurnDownDialog } from "./turn-down.tsx";
import "../styles/factory.css";

const words = strings.factory;

export function OrderScreen({ id }: { id: string }) {
  useEffect(() => openOrder(id), [id]);
  const opened = useStore(factory, (state) => (state.opened?.id === id ? state.opened : null));
  const order = opened?.order;
  return (
    <>
      <ScreenHead title={order ? words.name(order.number, order.title) : words.order}>
        <a className="button button-quiet button-small" href={routeAddress({ screen: "factory" })} aria-label={words.back}><Icon name="chevronLeft" size={16} /><span className="only-wide">{words.back}</span></a>
      </ScreenHead>
      <div className="screen-body factory">
        {opened?.problem && <Notice tone="error">{opened.problem}</Notice>}
        {order ? <Order order={order} log={opened.log} /> : !opened?.problem && <Loading />}
      </div>
    </>
  );
}

function Order({ order, log }: { order: WorkOrder; log: OrderLog[] }) {
  const { id, report, createdAt, briefHash, state, workspaceId, commit } = order;
  const line = useLine(order.lineId);
  /** The brief that the person saw. One that came from somewhere else since then has to be read before it is approved. */
  const [read, setRead] = useState(briefHash);
  // The first one is seen when it arrives.
  if (read === null && briefHash !== null) setRead(briefHash);
  const isNew = state === "approve" && briefHash !== read;
  const isEditing = useBriefDraft(id) !== null;
  const hasCopy = useIsThere(workspaceId);
  const showsChanges = workspaceId !== null && hasCopy && ["repair", "clean", "ready", "stopped"].includes(state);
  return (
    <>
      <Stand key={id} text={standOf(order)} />
      <p className="facts">{line && <bdi>{words.lineOf(line.name)}</bdi>}<span title={formatFull(createdAt)}>{words.since(formatAgo(createdAt))}</span></p>
      <Trail order={order} log={log} />
      <Next order={order} hasNewBrief={isNew} />
      <Evidence order={order} log={log} />
      {isNew && !isEditing && <div role="alert"><Notice tone="warn" action={<Button small onClick={() => setRead(briefHash)}>{words.briefRead}</Button>}>{words.briefChanged}</Notice></div>}
      <BriefPart order={order} onSaved={setRead} />
      {/* Another commit is another copy, and other work can have changed the files. */}
      {showsChanges && <Changes key={`${workspaceId} ${commit}`} copyId={workspaceId} />}
      <Part title={words.report}><p className="factory-text factory-report" dir="auto">{report}</p></Part>
      <Log log={log} />
    </>
  );
}

/** Tells people who cannot see the page that the order has moved on. Where it stood when the page was opened is no news. */
function Stand({ text }: { text: string }) {
  const [known, setKnown] = useState(text);
  const [hasMoved, setMoved] = useState(false);
  if (text !== known) { setKnown(text); setMoved(true); }
  return <p className="visually-hidden" role="status">{hasMoved && text}</p>;
}

function Trail({ order, log }: { order: WorkOrder; log: OrderLog[] }) {
  const { names, stands, tries, label } = words.trail;
  if (log.length === 0) return null;
  return (
    <ol className="factory-trail" aria-label={label}>
      {stepsOf(order, log).map(({ step, stands: how, ms }) => (
        <li key={step} className={`factory-step factory-step-${how}`} aria-current={how === "now" ? "step" : undefined}>
          <span className="factory-step-name">{names[step]}</span>
          <span className="factory-step-stand">{[stands[how], step === "repair" && how === "done" && order.try > 0 ? tries(order.try) : "", how !== "next" && ms > 0 && step !== "ready" ? formatSpan(ms) : ""].filter(Boolean).join(", ")}</span>
        </li>
      ))}
    </ol>
  );
}

/** What happens now, and what the person can do about it. */
function Next({ order, hasNewBrief }: { order: WorkOrder; hasNewBrief: boolean }) {
  const { id, number, title, state, asks, reason, brief, briefHash, branch, workspaceId, conversationId, checking } = order;
  const hasCopy = useIsThere(workspaceId);
  const line = useLine(order.lineId);
  const ahead = useStore(factory, ({ orders }) => orders?.find((each) => each.lineId === order.lineId && each.state === "waiting" && each.asks !== null && each.number < number) ?? null);
  const isEditing = useBriefDraft(id) !== null;
  const [dialog, setDialog] = useState<"down" | "delete" | "line" | null>(null);
  const top = useRef<HTMLHeadingElement>(null);
  const hasActed = useRef(false);
  // What the person pressed is gone once the order has moved on. Whoever uses the keyboard goes on from here, and not from the top of the page.
  useEffect(() => {
    if (hasActed.current && document.activeElement === document.body) top.current?.focus();
    hasActed.current = isEditing;
  }, [state, asks?.kind, dialog, isEditing]);
  const change = (request: () => Promise<WorkOrder>) => (): Promise<unknown> => attempt(async () => {
    hasActed.current = true;
    try { putOrder(await request()); } catch (error) {
      hasActed.current = false;
      // What was shown is out of date, so it is asked for anew.
      void attempt(loadFactory, () => undefined);
      throw error;
    }
  });
  const goOn = (label: string, look: "primary" | "plain"): ReactNode => <ActionButton look={look} action={change(() => call("factory.goOn", { id }))}>{label}</ActionButton>;
  const remove = (): Promise<unknown> => attempt(async () => { await call("factory.deleteOrder", { id }); go({ screen: "factory" }); dropOrder(id); });
  const down = <Button key="down" needsServer onClick={() => setDialog("down")}>{words.turnDown}</Button>;
  const open = (at: string, label: string, look = ""): ReactNode => <a className={`button${look}`} href={routeAddress({ screen: "workspaces", id: at })}>{label}</a>;
  const copy = hasCopy && workspaceId !== null && open(workspaceId, words.next.copy), workspace = line && open(line.workspaceId, words.next.workspace);
  const talk = conversationId !== null && <a className="button" href={routeAddress({ screen: "conversation", id: conversationId })}>{words.next.watch}</a>;
  const approve = change(async () => {
    const next = await call("factory.approve", { id, briefHash: briefHash ?? "" });
    showToast("info", words.approved);
    return next;
  });

  const say = words.next;
  const { heading, text, actions, isWorking = false } = ((): { heading: string; text: ReactNode; actions: ReactNode; isWorking?: boolean } => {
    if (state === "waiting") {
      const why = asks?.text ?? ahead?.asks?.text;
      const settings = line && <Button onClick={() => setDialog("line")}>{words.lineSettings}</Button>;
      return why === undefined ? { heading: say.waiting, text: <p>{say.waitingText}</p>, actions: down }
        : { heading: asks ? say.waits : say.waiting, text: <>{!asks && ahead && <p>{say.waitsFor(ahead.number)}</p>}<p className="factory-text">{why}</p><p className="help">{say.cannotText}</p></>, actions: <>{asks && goOn(say.cannotAction, "primary")}{workspace}{settings}{down}</> };
    }
    switch (asks?.kind) {
      case "release": return {
        heading: say.release, text: <><p className="factory-text"><code>{asks.path}</code></p><p>{say.releaseText}</p></>,
        actions: <><ActionButton look="primary" action={change(() => call("factory.release", { id, path: asks.path }))}>{say.releaseAction}</ActionButton>{goOn(say.without, "plain")}{talk}{down}</>,
      };
      case "packages": return { heading: say.packages, text: <><p className="factory-text">{asks.text}</p><p>{say.packagesText}</p></>, actions: <>{goOn(say.packagesAction, "primary")}{workspace}{down}</> };
      case "work-ended": return { heading: say.ended, text: <><p className="factory-text">{asks.text}</p><p>{say.endedText}</p></>, actions: <>{goOn(say.endedAction, "primary")}{talk}{down}</> };
      case "cannot-now": return { heading: say.cannot, text: <><p className="factory-text">{asks.text}</p><p className="help">{say.cannotText}</p></>, actions: <>{goOn(say.cannotAction, "primary")}{copy}{workspace}{down}</> };
    }
    switch (state) {
      case "brief": return conversationId === null ? { heading: say.briefWaits, text: <p>{say.briefWaitsText}</p>, actions: down } : { heading: say.brief, text: <p>{say.briefText}</p>, actions: <>{talk}{down}</>, isWorking: true };
      case "approve": return {
        heading: say.approve, text: <p>{say.approveText}</p>,
        actions: <>
          <ActionButton look="primary" blocked={isEditing ? words.editing : hasNewBrief ? words.readFirst : null} action={approve}>{words.approve}</ActionButton>
          {!isEditing && brief && briefHash !== null && <Button needsServer blocked={hasNewBrief ? words.readFirst : null} onClick={() => setBriefDraft(id, draftOf(brief, briefHash))}>{words.editBrief}</Button>}
          {down}
        </>,
      };
      case "reproduce": case "repair": case "clean": return {
        heading: say[state], isWorking: true, actions: <>{talk}{down}</>,
        text: <>
          {(state !== "clean" || checking) && <p>{state !== "clean" && say.tryOf(tryNow(order), mostTries[state])} {checking && say.checking}</p>}
          {reason && <><p>{say.before}</p><p className="factory-text">{reason}</p></>}
        </>,
      };
      case "ready": return { heading: say.ready, text: <><p>{say.readyText(branch ?? "")}</p><p>{say.readyDown}</p></>, actions: <>{hasCopy && workspaceId !== null && open(workspaceId, say.copy, " button-primary")}{down}</> };
      case "stopped": return {
        heading: say.stopped, text: <><p className="factory-text">{reason}</p><p>{say.stoppedText}{hasCopy && ` ${say.stoppedCopy}`}</p></>,
        actions: <>{down}{copy}{talk}</>,
      };
      case "turned-down": return { heading: say.down, text: <p className="factory-text">{reason}</p>, actions: <Button needsServer onClick={() => setDialog("delete")}>{words.delete}</Button> };
      default: return { heading: say.other, text: null, actions: null };
    }
  })();
  return (
    <section className="card factory-next" aria-label={say.label}>
      <h2 ref={top} tabIndex={-1} className="card-title">{isWorking && <span className="spinner" aria-hidden="true" />}{heading}</h2>
      {text}
      <div className="card-actions">{actions}</div>
      {dialog === "down" && <TurnDownDialog order={order} onClose={() => { hasActed.current = true; setDialog(null); }} />}
      {dialog === "line" && <LineDialog id={order.lineId} onClose={() => setDialog(null)} />}
      {dialog === "delete" && <ConfirmDialog danger title={words.deleteTitle} text={words.deleteText(words.name(number, title))} action={words.delete} onClose={() => setDialog(null)} onConfirm={() => { setDialog(null); void remove(); }} />}
    </section>
  );
}

/** What programs found, and not what the model said. */
function Evidence({ order: { state, test, changed, commit }, log }: { order: WorkOrder; log: OrderLog[] }) {
  const last = log.findLast(({ results }) => results.length > 0);
  if (!last && !changed) return null;
  const say = words.evidence;
  return (
    <Part title={say.title}>
      {state === "ready" && <p><strong>{say.shown}</strong></p>}
      <dl className="facts-list">
        {test !== null && <div><dt>{say.test}</dt><dd><code>{test}</code></dd></div>}
        {changed && <div><dt>{say.changed}</dt><dd>{test === null ? words.evidence.changedFiles(changed.files, changed.lines) : say.changedText(changed.files, changed.lines)}</dd></div>}
        {commit !== null && <div><dt>{say.commit}</dt><dd><code>{commit.slice(0, 10)}</code></dd></div>}
      </dl>
      {last && <><p className="help">{say.at(formatWhen(last.at))}</p><Results results={last.results} /></>}
    </Part>
  );
}

type Compared = Result<"workspaces.compare">;
/** Every file that the order changed in its copy. It is compared only when somebody asks, because that reads all files. */
function Changes({ copyId }: { copyId: string }) {
  const [found, setFound] = useState<Compared | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const compare = async (): Promise<void> => {
    setBusy(true);
    setProblem(null);
    try { setFound(await call("workspaces.compare", { id: copyId })); } catch (error) { setProblem(explain(error)); }
    setBusy(false);
  };
  const say = words.diff;
  return (
    <Part title={say.title}>
      {problem && <Notice tone="error">{problem}</Notice>}
      {found && <p className="help">{found.files.length + found.protected.length === 0 ? say.none : say.note}</p>}
      {found?.more && <Notice tone="warn">{say.more}</Notice>}
      {found && found.files.length > 0 && (
        <div className="changes factory-changes">
          {found.files.map(({ path, status, added, removed, binary, diff }) => (
            <details key={path} className="change" open={found.files.length <= 3}>
              <summary><code className="change-path">{path}</code>{status !== "modified" && <Badge tone={status === "added" ? "ok" : "danger"}>{strings.agent.statuses[status]}</Badge>}{!binary && <DiffCount added={added} removed={removed} />}</summary>
              {diff ? <DiffView diff={diff} label={path} /> : <p className="help">{binary ? strings.agent.binary : added + removed > 0 ? say.tooLarge : strings.agent.noDiff}</p>}
            </details>
          ))}
        </div>
      )}
      {found && found.protected.length > 0 && <div><p className="card-label">{say.protected}</p><ul className="names">{found.protected.map((path) => <li key={path}><code>{path}</code></li>)}</ul></div>}
      <Button small needsServer blocked={busy ? say.comparing : null} aria-busy={busy || undefined} onClick={() => void compare()}>{busy ? say.comparing : found ? strings.copies.again : say.show}</Button>
    </Part>
  );
}

function Log({ log }: { log: OrderLog[] }) {
  const say = words.log;
  return (
    <Part title={say.title}>
      <ol className="factory-log">
        {log.map(({ seq, at, state, reason, conversationId, commit, results }, index) => (
          <li key={seq}>
            <p className="factory-log-line"><time dateTime={at} title={formatFull(at)}>{formatWhen(at)}</time><strong>{index === 0 ? say.received : say.states[state]}</strong>{conversationId !== null && <a href={routeAddress({ screen: "conversation", id: conversationId })}>{say.conversation}</a>}{commit !== null && <span>{say.commit(commit.slice(0, 10))}</span>}</p>
            {reason && <p className="factory-text">{reason}</p>}
            {results.length > 0 && <details><summary>{say.checks(results.length)}</summary><Results results={results} /></details>}
          </li>
        ))}
      </ol>
    </Part>
  );
}

import type { Finding, Review } from "@newharness/protocol";
import { useEffect, useMemo, useState } from "react";
import { ScreenHead } from "../conversation/conversation-screen.tsx";
import { PanelHead } from "../panel/side-panel.tsx";
import { attempt, call, explain } from "../state/calls.ts";
import { lookAtReview, openReview, putReview, type ReviewLine, reviews, sendFindings, useReview } from "../state/reviews.ts";
import { useStore } from "../state/store.ts";
import { openFile } from "../state/workfiles.ts";
import { strings } from "../strings.ts";
import { Button } from "../ui/button.tsx";
import { ConfirmDialog } from "../ui/dialog.tsx";
import { DiffView } from "../ui/diff-view.tsx";
import { formatWhen } from "../ui/format.ts";
import { ActionButton, Badge, Loading, Notice } from "../ui/parts.tsx";
import "../styles/reviews.css";

const words = strings.reviews;
const tones = { high: "danger", medium: "warn", low: "plain" } as const;

export function titleOf({ of }: Pick<Review, "of">): string {
  if (of.kind === "branch") return words.of.branch(of.base);
  return of.kind === "files" ? words.of.files(of.paths.length) : words.of[of.kind];
}
/** Where it stands, in a few words. */
export function stateOf({ state, done, total }: Pick<Review, "state" | "done" | "total">): string {
  if (state === "running") return words.states.running(Math.min(done + 1, total), total);
  return state === "stopped" ? words.stoppedAt(done, total) : words.states[state];
}

/** One review at an address of its own. */
export function ReviewScreen({ id }: { id: string }) {
  const review = useReview(id);
  return <><ScreenHead title={review ? titleOf(review) : words.title} /><div className="screen-body review"><ReviewView id={id} /></div></>;
}
/** The same beside the conversation. */
export function ReviewPanel() {
  const id = useStore(reviews, (state) => state.beside), review = useReview(id);
  return <><PanelHead><h2><bdi>{review ? titleOf(review) : words.title}</bdi></h2></PanelHead><div className="panel-body review">{id !== null && <ReviewView key={id} id={id} />}</div></>;
}

/** Reviews to open again. */
export function ReviewLinks({ lines }: { lines: readonly ReviewLine[] }) {
  if (!lines.length) return null;
  return (
    <ul className="review-links" aria-label={words.earlier}>
      {lines.map((line) => <li key={line.id}><Button small look="quiet" icon="research" onClick={() => openReview(line)}><span><bdi>{titleOf(line)}</bdi>, {formatWhen(line.createdAt)}: {stateOf(line)}</span></Button></li>)}
    </ul>
  );
}

function ReviewView({ id }: { id: string }) {
  const review = useReview(id);
  const [problem, setProblem] = useState<string | null>(null);
  const [posting, setPosting] = useState(false);
  useEffect(() => {
    let wanted = true;
    // Asked each time it is opened: the files may have changed since.
    lookAtReview(id).then(() => { if (wanted) setProblem(null); }, (error: unknown) => { if (wanted) setProblem(explain(error)); });
    return () => { wanted = false; };
  }, [id]);
  if (!review) return problem ? <Notice tone="error">{problem}</Notice> : <Loading />;
  const { state, findings, notReviewed, leftOut, total, done, why, createdAt } = review;
  const isAtWork = state === "running" || state === "waiting", by = (wanted: Finding["state"]): Finding[] => findings.filter((finding) => finding.state === wanted);
  const open = by("open"), aside = by("set-aside"), dismissed = by("dismissed"), over = findings.filter((finding) => finding.state === "applied" || finding.state === "posted");
  return (
    <>
      <div className="review-state">
        <span role="status">{stateOf(review)}</span>
        {isAtWork && <progress max={total} value={done} aria-hidden="true" />}
        {isAtWork && <ActionButton small needsServer icon="stop" action={() => attempt(async () => putReview(await call("reviews.stop", { id })))}>{words.stop}</ActionButton>}
        {!isAtWork && done < total && <ActionButton small needsServer icon="play" action={() => attempt(async () => putReview(await call("reviews.goOn", { id })))}>{words.goOn}</ActionButton>}
        <span className="help">{words.when(formatWhen(createdAt))}</span>
      </div>
      {why && <Notice tone={state === "failed" ? "error" : "info"}>{why}</Notice>}
      {!findings.length && <p>{state === "done" ? words.nothing(total - notReviewed.length, total) : words.nothingYet}</p>}
      <div className="row-actions">
        {open.length > 1 && <ActionButton small needsServer icon="agent" action={() => sendFindings(review, open)}>{words.allToAgent(open.length)}</ActionButton>}
        {review.of.kind === "pull" && open.length > 0 && <Button small needsServer onClick={() => setPosting(true)}>{words.post}</Button>}
      </div>
      {posting && <PostDialog review={review} findings={open} onClose={() => setPosting(false)} />}
      <Findings review={review} list={open} />
      <Folded title={words.setAside} help={words.setAsideHelp} review={review} list={aside} />
      <Folded title={words.done} review={review} list={over} />
      <Folded title={words.dismissed} review={review} list={dismissed} />
      <Names title={words.notReviewed} help={words.notReviewedHelp} list={notReviewed} />
      <Names title={words.leftOut} list={leftOut} />
    </>
  );
}

/** Shows every word that goes out. */
function PostDialog({ review: { id }, findings, onClose }: { review: Review; findings: readonly Finding[]; onClose: () => void }) {
  const [shown] = useState(findings);
  const [ticked, setTicked] = useState<readonly string[]>(() => findings.map((finding) => finding.id));
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const post = async (): Promise<void> => {
    setBusy(true);
    setProblem(null);
    await attempt(async () => { putReview(await call("reviews.post", { id, findingIds: [...ticked] })); onClose(); }, setProblem);
    setBusy(false);
  };
  return (
    <ConfirmDialog title={words.postTitle(ticked.length)} text={words.postText} action={words.postAction} busy={busy} onClose={onClose} onConfirm={() => { if (ticked.length) void post(); else setProblem(words.postNone); }}>
      <ul className="review-post" aria-label={words.postList}>
        {shown.map(({ id: each, path, line, problem: text }) => (
          <li key={each}><label className="radio"><input type="checkbox" checked={ticked.includes(each)} onChange={(event) => setTicked(event.target.checked ? [...ticked, each] : ticked.filter((other) => other !== each))} /><span><code>{words.place(path, line)}</code><br /><bdi>{text}</bdi></span></label></li>
        ))}
      </ul>
      <div role="alert">{problem && <Notice tone="error">{problem}</Notice>}</div>
    </ConfirmDialog>
  );
}

function Findings({ review, list }: { review: Review; list: readonly Finding[] }) {
  return list.length > 0 && <ul className="review-findings">{list.map((finding) => <FindingRow key={finding.id} review={review} finding={finding} />)}</ul>;
}
function Folded({ title, help, review, list }: { title: (count: number) => string; help?: string; review: Review; list: readonly Finding[] }) {
  if (!list.length) return null;
  return <details className="review-fold"><summary>{title(list.length)}</summary>{help && <p className="help">{help}</p>}<Findings review={review} list={list} /></details>;
}
function Names({ title, help, list }: { title: (count: number) => string; help?: string; list: readonly string[] }) {
  if (!list.length) return null;
  return <details className="review-fold"><summary>{title(list.length)}</summary>{help && <p className="help">{help}</p>}<ul className="review-names">{list.map((name, index) => <li key={`${index} ${name}`}><code>{name}</code></li>)}</ul></details>;
}

/** The two texts as the lines of a change. Where they stand in the file is not said, so the numbers are not shown. */
const asDiff = ({ old, new: fresh }: { old: string; new: string }): string => ["@@ -1 +1 @@", ...old.split("\n").map((line) => `-${line}`), ...(fresh === "" ? [] : fresh.split("\n").map((line) => `+${line}`))].join("\n");

function FindingRow({ review, finding }: { review: Review; finding: Finding }) {
  const { id: findingId, path, line, quote, problem, seriousness, state, proposal, stale } = finding, { id, workspaceId } = review;
  const place = words.place(path, line), label = (action: string): string => words.label(action, place);
  const diff = useMemo(() => (proposal ? asDiff(proposal) : null), [proposal]);
  const isOver = state === "applied" || state === "posted", { kind } = review.of;
  const ask = (method: "reviews.propose" | "reviews.apply") => (): Promise<unknown> => attempt(async () => putReview(await call(method, { id, findingId })));
  const decide = (next: "open" | "dismissed") => (): Promise<unknown> => attempt(async () => putReview(await call("reviews.decide", { id, findingId, state: next })));
  return (
    <li className="review-finding">
      <p className="review-place"><Badge tone={tones[seriousness]}>{words.seriousness[seriousness]}</Badge> <code>{place}</code>{state === "applied" && <Badge tone="ok">{words.applied}</Badge>}{state === "posted" && <Badge tone="ok">{words.posted}</Badge>}</p>
      <pre className="review-quote"><code>{quote}</code></pre>
      <p className="review-problem" dir="auto">{problem}</p>
      {stale && <p className="help">{kind === "pull" || kind === "branch" ? words.elsewhere[kind] : words.stale}</p>}
      {diff !== null && !isOver && <div className="review-change"><h4>{words.proposal}</h4><DiffView diff={diff} label={path} /></div>}
      <div className="row-actions">
        <Button small look="quiet" aria-label={label(words.show)} onClick={() => openFile(workspaceId, path, line)}>{words.show}</Button>
        {!isOver && state !== "dismissed" && (
          <>
            {proposal && <ActionButton small look="primary" needsServer hint={words.applyHint} busyLabel={words.applying} aria-label={label(words.apply)} action={ask("reviews.apply")}>{words.apply}</ActionButton>}
            <ActionButton small needsServer busyLabel={words.proposing} aria-label={label(proposal ? words.proposeAgain : words.propose)} action={ask("reviews.propose")}>{proposal ? words.proposeAgain : words.propose}</ActionButton>
            <ActionButton small needsServer aria-label={label(words.toAgent)} action={() => sendFindings(review, [finding])}>{words.toAgent}</ActionButton>
          </>
        )}
        {!isOver && state !== "open" && <ActionButton small look="quiet" needsServer aria-label={label(words.takeBack)} action={decide("open")}>{words.takeBack}</ActionButton>}
        {!isOver && state !== "dismissed" && <ActionButton small look="quiet" needsServer aria-label={label(words.dismiss)} action={decide("dismissed")}>{words.dismiss}</ActionButton>}
      </div>
    </li>
  );
}

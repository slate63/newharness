import type { FileChange, Pull, PullCheck, PullThread, Workspace } from "@newharness/protocol";
import { useEffect, useId, useMemo, useState, type ReactNode } from "react";
import { LinkDialog, LinkRules } from "../conversation/link-dialog.tsx";
import { ScreenHead } from "../conversation/conversation-screen.tsx";
import { Markdown } from "../markdown/markdown.tsx";
import { PanelHead } from "../panel/side-panel.tsx";
import { useCommandsProblem } from "../skills/facts.tsx";
import { ReviewsOfPull } from "../reviews/reviews-beside.tsx";
import { attempt, call, explain } from "../state/calls.ts";
import { gitHosts, loadGitHosts } from "../state/git-hosts.ts";
import { loadPulls, lookAgain, openPull, pulls, putPull, refreshPull, standsOn, usePull, usePullsOf } from "../state/pulls.ts";
import { routeAddress } from "../state/route.ts";
import { useStore } from "../state/store.ts";
import { showToast } from "../state/toasts.ts";
import { changeWorkspace, useWorkspace } from "../state/workspaces.ts";
import { strings } from "../strings.ts";
import { Button } from "../ui/button.tsx";
import { ConfirmDialog } from "../ui/dialog.tsx";
import { DiffCount, DiffView } from "../ui/diff-view.tsx";
import { SelectField, TextArea } from "../ui/field.tsx";
import { formatWhen } from "../ui/format.ts";
import { ActionButton, Badge, Loading, Notice } from "../ui/parts.tsx";
import { CommitDialog } from "./commit-dialog.tsx";
import { FixAlone, FixChecks, FixStranger, FixThread } from "./fix-buttons.tsx";
import { OpenPullDialog } from "./open-pull.tsx";
import { pushPull } from "./push.ts";
import { StateBadge } from "./state-badge.tsx";
import { WorkflowQuestion } from "./workflow-question.tsx";
import "../styles/pulls.css";

const words = strings.pulls.page;
const checkTones = { waiting: "plain", running: "accent", passed: "ok", failed: "danger", skipped: "plain" } as const;
const fileTones = { added: "ok", modified: "plain", deleted: "danger" } as const;

/** One pull request at an address of its own. */
export function PullScreen({ id }: { id: string }) {
  const pull = usePull(id);
  return <><ScreenHead title={pull ? words.name(pull.number, pull.title) : words.list} /><div className="screen-body pull"><PullView id={id} /></div></>;
}
/** The same beside the conversation. */
export function PullPanel() {
  const id = useStore(pulls, (state) => state.beside);
  const pull = usePull(id);
  return <><PanelHead><h2><bdi>{pull ? words.name(pull.number, pull.title) : words.list}</bdi></h2></PanelHead><div className="panel-body pull">{id !== null && <PullView key={id} id={id} />}</div></>;
}

/** In the changes of agent work: the pull requests that were opened from it, and the way to open one. Only where the host is saved. */
export function PullsBeside({ workspace, conversationId }: { workspace: Workspace; conversationId: string }) {
  const { id, origin, busy, git } = workspace;
  const hosts = useStore(gitHosts);
  const own = usePullsOf(id).filter((pull) => pull.conversationId === conversationId || (pull.state === "open" && standsOn(pull, workspace)));
  const [opening, setOpening] = useState(false);
  const isSaved = workspace.kind === "clone" && git !== null && URL.canParse(origin) && (hosts?.some(({ address }) => address === new URL(origin).origin) ?? false);
  useEffect(() => { if (!gitHosts.get()) void attempt(loadGitHosts, () => undefined); }, []);
  useEffect(() => { if (isSaved) void attempt(() => loadPulls(id), () => undefined); }, [id, isSaved]);
  if (!isSaved) return null;
  return (
    <div className="row-actions">
      {own.map((pull) => <Button key={pull.id} small look="quiet" icon="branch" onClick={() => openPull(pull)}><bdi>{words.name(pull.number, pull.title)}</bdi></Button>)}
      {!own.some(({ state }) => state === "open") && <Button small needsServer blocked={busy ? strings.workspaces.gitBusy : null} onClick={() => setOpening(true)}>{words.open}</Button>}
      {opening && <OpenPullDialog workspace={workspace} conversationId={conversationId} onClose={() => setOpening(false)} onOpened={openPull} />}
    </div>
  );
}

/** Everything about one pull request. What the host said last is there at once, and it is asked again. */
function PullView({ id }: { id: string }) {
  const pull = usePull(id);
  const [{ isAsked, problem }, setAsked] = useState<{ isAsked: boolean; problem: string | null }>({ isAsked: false, problem: null });
  const [link, setLink] = useState<string | null>(null);
  // Whoever can write a remark can put a link in it.
  const rules = useMemo(() => ({ known: () => false, ask: setLink }), []);
  useEffect(() => {
    let wanted = true;
    const tell = (text: string | null): void => { if (wanted) setAsked({ isAsked: true, problem: text }); };
    void lookAgain(id).then(() => refreshPull(id)).then(() => tell(null), (error: unknown) => tell(explain(error)));
    return () => { wanted = false; };
  }, [id]);
  const isWatched = pull?.watching ?? false;
  useEffect(() => {
    if (!isWatched) return;
    // As long as it is looked at, the server asks the host more often. What is new arrives by itself.
    const timer = setInterval(() => { if (document.visibilityState === "visible") void lookAgain(id); }, 20_000);
    return () => clearInterval(timer);
  }, [id, isWatched]);
  const refresh = (): Promise<void> => refreshPull(id).then(() => setAsked({ isAsked: true, problem: null }), (error: unknown) => setAsked({ isAsked: true, problem: explain(error) }));
  if (!pull) return isAsked ? <p>{words.gone}</p> : <Loading label={words.asking} />;
  const { address, head, base, author, body, checkedAt, workspaceId } = pull;
  return (
    <LinkRules value={rules}>
      <p className="pull-facts"><StateBadge pull={pull} /> <bdi>{words.from(head, base)}</bdi> <bdi>{words.by(author)}</bdi> {address && <a href={address} target="_blank" rel="noopener noreferrer">{words.atHost}</a>} <a href={routeAddress({ screen: "workspaces", id: workspaceId })}>{words.workspace}</a></p>
      {problem && <Notice tone="error">{problem} {words.asOf(formatWhen(checkedAt))}</Notice>}
      {!isAsked ? <Loading label={words.asking} /> : <div className="row-actions"><ActionButton small look="quiet" icon="retry" action={refresh}>{words.refresh}</ActionButton><span className="help">{formatWhen(checkedAt)}</span></div>}
      <Steps pull={pull} />
      {body.trim() && <div className="pull-text"><Markdown text={body} /></div>}
      <ReviewsOfPull pull={pull} />
      <Checks pull={pull} />
      <Remarks pull={pull} />
      <Changes key={pull.headCommit} id={id} />
      {link !== null && <LinkDialog address={link} why={words.link} onClose={() => setLink(null)} />}
    </LinkRules>
  );
}

const Section = ({ title, children }: { title: string; children: ReactNode }) => { const id = useId(); return <section className="pull-part" aria-labelledby={id}><h3 id={id}>{title}</h3>{children}</section>; };

/** Getting its files here, pushing to it, and merging it. */
function Steps({ pull }: { pull: Pull }) {
  const { id, workspaceId, state, fromFork, mergeable, why, watching } = pull;
  const workspace = useWorkspace(workspaceId);
  const [dialog, setDialog] = useState<"commit" | "merge" | null>(null);
  const [workflows, setWorkflows] = useState<string[] | null>(null);
  if (state !== "open") return null;
  const busy = workspace?.busy ? strings.workspaces.gitBusy : null;
  const isHere = standsOn(pull, workspace), changed = workspace?.git?.changed ?? 0;
  const push = (shown?: string[]): Promise<unknown> => attempt(async () => {
    const files = await pushPull(pull, { message: "", paths: null }, shown);
    if (files) setWorkflows(files); else showToast("info", strings.pulls.commit.pushed(pull.head));
  });
  return (
    <>
      <div className="row-actions">
        {workspace && !isHere && <ActionButton small blocked={busy} hint={words.checkoutHelp} action={() => changeWorkspace(call("pulls.checkout", { id }))}>{words.checkout}</ActionButton>}
        {isHere && !fromFork && (changed > 0 ? <Button small needsServer blocked={busy} onClick={() => setDialog("commit")}>{strings.pulls.commit.andPush}</Button> : <ActionButton small blocked={busy} action={() => push()}>{words.push}</ActionButton>)}
        <ActionButton small icon="bell" action={() => attempt(async () => putPull(await call("pulls.watch", { id, on: !watching })))}>{watching ? words.unwatch : words.watch}</ActionButton>
        <Button small look="primary" needsServer blocked={mergeable === "yes" ? null : why || words.mergeUnknown} onClick={() => setDialog("merge")}>{words.merge}</Button>
      </div>
      {mergeable !== "yes" && <p className="help">{why || words.mergeUnknown}</p>}
      {watching && <p className="help">{words.watching}</p>}
      <FixAlone pull={pull} />
      {workspace && isHere && <p className="help">{words.onBranch(workspace.name)} {fromFork && words.fork}</p>}
      {dialog === "commit" && <CommitDialog workspaceId={workspaceId} pull={pull} onClose={() => setDialog(null)} />}
      {dialog === "merge" && <MergeDialog pull={pull} onClose={() => setDialog(null)} />}
      {workflows && <WorkflowQuestion files={workflows} onClose={() => setWorkflows(null)} onConfirm={() => { setWorkflows(null); void push(workflows); }} />}
    </>
  );
}

const methods = ["merge", "squash", "rebase"] as const;
/** Names the commit that was shown when the dialog opened, also when a newer one arrives behind it. */
function MergeDialog({ pull: { id, number, base, headCommit }, onClose }: { pull: Pull; onClose: () => void }) {
  const [shown] = useState(headCommit);
  const [method, setMethod] = useState<(typeof methods)[number]>("merge");
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const merge = async (): Promise<void> => {
    setBusy(true);
    setProblem(null);
    await attempt(async () => {
      putPull(await call("pulls.merge", { id, headCommit: shown, method }));
      showToast("info", words.merged(number));
      onClose();
    }, setProblem);
    setBusy(false);
  };
  return (
    <ConfirmDialog title={words.mergeTitle(number, base)} text={words.mergeText(shown.slice(0, 10))} action={words.merge} busy={busy} onClose={onClose} onConfirm={() => void merge()}>
      <SelectField label={words.how} value={method} onChange={(value) => setMethod(methods.find((each) => each === value) ?? "merge")}>{methods.map((each) => <option key={each} value={each}>{words.methods[each]}</option>)}</SelectField>
      <div role="alert">{problem && <Notice tone="error">{problem}</Notice>}</div>
    </ConfirmDialog>
  );
}

function Checks({ pull }: { pull: Pull }) {
  const { id, checks, checksPartial, address } = pull;
  const cannotTest = useCommandsProblem() !== null;
  return (
    <Section title={words.checks}>
      {checks.length === 0 && <p className="help">{words.noChecks}</p>}
      {checks.length > 0 && <ul className="pull-checks">{checks.map((check) => <Check key={check.id} pullId={id} check={check} />)}</ul>}
      <FixChecks pull={pull} />
      {checksPartial && <p className="help">{words.partial} {address && <a href={address} target="_blank" rel="noopener noreferrer">{words.atHost}</a>}</p>}
      {cannotTest && <p className="help">{words.noTests}</p>}
    </Section>
  );
}
function Check({ pullId, check: { id, name, state, address, log } }: { pullId: string; check: PullCheck }) {
  /** Undefined until it was asked for, null when only the host has it. */
  const [text, setText] = useState<string | null | undefined>(undefined);
  return (
    <li>
      <div className="pull-check">
        <Badge tone={checkTones[state]}>{words.checkStates[state]}</Badge>
        <bdi className="pull-check-name">{address ? <a href={address} target="_blank" rel="noopener noreferrer">{name}</a> : name}</bdi>
        {log && (text === undefined
          ? <ActionButton small look="quiet" aria-label={words.logOf(name)} action={() => attempt(async () => setText((await call("pulls.log", { id: pullId, checkId: id })).text))}>{words.log}</ActionButton>
          : <Button small look="quiet" aria-label={`${words.hideLog}: ${name}`} onClick={() => setText(undefined)}>{words.hideLog}</Button>)}
      </div>
      {text === null && <p className="help">{words.noLog} {address && <a href={address} target="_blank" rel="noopener noreferrer">{words.atHost}</a>}</p>}
      {typeof text === "string" && <pre className="subject pull-log" tabIndex={0} role="region" aria-label={words.logOf(name)} ref={(element) => { if (element) element.scrollTop = element.scrollHeight; }}><code>{text}</code></pre>}
    </li>
  );
}

function Remarks({ pull }: { pull: Pull }) {
  const { threads, remarksCut, id } = pull;
  return (
    <Section title={words.remarks}>
      {threads.length === 0 && <p className="help">{words.noRemarks}</p>}
      {threads.map((thread) => <Thread key={thread.id} pull={pull} thread={thread} />)}
      {remarksCut && <p className="help">{words.remarksCut}</p>}
      {!threads.some(({ path }) => path === "") && <Answer label={words.remark} pullId={id} threadId={null} />}
    </Section>
  );
}
function Thread({ pull, thread }: { pull: Pull; thread: PullThread }) {
  const { id, path, line, resolved, outdated, comments } = thread;
  return (
    <article className="pull-thread">
      <h4>{path ? <code>{words.at(path, line)}</code> : words.whole} {outdated && <Badge>{words.outdated}</Badge>} {resolved && <Badge tone="ok">{words.resolved}</Badge>}</h4>
      {comments.map(({ id: remark, author, trusted, at, text }) => (
        <div key={remark} className="pull-remark">
          <p className="facts"><strong><bdi>{author}</bdi></strong>{!trusted && <Badge tone="warn">{words.stranger}</Badge>}{at && <span>{formatWhen(at)}</span>}</p>
          <Markdown text={text} />
          {!trusted && <FixStranger pull={pull} commentId={remark} author={author} />}
        </div>
      ))}
      <div className="row-actions"><Answer label={path ? words.answer : words.remark} pullId={pull.id} threadId={path ? id : null} /><FixThread pull={pull} thread={thread} /></div>
    </article>
  );
}
function Answer({ label, pullId, threadId }: { label: string; pullId: string; threadId: string | null }) {
  const [text, setText] = useState<string | null>(null);
  if (text === null) return <Button small needsServer onClick={() => setText("")}>{label}</Button>;
  const send = (): Promise<unknown> => attempt(async () => { putPull(await call("pulls.reply", { id: pullId, threadId, text: text.trim() })); setText(null); });
  return (
    <form className="pull-answer" onSubmit={(event) => event.preventDefault()}>
      <TextArea label={words.text} help={words.sendHelp} rows={3} maxLength={20_000} value={text} onChange={setText} autoFocus />
      <div className="row-actions"><ActionButton small look="primary" blocked={text.trim() ? null : strings.passwords.required} action={send}>{words.send}</ActionButton><Button small onClick={() => setText(null)}>{strings.cancel}</Button></div>
    </form>
  );
}

/** Taken from the host when they are asked for, because this server may hold only the newest commits. */
function Changes({ id }: { id: string }) {
  const [found, setFound] = useState<{ files: FileChange[]; more: boolean } | null>(null);
  const total = (found?.files ?? []).reduce((sum, each) => ({ added: sum.added + each.added, removed: sum.removed + each.removed }), { added: 0, removed: 0 });
  return (
    <Section title={words.changes}>
      {!found && <ActionButton small action={() => attempt(async () => setFound(await call("pulls.changes", { id })))}>{words.showChanges}</ActionButton>}
      {found && <p className="help" role="status">{found.files.length ? <>{strings.agent.files(found.files.length)} <DiffCount {...total} /></> : words.noChanges} {found.more && words.moreFiles}</p>}
      {found?.files.map(({ path, status, added, removed, binary, diff }) => (
        <details key={path} className="change" open={found.files.length === 1}>
          <summary><code className="change-path">{path}</code>{status !== "modified" && <Badge tone={fileTones[status]}>{strings.agent.statuses[status]}</Badge>}{!binary && <DiffCount added={added} removed={removed} />}</summary>
          {diff ? <DiffView diff={diff} label={path} /> : <p className="help">{binary ? strings.agent.binary : words.noLines}</p>}
        </details>
      ))}
    </Section>
  );
}

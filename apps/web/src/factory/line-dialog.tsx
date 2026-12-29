import type { FactoryLine, LineSettings, Result } from "@newharness/protocol";
import { useEffect, useId, useState, type ReactNode } from "react";
import { ModelField } from "../jobs/work-fields.tsx";
import { RequestError } from "../protocol-client.ts";
import { attempt, call, explain } from "../state/calls.ts";
import { dropLine, factory, loadFactory, putLine, useLine } from "../state/factory.ts";
import { preferences, updatePreferences } from "../state/preferences.ts";
import { routeAddress } from "../state/route.ts";
import { useStore } from "../state/store.ts";
import { useWorkspace, workspaces } from "../state/workspaces.ts";
import { strings } from "../strings.ts";
import { useAttemptHere } from "../ui/attempt-here.tsx";
import { Button, IconButton } from "../ui/button.tsx";
import { ConfirmDialog, Dialog } from "../ui/dialog.tsx";
import { SelectField, Switch, TextArea, TextField } from "../ui/field.tsx";
import { formatWait, formatWhen } from "../ui/format.ts";
import { ActionButton, Loading, Notice } from "../ui/parts.tsx";
import { draftOfLine, draftProblem, highest, limitNames, longestTry, mostChecks, numberProblem, patternProblem, settingsIn, unknownSettings, usualMinutes, type LineDraft } from "./line-draft.ts";
import { Results } from "./results.tsx";

const words = strings.factory.settings;
type Found = Result<"factory.propose">;

/** The settings of a line, or of a new one when there is no id. */
export function LineDialog({ id, onClose }: { id: string | null; onClose: () => void }) {
  // A new line gets its id when it is saved, and the next step, trying its checks, follows in the same dialog.
  const [saved, setSaved] = useState(id);
  const line = useLine(saved);
  const [workspaceId, setWorkspaceId] = useState("");
  const at = line?.workspaceId ?? workspaceId;
  const isTrying = line?.trying ?? false;
  const { found, start, problem, lookAgain } = useProposal(at, isTrying);
  const [isDirty, setDirty] = useState(false);
  const isGone = saved !== null && line === null;
  const again = <Button small needsServer onClick={lookAgain}>{words.lookAgain}</Button>;
  const settings = line?.settings ?? start;
  return (
    <Dialog wide title={line ? strings.factory.settingsOf(line.name) : words.new} onClose={onClose} unsaved={isDirty}>
      {isGone ? <p>{words.gone}</p> : (
        <>
          {!line && <><p>{words.lead}</p><WorkspaceChoice value={workspaceId} onChange={setWorkspaceId} /></>}
          {at && !found && !problem && !isTrying && <Loading label={words.looking} />}
          {problem && <Notice tone="error" action={again}>{problem}</Notice>}
          {/* A line that has its commands needs none named, and a try is told of below. */}
          {found?.problem && !(line && (found.possible || isTrying)) && <Notice tone="warn" action={found.possible ? undefined : again}>{found.problem}</Notice>}
          {line && <Trying line={line} isDirty={isDirty} />}
          {settings && <LineForm key={at} workspaceId={at} line={line} name={line?.name ?? workspaceName(at)} settings={settings} found={found} onDirty={setDirty} onSaved={setSaved} onClose={onClose} />}
          {!settings && <div className="dialog-actions"><Button onClick={onClose}>{strings.close}</Button></div>}
        </>
      )}
    </Dialog>
  );
}
const workspaceName = (id: string): string => workspaces.get().list?.find((each) => each.id === id)?.name ?? "";

/** `start`: the first settings that could be used. What the person writes begins with them, so nothing that is found later takes their place. */
type Proposal = { of: string; found: Found | null; start: LineSettings | null; problem: string | null };
/** What the server finds in the workspace. It is asked once, and again after a try or when the person wants it. */
function useProposal(workspaceId: string, isTrying: boolean): Proposal & { lookAgain: () => void } {
  const nothing: Proposal = { of: workspaceId, found: null, start: null, problem: null };
  const [state, setState] = useState(nothing);
  const [looks, setLooks] = useState(0);
  useEffect(() => {
    if (!workspaceId || isTrying) return;
    let wanted = true;
    const put = (next: Pick<Proposal, "problem"> & Partial<Proposal>): void => { if (wanted) setState((before) => ({ ...(before.of === workspaceId ? before : { of: workspaceId, found: null, start: null }), ...next })); };
    call("factory.propose", { workspaceId }).then(
      (found) => {
        put({ found, problem: null });
        if (wanted && found.possible) setState((before) => ({ ...before, start: before.start ?? found.settings ?? unknownSettings }));
      },
      (error: unknown) => { put({ problem: explain(error) }); },
    );
    return () => { wanted = false; };
  }, [workspaceId, isTrying, looks]);
  return { ...(state.of === workspaceId ? state : nothing), lookAgain: () => { setState((before) => ({ ...before, found: null, problem: null })); setLooks((before) => before + 1); } };
}

function WorkspaceChoice({ value, onChange }: { value: string; onChange: (id: string) => void }) {
  const list = useStore(workspaces, (state) => state.list) ?? [];
  const lines = useStore(factory, (state) => state.lines) ?? [];
  const free = list.filter(({ id, kind, copyOf }) => kind === "clone" && !copyOf && !lines.some((line) => line.workspaceId === id));
  if (free.length === 0) return <><p>{words.noWorkspace}</p><p><a href={routeAddress({ screen: "workspaces", id: null })}>{words.workspaces}</a></p></>;
  return (
    <SelectField label={words.workspace} value={value} onChange={onChange}>
      <option value="" disabled>{words.choose}</option>
      {free.map(({ id, name, git }) => <option key={id} value={id}>{name}{git && ` (${git.branch})`}</option>)}
    </SelectField>
  );
}

/** How the checks went on the unchanged code, and the switch that only a passed try opens. All of it is what the server says, because a try outlasts this page. */
function Trying({ line, isDirty }: { line: FactoryLine; isDirty: boolean }) {
  const { id, workspaceId, settings, on, problem, tried, trying: isTrying } = line;
  const busy = useWorkspace(workspaceId)?.busy ?? "";
  const git = useStore(preferences, (state) => state.settings?.git ?? null);
  const [author, setAuthor] = useState({ name: git?.name ?? "", email: git?.email ?? "" });
  const [wentWrong, attemptHere] = useAttemptHere();
  const needsAuthor = tried?.ok === true && !on && git !== null && !(git.name.trim() && git.email.trim());
  const isBusy = busy && !isTrying ? words.busy(busy) : null;
  const tryNow = (): Promise<unknown> => attemptHere(async () => {
    // The try goes on without this page, and how it went is with the line.
    try { putLine(await call("factory.tryChecks", { id })); } catch (error) { if (!(error instanceof RequestError && error.code === "disconnected")) throw error; }
  });
  const turn = (next: boolean): Promise<unknown> => attemptHere(async () => {
    if (next && needsAuthor) await updatePreferences({ git: { forAssistant: git.forAssistant, name: author.name.trim(), email: author.email.trim() } });
    putLine(await call("factory.switchLine", { id, on: next }));
  });
  const authorProblem = needsAuthor && !(author.name.trim() && author.email.trim()) ? strings.passwords.required : null;
  return (
    <Fields title={words.state}>
      {/* One element for a try and for how it ended, so that both are read out. */}
      <div role="status">
        {isTrying ? <p className="live-line"><span className="spinner" aria-hidden="true" />{words.trying}</p> : <p>{!tried ? words.notTried : (tried.ok ? words.passed : words.failed)(formatWhen(tried.at))}</p>}
        {!isTrying && problem && <Notice tone="error">{problem}</Notice>}
      </div>
      {!isTrying && tried && (tried.ok ? <details><summary>{strings.factory.log.checks(tried.results.length)}</summary><Results results={tried.results} /></details> : <Results results={tried.results} />)}
      <p className="help">{words.tryHelp(formatWait(longestTry(settings) * 60))}{on && ` ${words.tryWasOn}`}</p>
      <div className="row-actions"><ActionButton small look={tried?.ok ? "plain" : "primary"} busyLabel={strings.factory.states.trying} blocked={isTrying ? strings.factory.states.trying : isDirty ? words.saveFirst : isBusy} action={tryNow}>{words.try}</ActionButton></div>
      {needsAuthor && (
        <fieldset className="copy-author">
          <legend>{strings.copies.author}</legend>
          <div className="grid-two">
            <TextField label={strings.copies.authorName} value={author.name} onChange={(name) => setAuthor((before) => ({ ...before, name }))} maxLength={200} autoComplete="name" />
            <TextField label={strings.copies.authorEmail} value={author.email} onChange={(email) => setAuthor((before) => ({ ...before, email }))} maxLength={200} autoComplete="email" />
          </div>
        </fieldset>
      )}
      <Switch label={words.switch} help={on ? undefined : words.switchHelp} checked={on} blocked={on ? null : isTrying ? strings.factory.states.trying : isDirty ? words.saveFirst : !tried?.ok ? words.tryFirst : authorProblem} onChange={turn} />
      {wentWrong}
    </Fields>
  );
}

function Fields({ title, help, children }: { title: string; help?: ReactNode; children: ReactNode }) {
  const id = useId();
  return <section className="factory-fields" aria-labelledby={id}><h3 id={id}>{title}</h3>{help && <p className="help">{help}</p>}{children}</section>;
}

const same = (a: LineDraft, b: LineDraft): boolean => JSON.stringify(a) === JSON.stringify(b);

/** Files that a copy would hold and that may be nobody's business. "None" is said only when everything was looked at. */
function Keys({ found: { keys, unseen, whole } }: { found: Found }) {
  if (whole && keys.length === 0) return <p className="help">{words.noKeys} {words.notPackages}</p>;
  const names = (paths: string[]): ReactNode => <ul className="names">{paths.map((path) => <li key={path}><code>{path}</code></li>)}</ul>;
  return (
    <Notice tone="warn">
      {keys.length > 0 ? <><p>{words.keys}</p>{names(keys)}</> : <p>{words.keysUnknown}</p>}
      {unseen.length > 0 && <><p>{words.unseen}</p>{names(unseen)}</>}
      <p>{!whole && keys.length > 0 && `${words.moreKeys} `}{words.notPackages}</p>
    </Notice>
  );
}

function LineForm({ workspaceId, line, name, settings, found, onDirty, onSaved, onClose }: {
  workspaceId: string; line: FactoryLine | null; name: string; settings: FactoryLine["settings"]; found: Found | null; onDirty: (dirty: boolean) => void; onSaved: (id: string) => void; onClose: () => void;
}) {
  /** The line as it was when the person began to change it. */
  const [base, setBase] = useState(line);
  const now = draftOfLine(line?.name ?? name, line?.settings ?? settings), from = base ? draftOfLine(base.name, base.settings) : now;
  const [draft, setDraft] = useState(now);
  const [busy, setBusy] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [wentWrong, attemptHere] = useAttemptHere();
  const change = (next: Partial<LineDraft>): void => setDraft((before) => ({ ...before, ...next }));
  const isDirty = !same(draft, from), isNewer = line !== null && line.version > (base?.version ?? 0);
  // A try and the switch count as changes of the line too, but leave what is written here as it was.
  const isOther = isNewer && !busy && isDirty && !same(now, from) && !same(now, draft);
  const follow = (): void => { setBase(line); setDraft(now); };
  if (isNewer && !busy && !isOther) { if (same(now, from)) setBase(line); else follow(); }
  useEffect(() => { onDirty(isDirty); }, [isDirty, onDirty]);
  const missing = draftProblem(draft);
  const blocked = busy ? strings.saving : line && !isDirty ? strings.saved : isOther ? words.chooseSettings : (missing ?? (found && !found.possible ? found.problem : null));
  const save = async (): Promise<void> => {
    setBusy(true);
    const next = await attemptHere(async () => {
      try { return await call("factory.saveLine", { ...(base && { id: base.id, version: base.version }), workspaceId, name: draft.name.trim(), settings: settingsIn(draft) }); } catch (error) {
        // It can have changed without a word, so it is asked for anew.
        void attempt(loadFactory, () => undefined);
        throw error;
      }
    });
    if (next) {
      setBase(next);
      setDraft(draftOfLine(next.name, next.settings));
      putLine(next);
      onSaved(next.id);
    }
    setBusy(false);
  };
  const remove = async (): Promise<void> => {
    if (!line) return;
    setDeleting(false);
    if (await attemptHere(() => call("factory.deleteLine", { id: line.id }))) { onClose(); dropLine(line.id); }
  };
  const { checks, limits, models } = draft;
  const changeCheck = (at: number, next: Partial<LineDraft["checks"][number]>): void => change({ checks: checks.map((check, index) => (index === at ? { ...check, ...next } : check)) });
  return (
    <form onSubmit={(event) => { event.preventDefault(); if (blocked === null) void save(); }}>
      <Notice tone="warn"><p>{words.runs}</p><p>{words.fetches}</p></Notice>
      {found?.possible && <Keys found={found} />}
      <TextField label={words.name} value={draft.name} onChange={(next) => change({ name: next })} maxLength={120} />
      <Fields title={words.checks} help={words.checksHelp}>
        {checks.length === 0 && <p className="empty">{words.noChecks}</p>}
        {checks.map((check, index) => (
          // Checks have no name of their own that stays, and their order is what counts.
          <fieldset key={index} className="factory-check">
            <legend>{words.check(index + 1)}</legend>
            <div className="factory-check-head">
              <TextField label={words.checkName} value={check.name} onChange={(next) => changeCheck(index, { name: next })} maxLength={80} />
              <Minutes value={check.minutes} onChange={(minutes) => changeCheck(index, { minutes })} />
              <IconButton icon="close" label={words.removeCheck(check.name || words.check(index + 1))} onClick={() => change({ checks: checks.filter((_, at) => at !== index) })} />
            </div>
            <Command label={words.command} value={check.command} onChange={(command) => changeCheck(index, { command })} />
          </fieldset>
        ))}
        <div className="row-actions"><Button small icon="plus" blocked={checks.length >= mostChecks ? words.mostChecks : null} onClick={() => change({ checks: [...checks, { name: "", command: "", minutes: usualMinutes }] })}>{words.addCheck}</Button></div>
      </Fields>
      <Fields title={words.tests}>
        <Command label={words.all} help={words.allHelp} value={draft.all} onChange={(all) => change({ all })} />
        <Command label={words.one} help={words.oneHelp} value={draft.one} onChange={(one) => change({ one })} />
        <div className="factory-minutes"><Minutes value={draft.testMinutes} onChange={(testMinutes) => change({ testMinutes })} /></div>
      </Fields>
      <Fields title={words.patterns}>
        <TextArea label={words.testFiles} help={words.testFilesHelp} className="mono" spellCheck={false} rows={3} value={draft.testFiles} onChange={(testFiles) => change({ testFiles })} problem={patternProblem(draft.testFiles)} />
        <TextArea label={words.locked} help={words.lockedHelp} className="mono" spellCheck={false} rows={3} value={draft.locked} onChange={(locked) => change({ locked })} problem={patternProblem(draft.locked)} />
      </Fields>
      <Fields title={words.limits}>
        <div className="grid-three">{limitNames.map((each) => <TextField key={each} label={words.limitNames[each]} inputMode="numeric" value={limits[each]} onChange={(next) => change({ limits: { ...limits, [each]: next } })} problem={numberProblem(limits[each], highest.limits[each])} />)}</div>
      </Fields>
      <Fields title={words.models}>
        <div className="grid-two"><ModelField label={words.briefModel} value={models.brief} onChange={(brief) => change({ models: { ...models, brief } })} /><ModelField label={words.workModel} value={models.work} onChange={(work) => change({ models: { ...models, work } })} /></div>
      </Fields>
      <p className="help">{words.counts}</p>
      {wentWrong}
      {isOther && <div role="alert"><Notice tone="warn"><p>{words.changed}</p><div className="row-actions"><Button small onClick={() => setBase(line)}>{words.keep}</Button><Button small onClick={follow}>{words.take}</Button></div></Notice></div>}
      <div className="dialog-actions dialog-actions-stay">
        {line && <Button look="quiet" className="factory-delete" needsServer onClick={() => setDeleting(true)}>{words.delete}</Button>}
        <Button onClick={onClose}>{line && !isDirty ? strings.close : strings.cancel}</Button>
        <Button type="submit" look="primary" needsServer blocked={blocked}>{strings.save}</Button>
      </div>
      {deleting && line && <ConfirmDialog danger title={words.deleteTitle} text={words.deleteText(line.name)} action={strings.factory.delete} onClose={() => setDeleting(false)} onConfirm={() => void remove()} />}
    </form>
  );
}

const Minutes = ({ value, onChange }: { value: string; onChange: (value: string) => void }) => <TextField label={words.minutes} inputMode="numeric" value={value} onChange={onChange} problem={numberProblem(value, highest.minutes)} />;
/** Commands can be long, and have to be read whole. */
const Command = ({ label, help, value, onChange }: { label: string; help?: string; value: string; onChange: (value: string) => void }) => <TextArea label={label} help={help} className="mono" spellCheck={false} rows={2} maxLength={2000} value={value} onChange={onChange} />;

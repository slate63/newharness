import { mayHoldKey, type Pull, type Result } from "@newharness/protocol";
import { useEffect, useRef, useState } from "react";
import { attempt, call, explain } from "../state/calls.ts";
import { preferences, updatePreferences } from "../state/preferences.ts";
import { useStore } from "../state/store.ts";
import { showToast } from "../state/toasts.ts";
import { loadWorkspaces } from "../state/workspaces.ts";
import { strings } from "../strings.ts";
import { Button } from "../ui/button.tsx";
import { Dialog } from "../ui/dialog.tsx";
import { Switch, TextArea, TextField } from "../ui/field.tsx";
import { ActionButton, Badge, Loading, Notice } from "../ui/parts.tsx";
import { pushPull } from "./push.ts";
import { WorkflowQuestion } from "./workflow-question.tsx";
import "../styles/pulls.css";

const words = strings.pulls.commit;
const tones = { new: "ok", changed: "plain", deleted: "danger" } as const;
/** As many as the server lists. */
const mostListed = 5000;

/** Files to tick, a message, and the name the commit carries. Nothing is committed that is not ticked here. With `pull` the commit is pushed to the branch of that pull request at once. */
export function CommitDialog({ workspaceId: id, pull, onClose }: { workspaceId: string; pull?: Pull; onClose: () => void }) {
  const git = useStore(preferences, ({ settings }) => settings?.git ?? null);
  const [found, setFound] = useState<Result<"workspaces.gitFiles"> | null>(null);
  const [left, setLeft] = useState<ReadonlySet<string>>(new Set());
  const [message, setMessage] = useState("");
  const [suggesting, setSuggesting] = useState(false);
  const [name, setName] = useState(git?.name ?? "");
  const [email, setEmail] = useState(git?.email ?? "");
  const [changing, setChanging] = useState(false);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const [workflows, setWorkflows] = useState<string[] | null>(null);
  const pushes = pull !== undefined;
  /** What stands in the field now, for an answer that comes late: what the person wrote meanwhile stays. */
  const written = useRef("");
  const write = (text: string): void => { written.current = text; setMessage(text); };
  /** Counts the suggestions asked for, so that only the last one is used, and none after the dialog has closed. */
  const asked = useRef(0);
  useEffect(() => () => { asked.current = -1; }, []);

  useEffect(() => {
    let wanted = true;
    void (async () => {
      try {
        const next = await call("workspaces.gitFiles", { id });
        if (!wanted) return;
        setFound(next);
        const unticked = pushes ? next.changed.filter(({ path, state }) => state === "new" && mayHoldKey(path)) : [];
        if (unticked.length) setLeft(new Set(unticked.map(({ path }) => path)));
        if (!next.changed.length) return;
        setSuggesting(true);
        const mine = ++asked.current;
        // Without an answer the field stays empty, and nobody needs to be told.
        const answer = await attempt(() => call("workspaces.suggestCommit", { id, paths: null }), () => undefined);
        if (!wanted || mine !== asked.current) return;
        setSuggesting(false);
        if (answer?.message && !written.current.trim()) { written.current = answer.message; setMessage(answer.message); }
      } catch (error) {
        if (wanted) setProblem(explain(error));
      }
    })();
    return () => {
      wanted = false;
    };
  }, [id, pushes]);
  const suggest = async (paths: string[] | null): Promise<void> => {
    const mine = ++asked.current;
    setSuggesting(true);
    const answer = await attempt(() => call("workspaces.suggestCommit", { id, paths }), () => undefined);
    if (mine !== asked.current) return;
    setSuggesting(false);
    if (answer?.message && !written.current.trim()) write(answer.message);
  };

  const files = found?.changed ?? [];
  const chosen = files.filter(({ path }) => !left.has(path)).map(({ path }) => path);
  const tick = (path: string, on: boolean): void => setLeft((before) => { const next = new Set(before); if (on) next.delete(path); else next.add(path); return next; });
  const saved = git && git.name.trim() && git.email.trim() ? git : null;
  const asksAuthor = changing || !saved;
  const missing = !chosen.length ? words.noFiles : !message.trim() ? words.noMessage : asksAuthor && (!name.trim() || !email.trim()) ? words.noAuthor : null;
  const commit = async (shown?: string[]): Promise<void> => {
    setBusy(true);
    setProblem(null);
    await attempt(async () => {
      if (pull) {
        if (asksAuthor) { await updatePreferences({ git: { forAssistant: git?.forAssistant ?? false, name: name.trim(), email: email.trim() } }); setChanging(false); }
        const files = await pushPull(pull, { message: message.trim(), paths: chosen }, shown);
        if (files) { setWorkflows(files); return; }
        showToast("info", words.pushed(pull.head));
      } else {
        await call("workspaces.commit", { id, message: message.trim(), paths: chosen, ...(asksAuthor && { name: name.trim(), email: email.trim() }) });
        showToast("info", words.done(chosen.length));
        await loadWorkspaces();
      }
      onClose();
    }, setProblem);
    setBusy(false);
  };
  const action = pull ? words.andPush : words.action;
  return (
    <Dialog wide title={action} onClose={onClose} unsaved={message.trim() !== ""}>
      <form onSubmit={(event) => { event.preventDefault(); if (!missing && !busy) void commit(); }}>
        {!found && !problem && <Loading label={words.looking} />}
        {found && files.length === 0 && <p className="empty">{words.nothing}</p>}
        {files.length > 0 && (
          <>
            <fieldset className="commit-files">
              <legend>{words.files} <span className="help">{words.chosen(chosen.length, files.length)}</span></legend>
              {files.length > 1 && <label className="radio"><input type="checkbox" checked={chosen.length === files.length} onChange={(event) => setLeft(event.target.checked ? new Set() : new Set(files.map(({ path }) => path)))} /><span>{words.all}</span></label>}
              <ul>
                {files.map(({ path, state }) => (
                  <li key={path}><label className="radio"><input type="checkbox" checked={!left.has(path)} onChange={(event) => tick(path, event.target.checked)} /><span><code>{path}</code> {state !== "changed" && <Badge tone={tones[state]}>{words.states[state]}</Badge>}</span></label></li>
                ))}
              </ul>
              {files.length >= mostListed && <p className="help">{words.many}</p>}
            </fieldset>
            {files.some(({ path, state }) => pushes && state === "new" && mayHoldKey(path)) && <p className="help">{words.mayHoldKey}</p>}
            <TextArea label={words.message} help={words.messageHelp} rows={4} maxLength={5000} value={message} onChange={write} data-autofocus />
            <div className="commit-suggest" role="status">
              {suggesting ? <p className="live-line"><span className="spinner" aria-hidden="true" />{words.suggesting}</p> : <ActionButton small look="quiet" action={() => { write(""); return suggest(chosen.length === files.length ? null : chosen); }}>{words.suggest}</ActionButton>}
            </div>
            {asksAuthor || !saved ? (
              <>
                <TextField label={words.name} value={name} onChange={setName} maxLength={200} autoComplete="name" />
                <TextField label={words.email} value={email} onChange={setEmail} maxLength={200} inputMode="email" autoCapitalize="none" spellCheck={false} autoComplete="email" help={words.authorHelp} />
              </>
            ) : <p className="commit-author"><span>{words.as(saved.name, saved.email)}</span> <Button small look="quiet" onClick={() => { setName(saved.name); setEmail(saved.email); setChanging(true); }}>{words.changeAuthor}</Button></p>}
            {git && <Switch label={words.forAssistant} help={words.forAssistantHelp} checked={git.forAssistant} blocked={saved ? null : words.needsName} onChange={(forAssistant) => attempt(() => updatePreferences({ git: { ...git, forAssistant } }))} />}
          </>
        )}
        <div role="alert">{problem && <Notice tone="error">{problem}</Notice>}</div>
        <div className="dialog-actions">
          <Button onClick={onClose}>{strings.cancel}</Button>
          {files.length > 0 && <Button type="submit" look="primary" needsServer blocked={busy ? words.busy : missing}>{busy ? words.busy : action}</Button>}
        </div>
      </form>
      {workflows && <WorkflowQuestion files={workflows} onClose={() => setWorkflows(null)} onConfirm={() => { setWorkflows(null); void commit(workflows); }} />}
    </Dialog>
  );
}

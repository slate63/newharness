import type { Params, Result, Workspace } from "@newharness/protocol";
import { useEffect, useId, useState } from "react";
import { call, explain } from "../state/calls.ts";
import { preferences, updatePreferences } from "../state/preferences.ts";
import { useStore } from "../state/store.ts";
import { showToast } from "../state/toasts.ts";
import { strings } from "../strings.ts";
import { useAttemptHere } from "../ui/attempt-here.tsx";
import { Button } from "../ui/button.tsx";
import { Dialog } from "../ui/dialog.tsx";
import { DiffView } from "../ui/diff-view.tsx";
import { TextField } from "../ui/field.tsx";
import { ActionButton, Loading, Notice } from "../ui/parts.tsx";
import "../styles/copies.css";

const words = strings.copies;
type Found = Result<"workspaces.compare">;
type Choices = Params<"workspaces.bringBack">["choices"];
/** So many names are written into one sentence. */
const mostNamed = 10;
const named = (paths: readonly string[]): string => (paths.length > mostNamed ? `${paths.slice(0, mostNamed).join(", ")}, …` : paths.join(", "));

/** What changed in a copy, and the ways to bring it back. `name` is that of the workspace it was made of. */
export function CompareDialog({ copy, name, onClose }: { copy: Workspace; name: string; onClose: () => void }) {
  const { id, git } = copy;
  const [round, setRound] = useState(0);
  const [found, setFound] = useState<Found | null>(null);
  const [failed, setFailed] = useState("");
  const [choices, setChoices] = useState<Choices>({});
  const [problem, attemptHere] = useAttemptHere();
  const saved = useStore(preferences, ({ settings }) => settings?.git ?? null);
  const [author, setAuthor] = useState<{ name: string; email: string } | null>(null);
  useEffect(() => {
    let wanted = true;
    call("workspaces.compare", { id }).then((next) => { if (wanted) { setFound(next); setFailed(""); } }, (error: unknown) => { if (wanted) setFailed(explain(error)); });
    return () => { wanted = false; };
  }, [id, round]);
  const lookAgain = (): void => { setFound(null); setFailed(""); setChoices({}); setRound((before) => before + 1); };
  const bringBack = (way: "files" | "branch") => (): Promise<unknown> => attemptHere(async () => {
    if (!found) return;
    if (way === "branch" && !(saved?.name.trim() && saved.email.trim())) {
      if (!author?.name.trim() || !author.email.trim()) { setAuthor((before) => before ?? { name: saved?.name ?? "", email: saved?.email ?? "" }); return; }
      await updatePreferences({ git: { forAssistant: saved?.forAssistant ?? false, name: author.name.trim(), email: author.email.trim() } });
    }
    const done = await call("workspaces.bringBack", { id, stamp: found.stamp, way, choices: way === "files" ? choices : {} });
    showToast("info", done.branch ? words.tookBranch(done.branch, name) : words.broughtBack(done.files, name));
    onClose();
  });
  const refresh = (): Promise<unknown> => attemptHere(async () => {
    if (!found) return;
    const { files, conflicts } = await call("workspaces.refresh", { id, stamp: found.stamp });
    showToast("info", conflicts.length ? words.conflicts(named(conflicts)) : words.refreshed(files));
    lookAgain();
  });
  const isEmpty = found !== null && found.files.length === 0;
  const isOpen = found?.files.some(({ path, state }) => state === "conflict" && !Object.hasOwn(choices, path)) ?? false;
  const needsAuthor = author !== null && !(author.name.trim() && author.email.trim());
  const canBranch = git !== null && found !== null && (!isEmpty || found.protected.length > 0);
  return (
    <Dialog wide title={words.compare(name)} onClose={onClose}>
      {failed ? <Notice tone="error">{failed}</Notice> : !found ? <Loading label={words.comparing} /> : (
        <>
          {found.more && <Notice tone="warn">{words.more}</Notice>}
          {isEmpty && <p>{words.none(name)}</p>}
          {!isEmpty && (
            <ul className="compared">
              {found.files.map((file) => <ComparedFile key={file.path} file={file} name={name} choice={Object.hasOwn(choices, file.path) ? choices[file.path] : undefined} onChoose={(choice) => setChoices((before) => ({ ...before, [file.path]: choice }))} />)}
            </ul>
          )}
          <Names title={words.protected} paths={found.protected} />
          <Names title={words.left} paths={found.left} />
          {canBranch && found.protected.length > 0 && <p className="help">{words.branchCarries(named(found.protected))}</p>}
          {author && (
            <fieldset className="copy-author">
              <legend>{words.author}</legend>
              <div className="grid-two">
                <TextField label={words.authorName} value={author.name} onChange={(next) => setAuthor({ ...author, name: next })} maxLength={200} autoComplete="name" autoFocus />
                <TextField label={words.authorEmail} value={author.email} onChange={(next) => setAuthor({ ...author, email: next })} maxLength={200} autoComplete="email" />
              </div>
            </fieldset>
          )}
        </>
      )}
      {problem}
      <div className="dialog-actions dialog-actions-stay compare-actions">
        <Button look="quiet" needsServer onClick={lookAgain}>{words.again}</Button>
        {found && <ActionButton action={refresh}>{words.refresh(name)}</ActionButton>}
        {canBranch && <ActionButton blocked={needsAuthor ? strings.passwords.required : null} action={bringBack("branch")}>{words.asBranch}</ActionButton>}
        {!isEmpty && found && !found.more && <ActionButton look="primary" blocked={isOpen ? words.mustChoose : null} action={bringBack("files")}>{words.bringBack}</ActionButton>}
      </div>
    </Dialog>
  );
}

function ComparedFile({ file: { path, state, both, diff }, name, choice, onChoose }: { file: Found["files"][number]; name: string; choice: Choices[string] | undefined; onChoose: (choice: Choices[string]) => void }) {
  const group = useId();
  const options = { copy: words.choices.copy, original: name, ...(both && { both: words.choices.both }) };
  const line = <><code>{path}</code><span className="compared-state">{words.states[state]}</span></>;
  return (
    <li>
      {diff ? <details className="file"><summary>{line}</summary><DiffView diff={diff} label={path} /></details> : <p className="compared-plain">{line}</p>}
      {state === "conflict" && (
        <div className="compared-choice" role="radiogroup" aria-label={words.choose(path)}>
          {(Object.keys(options) as Choices[string][]).map((each) => <label key={each} className="radio"><input type="radio" name={group} checked={choice === each} onChange={() => onChoose(each)} /><span>{options[each]}</span></label>)}
        </div>
      )}
    </li>
  );
}

function Names({ title, paths }: { title: string; paths: readonly string[] }) {
  return paths.length > 0 && <details className="compared-names"><summary>{title} ({paths.length})</summary><ul className="names">{paths.map((path) => <li key={path}><code>{path}</code></li>)}</ul></details>;
}

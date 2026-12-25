import type { Pull, Result, Workspace } from "@newharness/protocol";
import { useEffect, useState } from "react";
import { attempt, call, explain } from "../state/calls.ts";
import { loadWorkspaces, putWorkspace } from "../state/workspaces.ts";
import { strings } from "../strings.ts";
import { Button } from "../ui/button.tsx";
import { Dialog } from "../ui/dialog.tsx";
import { SelectField, Switch, TextArea, TextField } from "../ui/field.tsx";
import { Loading, Notice } from "../ui/parts.tsx";
import { WorkflowQuestion } from "./workflow-question.tsx";
import "../styles/pulls.css";

const words = strings.pulls.page;
type Found = Result<"workspaces.gitFiles"> & { bases: string[] };

/** A name for a branch, made of a title. */
export const branchFor = (title: string): string => title.normalize("NFKD").toLowerCase().replace(/\p{M}/gu, "").replace(/[^\p{L}\p{N}]+/gu, "-").replace(/^-+|-+$/g, "").slice(0, 60).replace(/-+$/, "");
/** The other way round: what a branch such as `cart-total` is about. */
const titleFor = (branch: string): string => { const said = branch.split("/").at(-1)?.replace(/[-_]+/g, " ").trim() ?? ""; return said.charAt(0).toUpperCase() + said.slice(1); };

/** Pushes the branch the workspace stands on and opens a pull request from it. On the first branch of the repository a new one is made before that. */
export function OpenPullDialog({ workspace, conversationId, onClose, onOpened }: { workspace: Workspace; conversationId?: string; onClose: () => void; onOpened: (pull: Pull) => void }) {
  const { id, git } = workspace;
  const [found, setFound] = useState<Found | null>(null);
  const [title, setTitle] = useState<string | null>(null);
  const [body, setBody] = useState("");
  const [draft, setDraft] = useState(false);
  const [base, setBase] = useState<string | null>(null);
  /** Null follows the title. */
  const [branch, setBranch] = useState<string | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [workflows, setWorkflows] = useState<string[] | null>(null);
  const [begun] = useState(() => git?.branch ?? "");
  const [at, setAt] = useState(begun);
  useEffect(() => {
    let wanted = true;
    Promise.all([call("workspaces.gitFiles", { id }), call("workspaces.branches", { id })]).then(
      ([files, { branches }]) => { if (wanted) setFound({ ...files, bases: branches.map(({ name }) => name) }); },
      (error: unknown) => { if (wanted) setProblem(explain(error)); },
    );
    return () => { wanted = false; };
  }, [id]);
  const first = found?.defaultBranch ?? "main";
  const isFirst = found !== null && at === first;
  const shownTitle = title ?? (found && !isFirst ? titleFor(at) : "");
  const newBranch = (branch ?? branchFor(shownTitle)).trim();
  const target = base ?? first;
  const bases = [...new Set([first, ...(found?.bases ?? [])])].filter((name) => name !== at || isFirst);
  const missing = !shownTitle.trim() ? words.noTitle : isFirst && !newBranch ? words.noBranch : null;

  const open = async (shown?: string[]): Promise<void> => {
    setBusy(true);
    setProblem(null);
    await attempt(async () => {
      let head = at;
      if (isFirst) {
        putWorkspace(await call("workspaces.switchBranch", { id, branch: newBranch, create: true }));
        head = newBranch;
        // A second try goes on from there.
        setAt(newBranch);
        setTitle(shownTitle);
      }
      if (!shown) {
        // Asked right before, so that the question shows what the server will find.
        const files = (await call("workspaces.gitFiles", { id })).workflows;
        if (files.length) { setWorkflows(files); return; }
      }
      const pull = await call("pulls.open", { workspaceId: id, ...(conversationId !== undefined && { conversationId }), base: target, head, title: shownTitle.trim(), body, draft, ...(shown && { workflows: shown }) });
      await attempt(loadWorkspaces);
      onClose();
      onOpened(pull);
    }, setProblem);
    setBusy(false);
  };
  return (
    <>
      <Dialog title={words.open} onClose={onClose} unsaved={title !== null || body !== ""}>
        <form onSubmit={(event) => { event.preventDefault(); if (found && !missing && !busy) void open(); }}>
          {!found && !problem && <Loading label={strings.pulls.commit.looking} />}
          {found && (
            <>
              {found.changed.length > 0 && <Notice>{words.uncommitted(found.changed.length)}</Notice>}
              <TextField label={words.title} value={shownTitle} onChange={setTitle} maxLength={300} autoFocus />
              {isFirst && <TextField label={words.newBranch} help={words.newBranchHelp(first)} value={branch ?? branchFor(shownTitle)} onChange={setBranch} maxLength={200} spellCheck={false} autoCapitalize="none" autoComplete="off" />}
              <SelectField label={words.base} help={isFirst ? undefined : words.baseHelp(at)} value={target} onChange={setBase}>{bases.map((name) => <option key={name} value={name}>{name}</option>)}</SelectField>
              <TextArea label={words.body} rows={6} maxLength={60_000} value={body} onChange={setBody} />
              <Switch label={words.asDraft} help={words.asDraftHelp} checked={draft} onChange={setDraft} />
              <p className="help">{words.openHelp}</p>
            </>
          )}
          <div role="alert">{problem && <Notice tone="error">{problem}</Notice>}</div>
          <div className="dialog-actions">
            <Button onClick={onClose}>{strings.cancel}</Button>
            {found && <Button type="submit" look="primary" needsServer blocked={busy ? words.opening : missing}>{busy ? words.opening : words.open}</Button>}
          </div>
        </form>
      </Dialog>
      {workflows && <WorkflowQuestion files={workflows} onClose={() => setWorkflows(null)} onConfirm={() => { setWorkflows(null); void open(workflows); }} />}
    </>
  );
}

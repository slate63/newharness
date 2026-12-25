import type { Result, Workspace } from "@newharness/protocol";
import { useEffect, useState } from "react";
import { ScreenHead } from "../conversation/conversation-screen.tsx";
import { CommitDialog } from "../pulls/commit-dialog.tsx";
import { PullList } from "../pulls/pull-list.tsx";
import { ReviewsOfWorkspace } from "../reviews/reviews-beside.tsx";
import { WorkflowQuestion } from "../pulls/workflow-question.tsx";
import { Part } from "../settings/part.tsx";
import { useHostBlock } from "../host.ts";
import { useGitProblem } from "../skills/facts.tsx";
import { attempt, call, explain } from "../state/calls.ts";
import { aboutFolder, heldBlock, heldName } from "../state/folders.ts";
import { go, routeAddress } from "../state/route.ts";
import { useStore } from "../state/store.ts";
import { showFoldersHere } from "../state/this-computer.ts";
import { forgetWorkspace } from "../state/workfiles.ts";
import { changeWorkspace, loadWorkspaces, workspaces } from "../state/workspaces.ts";
import { programBlock } from "../state/previews.ts";
import { showTerminals, terminalBlock } from "../state/terminals.ts";
import { strings } from "../strings.ts";
import { Button } from "../ui/button.tsx";
import { ConfirmDialog, Dialog } from "../ui/dialog.tsx";
import { TextField } from "../ui/field.tsx";
import { formatBytes, formatWhen } from "../ui/format.ts";
import { Icon } from "../ui/icons.tsx";
import { ActionButton, Badge, Loading, Notice } from "../ui/parts.tsx";
import { AddWorkspaceDialog, CredentialFields, type Credential } from "./add-workspace.tsx";
import { canCopy, CompareButton, CopyRows, MakeCopy } from "./copies.tsx";
import { CommandsPlace, useChosen } from "./commands-place.tsx";
import { BranchPicker } from "./place.tsx";
import { FileBrowser } from "./file-browser.tsx";
import { HostChoices } from "./host-choices.tsx";
import { WorkspaceServers } from "./workspace-servers.tsx";

const words = strings.workspaces;

export function WorkspacesScreen({ id }: { id: string | null }) {
  const list = useStore(workspaces, (state) => state.list);
  const workspace = list?.find((each) => each.id === id);
  return (
    <>
      <ScreenHead title={workspace?.name ?? words.title}>
        {id !== null && <a className="button button-quiet button-small" href={routeAddress({ screen: "workspaces", id: null })} aria-label={words.back}><Icon name="chevronLeft" size={16} /><span className="only-wide">{words.back}</span></a>}
        {workspace && <a className="button button-primary button-small" href={routeAddress({ screen: "agent", workspaceId: workspace.id })}><Icon name="agent" size={16} /><span className="only-wide">{words.startHere}</span><span className="only-narrow">{strings.agent.newShort}</span></a>}
      </ScreenHead>
      <div className={workspace ? "screen-body project" : "screen-body"}>
        {!list ? <Loading /> : id === null ? <WorkspaceList list={list} /> : workspace ? <WorkspaceDetail key={workspace.id} workspace={workspace} /> : <p>{words.gone}</p>}
      </div>
    </>
  );
}

function WorkspaceList({ list }: { list: Workspace[] }) {
  const [adding, setAdding] = useState(false);
  const gitProblem = useGitProblem();
  const linksHere = useHostBlock("link-folder") === null;
  return (
    <>
      <p>{list.some((each) => each.held) ? strings.folders.heldLead : list.some((each) => each.offered) ? strings.folders.workspacesLead : words.lead}</p>
      {gitProblem && <p className="help">{gitProblem}</p>}
      <p><Button look="primary" icon="plus" needsServer onClick={() => setAdding(true)}>{words.add}</Button>{linksHere && <> <Button icon="folder" onClick={() => void attempt(showFoldersHere)}>{strings.desktop.list}</Button></>}</p>
      {list.length === 0 && <p className="empty">{words.none}</p>}
      <ul className="rows">
        {list.filter(({ copyOf }) => !copyOf || !list.some(({ id }) => id === copyOf)).toSorted((a, b) => b.lastUsedAt.localeCompare(a.lastUsedAt)).map((workspace) => (
          <li key={workspace.id} className="row-card">
            <div className="row-main">
              <h2 className="row-title-link"><a href={routeAddress({ screen: "workspaces", id: workspace.id })}>{heldName(workspace)}</a> {isUntrusted(workspace) && <Badge tone="warn">{words.needsTrust}</Badge>}</h2>
              <p className="facts"><span>{words.kinds[workspace.kind]}</span>{workspace.git && <span>{words.branchState(workspace.git.branch, workspace.git.changed)}</span>}<span>{workspace.held ? strings.folders.heldStates[workspace.held.state] : workspace.offered ? rightsIn(workspace.offered) : formatBytes(workspace.bytes)}</span><span>{formatWhen(workspace.lastUsedAt)}</span></p>
              <Busy workspace={workspace} />
              <CopyRows of={workspace} />
            </div>
          </li>
        ))}
      </ul>
      {adding && <AddWorkspaceDialog onClose={() => setAdding(false)} />}
    </>
  );
}

/** Trust in a folder on a computer is said on that computer, so nobody is asked here. */
export const isUntrusted = (workspace: Workspace): boolean => !workspace.trusted && workspace.kind !== "scratch" && workspace.kind !== "held" && !workspace.offered?.problem;
/** What may be done in a folder of the server's machine. While it cannot be used, `Busy` says why instead. */
const rightsIn = ({ writable, problem }: NonNullable<Workspace["offered"]>): string => (problem ? "" : strings.folders.rights[writable ? "change" : "read"]);

export function Busy({ workspace: { busy, offered, ...workspace } }: { workspace: Workspace }) {
  const problem = workspace.problem || offered?.problem;
  return <>{busy && <p className="live-line" role="status"><span className="spinner" aria-hidden="true" />{busy}</p>}{problem && <p className="problem">{problem}</p>}</>;
}

function WorkspaceDetail({ workspace }: { workspace: Workspace }) {
  const [dialog, setDialog] = useState<"rename" | "delete" | null>(null);
  const place = useChosen(workspace);
  const { id, name, kind, origin, bytes, limitBytes, trusted, git, offered, held } = workspace;
  // While the server is busy with its files it cannot say how git stands. What is being done here stays meanwhile.
  const [lastGit, setLastGit] = useState(git);
  if (git && git !== lastGit) setLastGit(git);
  const shownGit = git ?? (workspace.busy ? lastGit : null);
  const remove = async (): Promise<void> => {
    const gone = await attempt(async () => { await call("workspaces.delete", { id }); return true; });
    setDialog(null);
    if (!gone) return;
    forgetWorkspace(id);
    go({ screen: "workspaces", id: null });
    await attempt(loadWorkspaces);
  };
  return (
    <>
      {isUntrusted(workspace) && <TrustQuestion workspace={workspace} />}
      <Part plain title={words.title}>
        <Busy workspace={workspace} />
        <p className="facts"><span>{words.kinds[kind]}</span>{offered ? <><span className="full-address">{offered.name}</span><span>{rightsIn(offered)}</span></> : held ? <><span dir="auto">{held.deviceName}</span><span>{strings.folders.heldStates[held.state]}</span></> : origin && <span className="full-address">{words.from(origin)}</span>}{trusted && kind !== "scratch" && <span title={words.trustedHelp}>{words.trusted}</span>}</p>
        {held ? <p dir="auto">{heldBlock(held) ?? strings.folders.heldHelp(held.deviceName)}</p> : offered ? !offered.problem && <p>{aboutFolder(offered)}</p> : <div className="space"><meter value={bytes} max={limitBytes} high={limitBytes * 0.85} aria-label={words.sizeLabel} /><span className="help">{words.size(formatBytes(bytes), formatBytes(limitBytes))}</span></div>}
        {!offered && !held && <p className="help">{strings.commands.kept}</p>}
        <div className="row-actions">
          <CompareButton workspace={workspace} />
          <Button small needsServer icon="terminal" blocked={terminalBlock(workspace)} onClick={() => { go({ screen: "terminal", id }); void showTerminals(id); }}>{strings.terminals.title}</Button>
          {/* Where programs run, the button stands beside each of them. */}
          {programBlock(workspace) !== null && <Button small icon="play" blocked={programBlock(workspace)}>{strings.previews.portTitle}</Button>}
          {!held && <Button small needsServer onClick={() => setDialog("rename")}>{words.rename}</Button>}
          <Button small needsServer onClick={() => setDialog("delete")}>{offered || held ? strings.remove : words.delete}</Button>
        </div>
      </Part>
      {!workspace.copyOf && canCopy(workspace) && <Part title={strings.copies.part}><p className="help">{strings.copies.lead(name)}</p><CopyRows of={workspace} /><MakeCopy workspace={workspace} /></Part>}
      {shownGit && <GitPart workspace={{ ...workspace, git: shownGit }} />}
      {kind === "clone" && shownGit && <PullList workspace={workspace} />}
      <Part title={words.files}><FileBrowser workspace={workspace} /></Part>
      {!held && !isUntrusted(workspace) && <WorkspaceServers workspace={workspace} />}
      <CommandsPlace workspace={workspace} />
      {!held && <HostChoices workspace={workspace} />}
      {dialog === "rename" && <RenameWorkspace workspace={workspace} onClose={() => setDialog(null)} />}
      {dialog === "delete" && <ConfirmDialog danger title={offered || held ? strings.folders.removeTitle(name) : words.deleteTitle(name)} text={held ? strings.folders.heldRemoveText : offered ? strings.folders.removeText : words.deleteText} action={offered || held ? strings.remove : words.delete} onClose={() => setDialog(null)} onConfirm={() => void remove()}>{place && !place.online && <p>{strings.commands.copyLater(place.name)}</p>}</ConfirmDialog>}
    </>
  );
}

/** Asked for files that came from elsewhere, before anything in them can speak to the model, and again when they are others. What is agreed to is what is shown here. */
export function TrustQuestion({ workspace }: { workspace: Workspace }) {
  const { id, instructionFiles, busy, offered } = workspace;
  const [found, setFound] = useState<Result<"workspaces.instructions"> | null>(null);
  const [problem, setProblem] = useState("");
  const [round, setRound] = useState(0);
  useEffect(() => {
    // Half of the files say nothing yet.
    if (busy) return;
    let wanted = true;
    call("workspaces.instructions", { id }).then((next) => { if (wanted) { setFound(next); setProblem(""); } }, (error: unknown) => { if (wanted) { setFound(null); setProblem(explain(error)); } });
    return () => {
      wanted = false;
    };
  }, [id, busy, workspace, round]);
  const files = found?.files ?? [];
  const others = instructionFiles.filter((name) => !files.some(({ path }) => path === name));
  const trust = async (): Promise<void> => {
    // They can have changed while somebody read them, so they are shown anew.
    if (found && !(await changeWorkspace(call("workspaces.update", { id, trusted: true, instructionsHash: found.hash })))) setRound((before) => before + 1);
  };
  return (
    <section className="card trust" aria-label={words.trustTitle}>
      <p className="card-title">{words.trustTitle}</p>
      {found?.changed && <Notice tone="warn">{words.trustChanged[offered ? "folder" : "branch"]}</Notice>}
      <p>{words.trustText}</p>
      {problem && <Notice tone="error">{problem}</Notice>}
      {files.length + others.length > 0 ? (
        <div>
          <p className="card-label">{words.trustFiles}</p>
          {files.map(({ path, text }) => <details key={path} className="file" open={found?.changed}><summary><code>{path}</code></summary><pre className="subject" tabIndex={0}><code>{text}</code></pre></details>)}
          {others.length > 0 && <ul className="names">{others.map((file) => <li key={file}><code>{file}</code></li>)}</ul>}
        </div>
      ) : found && <p className="help">{words.noInstructionFiles}</p>}
      <div className="card-actions"><ActionButton blocked={busy ? words.gitBusy : found ? null : problem || words.trustReading} action={trust}>{words.trust}</ActionButton></div>
    </section>
  );
}

function GitPart({ workspace }: { workspace: Workspace }) {
  const [credential, setCredential] = useState<Credential | null>(null);
  const { id, git, busy, kind } = workspace;
  if (!git) return null;
  const [committing, setCommitting] = useState(false);
  /** Files that the host runs and that a push would bring there, while the person is asked about them. */
  const [workflows, setWorkflows] = useState<string[] | null>(null);
  const given = credential?.username && credential.password ? { credential } : {};
  const run = (action: "fetch" | "fetch-all" | "pull" | "push", shown?: string[]) => async (): Promise<void> => {
    if (action === "push" && !shown) {
      // Asked right before, so that the question shows what the server will find.
      const found = await attempt(() => call("workspaces.gitFiles", { id }));
      if (!found) return;
      if (found.workflows.length) { setWorkflows(found.workflows); return; }
    }
    if (await changeWorkspace(call("workspaces.git", { id, action, ...given, ...(shown && { workflows: shown }) }))) setCredential(null);
  };
  return (
    <Part title={words.git}>
      <p className="facts"><span>{words.branchState(git.branch, git.changed)}</span><span>{words.aheadBehind(git.ahead, git.behind)}</span></p>
      <div className="place"><BranchPicker workspace={workspace} /></div>
      {workspace.held ? <p className="help">{strings.folders.onlyThere(workspace.held.deviceName)}</p> : workspace.offered && <p className="help">{strings.folders.gitThere}</p>}
      {!workspace.offered && !workspace.held && git.changed > 0 && <div className="row-actions"><Button small needsServer blocked={busy ? words.gitBusy : null} onClick={() => setCommitting(true)}>{strings.pulls.commit.action}</Button></div>}
      {git.branch && <ReviewsOfWorkspace workspace={workspace} />}
      {committing && <CommitDialog workspaceId={id} onClose={() => setCommitting(false)} />}
      {workflows && <WorkflowQuestion files={workflows} onClose={() => setWorkflows(null)} onConfirm={() => { setWorkflows(null); void run("push", workflows)(); }} />}
      {kind === "clone" && (
        <>
          <div className="row-actions">
            {(["fetch", "pull", "push"] as const).map((action) => <ActionButton key={action} small blocked={busy ? words.gitBusy : null} action={run(action)}>{words[action]}</ActionButton>)}
            <Button small look="quiet" aria-expanded={credential !== null} onClick={() => setCredential(credential ? null : { username: "", password: "" })}>{words.newCredential}</Button>
          </div>
          {git.partial && <div className="row-actions"><p className="help">{words.partial}</p><ActionButton small look="quiet" blocked={busy ? words.gitBusy : null} action={run("fetch-all")}>{words.fetchAll}</ActionButton></div>}
          {workspace.notes?.map((note) => <p key={note} className="help">{note}</p>)}
          {credential && <div className="credential"><CredentialFields value={credential} onChange={setCredential} /></div>}
        </>
      )}
    </Part>
  );
}

function RenameWorkspace({ workspace, onClose }: { workspace: Workspace; onClose: () => void }) {
  const [name, setName] = useState(workspace.name);
  const save = async (): Promise<void> => {
    if (await changeWorkspace(call("workspaces.update", { id: workspace.id, name: name.trim() }))) onClose();
  };
  return (
    <Dialog title={words.renameTitle} onClose={onClose}>
      <form onSubmit={(event) => { event.preventDefault(); if (name.trim()) void save(); }}>
        <TextField label={words.name} value={name} onChange={setName} maxLength={120} autoFocus onFocus={(event) => event.target.select()} />
        <div className="dialog-actions">
          <Button onClick={onClose}>{strings.cancel}</Button>
          <Button type="submit" look="primary" needsServer blocked={name.trim() ? null : strings.passwords.required}>{strings.save}</Button>
        </div>
      </form>
    </Dialog>
  );
}

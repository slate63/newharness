import type { Workspace } from "@newharness/protocol";
import { useState } from "react";
import { ScreenHead } from "../conversation/conversation-screen.tsx";
import { Part } from "../settings/part.tsx";
import { useSandboxProblem } from "../skills/facts.tsx";
import { attempt, call } from "../state/calls.ts";
import { aboutFolder } from "../state/folders.ts";
import { go, routeAddress } from "../state/route.ts";
import { useStore } from "../state/store.ts";
import { changeWorkspace, loadWorkspaces, workspaces } from "../state/workspaces.ts";
import { strings } from "../strings.ts";
import { Button } from "../ui/button.tsx";
import { ConfirmDialog, Dialog } from "../ui/dialog.tsx";
import { TextField } from "../ui/field.tsx";
import { formatBytes, formatWhen } from "../ui/format.ts";
import { Icon } from "../ui/icons.tsx";
import { ActionButton, Badge, Loading } from "../ui/parts.tsx";
import { AddWorkspaceDialog, CredentialFields, type Credential } from "./add-workspace.tsx";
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
  const noSandbox = useSandboxProblem();
  return (
    <>
      <p>{list.some((each) => each.offered) ? strings.folders.workspacesLead : words.lead}</p>
      {noSandbox && <p className="help">{noSandbox}</p>}
      <p><Button look="primary" icon="plus" needsServer onClick={() => setAdding(true)}>{words.add}</Button></p>
      {list.length === 0 && <p className="empty">{words.none}</p>}
      <ul className="rows">
        {list.toSorted((a, b) => b.lastUsedAt.localeCompare(a.lastUsedAt)).map((workspace) => (
          <li key={workspace.id} className="row-card">
            <div className="row-main">
              <h2 className="row-title-link"><a href={routeAddress({ screen: "workspaces", id: workspace.id })}>{workspace.name}</a> {isUntrusted(workspace) && <Badge tone="warn">{words.needsTrust}</Badge>}</h2>
              <p className="facts"><span>{words.kinds[workspace.kind]}</span>{workspace.git && <span>{words.branchState(workspace.git.branch, workspace.git.changed)}</span>}<span>{workspace.offered ? rightsIn(workspace.offered) : formatBytes(workspace.bytes)}</span><span>{formatWhen(workspace.lastUsedAt)}</span></p>
              <Busy workspace={workspace} />
            </div>
          </li>
        ))}
      </ul>
      {adding && <AddWorkspaceDialog onClose={() => setAdding(false)} />}
    </>
  );
}

/** What may be done in a folder of the server's machine. While it cannot be used, `Busy` says why instead. */
const rightsIn = ({ writable, problem }: NonNullable<Workspace["offered"]>): string => (problem ? "" : strings.folders.rights[writable ? "change" : "read"]);
export const isUntrusted = (workspace: Workspace): boolean => !workspace.trusted && workspace.kind !== "scratch" && !workspace.offered?.problem;

export function Busy({ workspace: { busy, offered, ...workspace } }: { workspace: Workspace }) {
  const problem = workspace.problem || offered?.problem;
  return <>{busy && <p className="live-line" role="status"><span className="spinner" aria-hidden="true" />{busy}</p>}{problem && <p className="problem">{problem}</p>}</>;
}

function WorkspaceDetail({ workspace }: { workspace: Workspace }) {
  const [dialog, setDialog] = useState<"rename" | "delete" | null>(null);
  const { id, name, kind, origin, bytes, limitBytes, trusted, git, version, offered } = workspace;
  // While the server is busy with its files it cannot say how git stands. What is being done here stays meanwhile.
  const [lastGit, setLastGit] = useState(git);
  if (git && git !== lastGit) setLastGit(git);
  const shownGit = git ?? (workspace.busy ? lastGit : null);
  const remove = async (): Promise<void> => {
    const gone = await attempt(async () => { await call("workspaces.delete", { id }); return true; });
    setDialog(null);
    if (!gone) return;
    go({ screen: "workspaces", id: null });
    await attempt(loadWorkspaces);
  };
  return (
    <>
      {isUntrusted(workspace) && <TrustQuestion workspace={workspace} />}
      <Part plain title={words.title}>
        <Busy workspace={workspace} />
        <p className="facts"><span>{words.kinds[kind]}</span>{offered ? <><span className="full-address">{offered.name}</span><span>{rightsIn(offered)}</span></> : origin && <span className="full-address">{words.from(origin)}</span>}{trusted && kind !== "scratch" && <span title={words.trustedHelp}>{words.trusted}</span>}</p>
        {offered ? !offered.problem && <p>{aboutFolder(offered)}</p> : <div className="space"><meter value={bytes} max={limitBytes} high={limitBytes * 0.85} aria-label={words.sizeLabel} /><span className="help">{words.size(formatBytes(bytes), formatBytes(limitBytes))}</span></div>}
        <div className="row-actions">
          <Button small needsServer onClick={() => setDialog("rename")}>{words.rename}</Button>
          <Button small needsServer onClick={() => setDialog("delete")}>{offered ? strings.remove : words.delete}</Button>
        </div>
      </Part>
      {shownGit && <GitPart workspace={{ ...workspace, git: shownGit }} />}
      <Part title={words.files}><FileBrowser id={id} version={version} singly={offered !== undefined} /></Part>
      {!isUntrusted(workspace) && <WorkspaceServers workspace={workspace} />}
      <HostChoices workspace={workspace} />
      {dialog === "rename" && <RenameWorkspace workspace={workspace} onClose={() => setDialog(null)} />}
      {dialog === "delete" && <ConfirmDialog danger title={offered ? strings.folders.removeTitle(name) : words.deleteTitle(name)} text={offered ? strings.folders.removeText : words.deleteText} action={offered ? strings.remove : words.delete} onClose={() => setDialog(null)} onConfirm={() => void remove()} />}
    </>
  );
}

/** Asked once for files that came from elsewhere, before anything in them can speak to the model. */
export function TrustQuestion({ workspace: { id, instructionFiles } }: { workspace: Workspace }) {
  return (
    <section className="card trust" aria-label={words.trustTitle}>
      <p className="card-title">{words.trustTitle}</p>
      <p>{words.trustText}</p>
      {instructionFiles.length > 0 ? <div><p className="card-label">{words.trustFiles}</p><ul className="names">{instructionFiles.map((file) => <li key={file}><code>{file}</code></li>)}</ul></div> : <p className="help">{words.noInstructionFiles}</p>}
      <div className="card-actions"><ActionButton action={() => changeWorkspace(call("workspaces.update", { id, trusted: true }))}>{words.trust}</ActionButton></div>
    </section>
  );
}

function GitPart({ workspace }: { workspace: Workspace }) {
  const [credential, setCredential] = useState<Credential | null>(null);
  const { id, git, busy, kind } = workspace;
  if (!git) return null;
  const given = credential?.username && credential.password ? { credential } : {};
  const run = (action: "fetch" | "pull" | "push") => async (): Promise<void> => {
    if (await changeWorkspace(call("workspaces.git", { id, action, ...given }))) setCredential(null);
  };
  return (
    <Part title={words.git}>
      <p className="facts"><span>{words.branchState(git.branch, git.changed)}</span><span>{words.aheadBehind(git.ahead, git.behind)}</span></p>
      <div className="place"><BranchPicker workspace={workspace} /></div>
      {workspace.offered && <p className="help">{strings.folders.gitThere}</p>}
      {kind === "clone" && (
        <>
          <div className="row-actions">
            {(["fetch", "pull", "push"] as const).map((action) => <ActionButton key={action} small blocked={busy ? words.gitBusy : null} action={run(action)}>{words[action]}</ActionButton>)}
            <Button small look="quiet" aria-expanded={credential !== null} onClick={() => setCredential(credential ? null : { username: "", password: "" })}>{words.newCredential}</Button>
          </div>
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

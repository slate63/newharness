import type { Branches, Workspace } from "@newharness/protocol";
import { useEffect, useState } from "react";
import { useHostBlock } from "../host.ts";
import { ProjectNameDialog } from "../projects/dialogs.tsx";
import { useGitProblem } from "../skills/facts.tsx";
import { attempt, call } from "../state/calls.ts";
import { heldBlock, heldName, loadFolders, myFolders } from "../state/folders.ts";
import { projects, useProject } from "../state/projects.ts";
import { useStore } from "../state/store.ts";
import { chooseFolderHere } from "../state/this-computer.ts";
import { changeWorkspace, useWorkspace, workspaces } from "../state/workspaces.ts";
import { strings } from "../strings.ts";
import type { ButtonProps } from "../ui/button.tsx";
import { TextField } from "../ui/field.tsx";
import { Icon, type IconName } from "../ui/icons.tsx";
import { Loading } from "../ui/parts.tsx";
import { MenuItem, Popover } from "../ui/popover.tsx";
import { useStillHere } from "../ui/still-here.ts";
import { AddWorkspaceDialog } from "./add-workspace.tsx";
import { newWorkspace } from "./workspace-select.tsx";

const words = strings.place;

/** One of the choices of where a session belongs and works: what it is now, and a menu to change it. */
const chip = (icon: IconName, what: string, value: string, blocked?: string | null): ButtonProps => ({
  look: "quiet", small: true, className: "picker", blocked, "aria-label": `${what}: ${value}`, hint: what,
  children: <><Icon name={icon} size={16} /><span className="picker-text">{value}</span></>,
});

export function ProjectPicker({ value, onChange }: { value: string | null; onChange: (id: string | null) => void }) {
  const list = useStore(projects, (state) => state.list) ?? [];
  const [adding, setAdding] = useState(false);
  const name = useProject(value)?.name ?? strings.projects.noProject;
  return (
    <>
      <Popover menu label={words.project} button={chip("folder", words.project, name)}>
        {(close) => {
          const choose = (id: string | null) => (): void => { close(); onChange(id); };
          return (
            <>
              <MenuItem checked={value === null} onSelect={choose(null)}>{strings.projects.noProject}</MenuItem>
              {list.map((project) => <MenuItem key={project.id} checked={project.id === value} onSelect={choose(project.id)}>{project.name}</MenuItem>)}
              <MenuItem icon="plus" onSelect={() => { close(); setAdding(true); }}>{strings.projects.new}</MenuItem>
            </>
          );
        }}
      </Popover>
      {adding && <ProjectNameDialog onClose={() => setAdding(false)} onMade={(project) => onChange(project.id)} />}
    </>
  );
}

/**
 * Where the work happens. A folder on this computer needs the desktop app; what shows the interface says whether it has it.
 * With `onChange` a folder of the server's machine can be chosen by its name; null is the server's own place. With `onHeld` a folder that lies on a
 * computer of the person can be chosen by its workspace, also in a browser elsewhere; `held` is the one chosen.
 */
export function LocationPicker({ value = null, held, onChange, onHeld }: { value?: string | null; held?: Workspace | undefined; onChange?: (folder: string | null) => void; onHeld?: (workspaceId: string) => void }) {
  const noComputer = useHostBlock("link-folder") ?? (onHeld ? null : strings.desktop.onlyAgent);
  const isHere = useStillHere();
  /** The app asks which folder and how, in windows of its own. */
  const chooseHere = async (): Promise<void> => {
    const id = await attempt(chooseFolderHere);
    if (id && isHere()) onHeld?.(id);
  };
  const choose = (close: () => void, folder: string | null) => (): void => { close(); onChange?.(folder); };
  return (
    <Popover menu label={words.location} button={chip("server", words.location, held ? heldName(held) : value === null ? words.server : strings.folders.onServer(value))}>
      {(close) => (
        <>
          <MenuItem checked={value === null && !held} onSelect={choose(close, null)}>{words.server}<small>{words.serverHelp}</small></MenuItem>
          {onChange && <FolderItems value={value} choose={(folder) => choose(close, folder)} />}
          {onHeld && <HeldItems value={held?.id} choose={(id) => () => { close(); onHeld(id); }} />}
          <MenuItem checked={false} blocked={noComputer} onSelect={() => { close(); void chooseHere(); }}>{words.computer}<small>{noComputer ?? strings.desktop.choose}</small></MenuItem>
        </>
      )}
    </Popover>
  );
}

function FolderItems({ value, choose }: { value: string | null; choose: (folder: string) => () => void }) {
  const list = useStore(myFolders);
  // A disk that comes or goes tells nobody, so it is asked for each time the menu opens.
  useEffect(() => void attempt(loadFolders, () => undefined), []);
  return list.map(({ name, writable, problem }) => (
    <MenuItem key={name} checked={name === value} blocked={problem} onSelect={choose(name)}>{strings.folders.onServer(name)}<small>{problem || (writable ? strings.folders.whereTheyAre : strings.folders.readOnly)}</small></MenuItem>
  ));
}

/** The folders on computers of this person, with how each stands. A name comes from a person and is only ever text. */
function HeldItems({ value, choose }: { value: string | undefined; choose: (workspaceId: string) => () => void }) {
  const list = useStore(workspaces, (state) => state.list) ?? [];
  return list.map((each) => each.held && (
    <MenuItem key={each.id} checked={each.id === value} blocked={heldBlock(each.held)} onSelect={choose(each.id)}><span dir="auto">{heldName(each)}</span><small>{heldBlock(each.held) ?? strings.folders.heldStates[each.held.state]}</small></MenuItem>
  ));
}

/** The workspaces that the server keeps itself. A folder of its machine or of a computer is a location. */
export function WorkspacePicker({ value, onChange }: { value: string; onChange: (id: string) => void }) {
  const list = useStore(workspaces, (state) => state.list) ?? [];
  const [adding, setAdding] = useState(false);
  const name = useWorkspace(value)?.name ?? strings.workspaces.newOne;
  return (
    <>
      <Popover menu label={strings.workspaces.one} button={chip("box", strings.workspaces.one, name)}>
        {(close) => {
          const choose = (id: string) => (): void => { close(); onChange(id); };
          return (
            <>
              <MenuItem checked={value === newWorkspace} onSelect={choose(newWorkspace)}>{strings.workspaces.newOne}<small>{strings.workspaces.newHelp}</small></MenuItem>
              {list.filter((each) => !each.offered && !each.held).map((each) => <MenuItem key={each.id} checked={each.id === value} onSelect={choose(each.id)}>{each.name}{each.git && <small>{each.git.branch}</small>}</MenuItem>)}
              <MenuItem icon="plus" onSelect={() => { close(); setAdding(true); }}>{words.addWorkspace}</MenuItem>
            </>
          );
        }}
      </Popover>
      {adding && <AddWorkspaceDialog onClose={() => setAdding(false)} onMade={(workspace) => onChange(workspace.id)} />}
    </>
  );
}

/** The git branch of a workspace, which everything that works in it shares. */
export function BranchPicker({ workspace }: { workspace: Workspace }) {
  const gitProblem = useGitProblem();
  const reason = workspace.held ? strings.folders.onlyThere(workspace.held.deviceName) : workspace.busy || (workspace.git ? (workspace.offered ? strings.folders.gitThere : null) : (workspace.problem || (gitProblem ?? words.noGit)));
  return (
    <Popover label={words.branch} button={chip("branch", words.branch, workspace.git?.branch ?? words.noBranch, reason)}>
      {(close) => <BranchList workspace={workspace} onDone={close} />}
    </Popover>
  );
}

function BranchList({ workspace: { id, git }, onDone }: { workspace: Workspace; onDone: () => void }) {
  const [found, setFound] = useState<Branches | null>(null);
  const [text, setText] = useState("");
  const [switching, setSwitching] = useState(false);
  const isHere = useStillHere();
  useEffect(() => {
    let left = false;
    void attempt(() => call("workspaces.branches", { id })).then((answer) => { if (!left) { if (answer) setFound(answer); else onDone(); } });
    return () => { left = true; };
    // Asked once each time it is opened.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [id]);
  if (!found) return <Loading />;
  const name = text.trim();
  // It may have moved since it was asked.
  const current = git?.branch ?? found.current;
  const listed = found.branches.some((each) => each.name === name);
  const shown = found.branches.filter((each) => each.name.toLowerCase().includes(name.toLowerCase()));
  const move = async (branch: string, create: boolean): Promise<void> => {
    if (switching) return;
    if (branch === current && !create) return onDone();
    setSwitching(true);
    const done = await changeWorkspace(call("workspaces.switchBranch", { id, branch, ...(create && { create }) }));
    if (!isHere()) return;
    setSwitching(false);
    if (done) onDone();
  };
  return (
    <div className="branches" aria-busy={switching}>
      <TextField label={words.findBranch} value={text} onChange={setText} spellCheck={false} autoCapitalize="none" autoComplete="off" maxLength={200} />
      <ul className="branch-list">
        {shown.map((branch) => (
          <li key={branch.name}>
            <button type="button" className="menu-item" aria-current={branch.name === current ? "true" : undefined} aria-disabled={switching || undefined} onClick={() => void move(branch.name, false)}>
              <span className="menu-check">{branch.name === current && <Icon name="check" size={16} />}</span>
              <span className="menu-text">{branch.name}{!branch.local && <small>{words.onHost}</small>}</span>
            </button>
          </li>
        ))}
        {name && !listed && found.more && (
          <li><button type="button" className="menu-item" aria-disabled={switching || undefined} onClick={() => void move(name, false)}><Icon name="branch" size={16} /><span className="menu-text">{words.switchTo(name)}<small>{words.moreBranches}</small></span></button></li>
        )}
        {name && !listed && (
          <li><button type="button" className="menu-item" aria-disabled={switching || undefined} onClick={() => void move(name, true)}><Icon name="plus" size={16} /><span className="menu-text">{words.newBranch(name)}<small>{words.newBranchHelp(current)}</small></span></button></li>
        )}
      </ul>
      <p className="help" role="status">{switching ? words.switching : words.branchHelp}</p>
    </div>
  );
}

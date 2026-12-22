import type { Branches, Workspace } from "@newharness/protocol";
import { useEffect, useState } from "react";
import { useHostBlock } from "../host.ts";
import { ProjectNameDialog } from "../projects/dialogs.tsx";
import { useSandboxProblem } from "../skills/facts.tsx";
import { attempt, call } from "../state/calls.ts";
import { projects, useProject } from "../state/projects.ts";
import { useStore } from "../state/store.ts";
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

/** Where the work happens. A folder on this computer needs the desktop app; what shows the interface says whether it has it. */
export function LocationPicker() {
  const noComputer = useHostBlock("link-folder");
  return (
    <Popover menu label={words.location} button={chip("server", words.location, words.server)}>
      {(close) => (
        <>
          <MenuItem checked onSelect={close}>{words.server}<small>{words.serverHelp}</small></MenuItem>
          <MenuItem checked={false} blocked={noComputer ?? strings.host.notYet} onSelect={close}>{words.computer}<small>{noComputer ?? strings.host.notYet}</small></MenuItem>
        </>
      )}
    </Popover>
  );
}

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
              {list.map((each) => <MenuItem key={each.id} checked={each.id === value} onSelect={choose(each.id)}>{each.name}{each.git && <small>{each.git.branch}</small>}</MenuItem>)}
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
  const noSandbox = useSandboxProblem();
  const reason = workspace.busy || (workspace.git ? null : (workspace.problem || (noSandbox ?? words.noGit)));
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

import type { Workspace } from "@newharness/protocol";
import { useId, useState } from "react";
import { attempt, call } from "../state/calls.ts";
import { conversations } from "../state/conversations.ts";
import { jobs } from "../state/jobs.ts";
import { routeAddress } from "../state/route.ts";
import { useStore } from "../state/store.ts";
import { putWorkspace, useWorkspace, workspaces } from "../state/workspaces.ts";
import { strings } from "../strings.ts";
import { Button } from "../ui/button.tsx";
import { Switch } from "../ui/field.tsx";
import { formatDay } from "../ui/format.ts";
import { ActionButton } from "../ui/parts.tsx";
import { CompareDialog } from "./compare-dialog.tsx";
import "../styles/copies.css";

const words = strings.copies;
/** The server deletes a copy with nothing to bring back so long after its last use. */
const unusedMs = 7 * 86_400_000;

/** Whether work can have a copy of this workspace. The server refuses one of a folder of its machine. */
export const canCopy = (workspace: Workspace | null | undefined): workspace is Workspace => workspace !== null && workspace !== undefined && !workspace.offered && !workspace.held;
/** Whether something works in the files of this workspace now. */
const useIsAtWork = (id: string): boolean => {
  const inChat = useStore(conversations, ({ byId }) => Object.values(byId).some(({ workspaceId, activity }) => workspaceId === id && activity !== "idle"));
  return useStore(jobs, ({ list }) => list?.some(({ workspaceId, state }) => workspaceId === id && state === "running") ?? false) || inChat;
};

/** The box for work in a copy. Nothing is shown where there can be none. */
export function OwnCopy({ workspaceId, checked, onChange }: { workspaceId: string; checked: boolean; onChange: (checked: boolean) => void }) {
  const workspace = useWorkspace(workspaceId);
  const isAtWork = useIsAtWork(workspaceId);
  return canCopy(workspace) && <Switch label={words.own} help={isAtWork ? words.othersWork : words.ownHelp} needsServer={false} checked={checked} onChange={onChange} />;
}

/** Compares a copy with the workspace it was made of. Nothing for a workspace that is no copy. */
export function CompareButton({ workspace, look }: { workspace: Workspace; look?: "quiet" }) {
  const [open, setOpen] = useState(false);
  const original = useWorkspace(workspace.copyOf);
  return original && (
    <>
      <Button small look={look} needsServer onClick={() => setOpen(true)}>{words.compare(original.name)}</Button>
      {open && <CompareDialog copy={workspace} name={original.name} onClose={() => setOpen(false)} />}
    </>
  );
}

function CopyRow({ workspace }: { workspace: Workspace }) {
  const { id, copy, lastUsedAt } = workspace;
  const title = useStore(conversations, ({ byId }) => (copy?.conversationId ? byId[copy.conversationId]?.title : undefined));
  const jobTitle = useStore(jobs, ({ list }) => (copy?.conversationId ? list?.find(({ conversationId }) => conversationId === copy.conversationId)?.title : undefined));
  const name = title || jobTitle;
  const isAtWork = useIsAtWork(id);
  const changed = copy?.changed ?? null;
  const state = changed === null ? words.counting : changed > 0 ? words.changed(changed) : words.clean;
  return (
    <li className="row-card copy-row">
      <div className="row-main">
        <a href={routeAddress({ screen: "workspaces", id })}>{name ? words.copyFor(name) : words.copy}</a>
        <p className="facts">
          <span>{state}</span>
          {copy?.branch && <span>{words.onBranch(copy.branch)}</span>}
          {changed === 0 && !isAtWork && <span>{words.goes(formatDay(new Date(Date.parse(lastUsedAt) + unusedMs).toISOString()))}</span>}
        </p>
      </div>
      <CompareButton workspace={workspace} />
    </li>
  );
}

/** The copies that were made of a workspace. */
export function CopyRows({ of }: { of: Workspace }) {
  const list = useStore(workspaces, (state) => state.list)?.filter(({ copyOf }) => copyOf === of.id) ?? [];
  return list.length > 0 && <ul className="rows copies" aria-label={`${words.part}: ${of.name}`}>{list.toSorted((a, b) => (a.copy?.madeAt ?? "").localeCompare(b.copy?.madeAt ?? "")).map((each) => <CopyRow key={each.id} workspace={each} />)}</ul>;
}
export function MakeCopy({ workspace }: { workspace: Workspace }) {
  return <ActionButton small busyLabel={words.making} blocked={workspace.busy} action={() => attempt(async () => putWorkspace(await call("workspaces.copy", { id: workspace.id })))}>{words.make}</ActionButton>;
}

/** Below the messages of work in a copy, once it has something to bring back. */
export function CopyLine({ workspaceId }: { workspaceId: string }) {
  const workspace = useWorkspace(workspaceId);
  const changed = workspace?.copy?.changed ?? 0;
  return workspace?.copyOf && changed > 0 && <div className="copy-line"><span>{words.changed(changed)}</span><CompareButton workspace={workspace} /></div>;
}

/** The copy that was made for a conversation, while it holds something that its original does not. */
export const useCopyToKeep = (conversationId: string): { id: string; changed: number; name: string } | null => {
  const list = useStore(workspaces, (state) => state.list) ?? [];
  const found = list.find(({ copyOf, copy }) => copyOf && copy?.conversationId === conversationId);
  const original = list.find(({ id }) => id === found?.copyOf);
  return found && original && found.copy?.changed ? { id: found.id, changed: found.copy.changed, name: original.name } : null;
};
/** Asked when that conversation is deleted. Without a yes the copy stays. */
export function DeleteCopyToo({ copy: { changed, name }, checked, onChange }: { copy: { changed: number; name: string }; checked: boolean; onChange: (checked: boolean) => void }) {
  const group = useId();
  return (
    <fieldset className="copy-keep">
      <legend>{words.deleteText(changed, name)}</legend>
      <label className="radio"><input type="radio" name={group} checked={!checked} onChange={() => onChange(false)} /><span>{words.keepCopy}</span></label>
      <label className="radio"><input type="radio" name={group} checked={checked} onChange={() => onChange(true)} /><span>{words.deleteBoth}</span></label>
    </fieldset>
  );
}

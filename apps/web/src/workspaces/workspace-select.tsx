import type { Workspace } from "@newharness/protocol";
import { call } from "../state/calls.ts";
import { aboutFolder, heldBlock, heldName } from "../state/folders.ts";
import { useStore } from "../state/store.ts";
import { putWorkspace, workspaces } from "../state/workspaces.ts";
import { strings } from "../strings.ts";
import { SelectField } from "../ui/field.tsx";

const words = strings.workspaces;
/** Stands for a workspace that is made when the work starts. */
export const newWorkspace = "";

export function WorkspaceSelect({ value, onChange }: { value: string; onChange: (id: string) => void }) {
  const list = useStore(workspaces, (state) => state.list) ?? [];
  const { offered: folder, held } = list.find((each) => each.id === value) ?? {};
  return (
    <SelectField label={words.one} help={value === newWorkspace ? words.newHelp : held ? (heldBlock(held) ?? strings.folders.heldHelp(held.deviceName)) : folder && (folder.problem || aboutFolder(folder))} value={value} onChange={onChange}>
      <option value={newWorkspace}>{words.newOne}</option>
      {list.map((each) => <option key={each.id} value={each.id}>{heldName(each)}{each.git && ` (${each.git.branch})`}</option>)}
    </SelectField>
  );
}

/** What work starts in unless something else is chosen. Never a folder of the server's machine or of a computer: people's own files are changed only where somebody said so. */
export const usualWorkspace = (list: readonly Workspace[]): string => list.find((each) => !each.offered && !each.held && !each.copyOf)?.id ?? newWorkspace;

/** The chosen workspace, made first when a new one was asked for. */
export async function resolveWorkspace(id: string): Promise<string> {
  if (id !== newWorkspace) return id;
  const made = await call("workspaces.create", { kind: "scratch", name: words.newName(new Date().toLocaleDateString(navigator.language, { day: "numeric", month: "short" })) });
  putWorkspace(made);
  return made.id;
}

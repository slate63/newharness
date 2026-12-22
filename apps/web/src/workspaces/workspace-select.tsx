import { call } from "../state/calls.ts";
import { useStore } from "../state/store.ts";
import { putWorkspace, workspaces } from "../state/workspaces.ts";
import { strings } from "../strings.ts";
import { SelectField } from "../ui/field.tsx";

const words = strings.workspaces;
/** Stands for a workspace that is made when the work starts. */
export const newWorkspace = "";

export function WorkspaceSelect({ value, onChange }: { value: string; onChange: (id: string) => void }) {
  const list = useStore(workspaces, (state) => state.list) ?? [];
  return (
    <SelectField label={words.one} help={value === newWorkspace ? words.newHelp : undefined} value={value} onChange={onChange}>
      <option value={newWorkspace}>{words.newOne}</option>
      {list.map((each) => <option key={each.id} value={each.id}>{each.name}{each.git && ` (${each.git.branch})`}</option>)}
    </SelectField>
  );
}

/** The chosen workspace, made first when a new one was asked for. */
export async function resolveWorkspace(id: string): Promise<string> {
  if (id !== newWorkspace) return id;
  const made = await call("workspaces.create", { kind: "scratch", name: words.newName(new Date().toLocaleDateString(navigator.language, { day: "numeric", month: "short" })) });
  putWorkspace(made);
  return made.id;
}

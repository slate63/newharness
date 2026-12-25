import type { Params, Workspace } from "@newharness/protocol";
import { type ReactNode, useState } from "react";
import { conversations } from "../state/conversations.ts";
import { projects } from "../state/projects.ts";
import { useStore } from "../state/store.ts";
import { workspaces } from "../state/workspaces.ts";
import { strings } from "../strings.ts";
import { SelectField, TextField } from "../ui/field.tsx";
import "../styles/files.css";

const words = strings.files;
export type Place = keyof typeof words.places;
/** Where a copy goes, and what that is called afterwards. */
export type Target = { to: Params<"panel.keep">["to"]; called: string };

/** Why nothing can be put into it now. Only a folder of the server's machine can say so. */
const refusalOf = ({ offered, held }: Workspace): string => (held ? strings.folders.onlyThere(held.deviceName) : !offered ? "" : offered.problem || (offered.writable ? "" : strings.folders.rights.read));

/**
 * The choice of a project or a folder of a workspace, beginning with those of the conversation. `place` is undefined when there is nothing to choose
 * from, and `target` is null then and for the side panel.
 */
export function useKeepPlace(conversationId: string, { withPanel = false } = {}): { place: Place | undefined; target: Target | null; fields: ReactNode } {
  const conversation = useStore(conversations, (state) => state.byId[conversationId]);
  const allProjects = useStore(projects, (state) => state.list) ?? [];
  const allWorkspaces = useStore(workspaces, (state) => state.list) ?? [];
  const open = allWorkspaces.filter((each) => refusalOf(each) === "");
  const offered: Place[] = [...(allProjects.length ? ["project" as const] : []), ...(open.length ? ["workspace" as const] : []), ...(withPanel ? ["panel" as const] : [])];
  const [chosen, setPlace] = useState<Place | null>(null);
  const [projectId, setProject] = useState(conversation?.projectId ?? "");
  const [workspaceId, setWorkspace] = useState(conversation?.workspaceId ?? "");
  const [folder, setFolder] = useState("");
  const place = chosen ?? offered[0];
  const project = allProjects.find((each) => each.id === projectId) ?? allProjects[0];
  const workspace = open.find((each) => each.id === workspaceId) ?? open[0];
  const below = folder.trim();
  const target = place === "project" && project ? { to: { projectId: project.id }, called: project.name }
    : place === "workspace" && workspace ? { to: { workspaceId: workspace.id, folder: below }, called: below ? `${workspace.name}, ${below}` : workspace.name } : null;
  const fields = place && (
    <>
      <div className="made-places" role="radiogroup" aria-label={words.keepWhere}>
        {offered.map((each) => <label key={each} className="radio-card"><input type="radio" name="place" checked={each === place} onChange={() => setPlace(each)} /><span><strong>{words.places[each]}</strong><small>{words.placeHelp[each]}</small></span></label>)}
      </div>
      {place === "project" && project && <SelectField label={words.project} value={project.id} onChange={setProject}>{allProjects.map((each) => <option key={each.id} value={each.id}>{each.name}</option>)}</SelectField>}
      {place === "workspace" && workspace && (
        <>
          <SelectField label={strings.workspaces.one} value={workspace.id} onChange={setWorkspace}>{allWorkspaces.map((each) => { const refusal = refusalOf(each); return <option key={each.id} value={each.id} disabled={refusal !== ""}>{refusal ? `${each.name}: ${refusal}` : each.name}</option>; })}</SelectField>
          <TextField label={words.folder} help={words.folderHelp} value={folder} maxLength={1000} onChange={setFolder} />
        </>
      )}
    </>
  );
  return { place, target, fields };
}

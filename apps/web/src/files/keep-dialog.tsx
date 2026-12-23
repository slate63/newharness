import type { MadeFile, Params } from "@newharness/protocol";
import { useState } from "react";
import { attempt, call } from "../state/calls.ts";
import { conversations } from "../state/conversations.ts";
import { projects } from "../state/projects.ts";
import { useFeature } from "../state/server-info.ts";
import { useStore } from "../state/store.ts";
import { showToast } from "../state/toasts.ts";
import { workspaces } from "../state/workspaces.ts";
import { strings } from "../strings.ts";
import { Button } from "../ui/button.tsx";
import { Dialog } from "../ui/dialog.tsx";
import { SelectField, TextField } from "../ui/field.tsx";
import { ActionButton, Notice } from "../ui/parts.tsx";
import "../styles/files.css";

const words = strings.files;
type Place = keyof typeof words.places;

/** Copies a file to where it outlives the conversation, or as text beside it. */
export function KeepDialog({ file: { id, conversationId, name, mediaType }, onClose }: { file: MadeFile; onClose: () => void }) {
  const conversation = useStore(conversations, (state) => state.byId[conversationId]);
  const allProjects = useStore(projects, (state) => state.list) ?? [];
  const allWorkspaces = useStore(workspaces, (state) => state.list) ?? [];
  const hasPanel = useFeature("panel");
  // Known by its name only. What turns out to be no text is refused by the server.
  const maybeText = mediaType.startsWith("text/") || mediaType === "application/json";
  const offered: Place[] = [...(allProjects.length ? ["project" as const] : []), ...(allWorkspaces.length ? ["workspace" as const] : []), ...(hasPanel && maybeText ? ["panel" as const] : [])];
  const [chosen, setPlace] = useState<Place | null>(null);
  const [projectId, setProject] = useState(conversation?.projectId ?? "");
  const [workspaceId, setWorkspace] = useState(conversation?.workspaceId ?? "");
  const [folder, setFolder] = useState("");
  const place = chosen ?? offered[0];
  const project = allProjects.find((each) => each.id === projectId) ?? allProjects[0];
  const workspace = allWorkspaces.find((each) => each.id === workspaceId) ?? allWorkspaces[0];

  const target = (): { to: Params<"files.keep">["to"]; called: string } | null => {
    if (place === "project" && project) return { to: { projectId: project.id }, called: project.name };
    if (place === "workspace" && workspace) return { to: { workspaceId: workspace.id, folder: folder.trim() }, called: folder.trim() ? `${workspace.name}, ${folder.trim()}` : workspace.name };
    return place === "panel" ? { to: { panel: true }, called: words.inPanel } : null;
  };
  const keep = (): Promise<unknown> => attempt(async () => {
    const chosenTarget = target();
    if (!chosenTarget) return;
    const kept = await call("files.keep", { conversationId, id, to: chosenTarget.to });
    onClose();
    showToast("info", words.kept(kept.name, chosenTarget.called));
  });
  return (
    <Dialog title={words.keepTitle(name)} onClose={onClose}>
      {!place ? <Notice>{words.nowhere}</Notice> : (
        <>
          <p className="help">{words.keepText}</p>
          <div className="made-places" role="radiogroup" aria-label={words.keepWhere}>
            {offered.map((each) => <label key={each} className="radio-card"><input type="radio" name="place" checked={each === place} onChange={() => setPlace(each)} /><span><strong>{words.places[each]}</strong><small>{words.placeHelp[each]}</small></span></label>)}
          </div>
          {place === "project" && project && <SelectField label={words.project} value={project.id} onChange={setProject}>{allProjects.map((each) => <option key={each.id} value={each.id}>{each.name}</option>)}</SelectField>}
          {place === "workspace" && workspace && (
            <>
              <SelectField label={strings.workspaces.one} value={workspace.id} onChange={setWorkspace}>{allWorkspaces.map((each) => <option key={each.id} value={each.id}>{each.name}</option>)}</SelectField>
              <TextField label={words.folder} help={words.folderHelp} value={folder} maxLength={1000} onChange={setFolder} />
            </>
          )}
        </>
      )}
      <div className="dialog-actions">
        <Button onClick={onClose}>{strings.cancel}</Button>
        {place && <ActionButton look="primary" action={keep}>{words.keep}</ActionButton>}
      </div>
    </Dialog>
  );
}

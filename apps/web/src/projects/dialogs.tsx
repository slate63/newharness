import type { Conversation, Project } from "@newharness/protocol";
import { useState } from "react";
import { itemsOfProject, KeepItems, useItemCount } from "../panel/keep-items.tsx";
import { useStillHere } from "../ui/still-here.ts";
import { attempt, call } from "../state/calls.ts";
import { loadConversations, updateConversation } from "../state/conversations.ts";
import { loadProjects, projects, putProject, updateProject } from "../state/projects.ts";
import { go } from "../state/route.ts";
import { useStore } from "../state/store.ts";
import { strings } from "../strings.ts";
import { Button } from "../ui/button.tsx";
import { Dialog } from "../ui/dialog.tsx";
import { SelectField, TextField } from "../ui/field.tsx";
import { ActionButton } from "../ui/parts.tsx";

const words = strings.projects;

/** Names a new project, or renames the one given. A new one is opened, unless `onMade` takes it. */
export function ProjectNameDialog({ project, onClose, onMade }: { project?: Project; onClose: () => void; onMade?: (project: Project) => void }) {
  const [name, setName] = useState(project?.name ?? "");
  const [busy, setBusy] = useState(false);
  const isHere = useStillHere();
  const save = async (): Promise<void> => {
    setBusy(true);
    const done = await attempt(async () => {
      if (project) await updateProject({ id: project.id, name: name.trim() });
      else {
        const made = await call("projects.create", { name: name.trim() });
        putProject(made);
        if (!isHere()) return false;
        if (onMade) onMade(made);
        else go({ screen: "project", id: made.id });
      }
      return true;
    });
    setBusy(false);
    if (done) onClose();
  };
  const blocked = busy ? strings.saving : name.trim() ? null : strings.passwords.required;
  return (
    <Dialog title={project ? words.renameTitle : words.new} onClose={onClose}>
      <form onSubmit={(event) => { event.preventDefault(); if (!blocked) void save(); }}>
        <TextField label={words.name} value={name} onChange={setName} maxLength={120} autoFocus onFocus={(event) => event.target.select()} />
        <div className="dialog-actions">
          <Button onClick={onClose}>{strings.cancel}</Button>
          <Button type="submit" look="primary" needsServer blocked={blocked}>{project ? strings.save : words.create}</Button>
        </div>
      </form>
    </Dialog>
  );
}

export function DeleteProjectDialog({ project, onClose }: { project: Project; onClose: () => void }) {
  const [withConversations, setWithConversations] = useState(false);
  const [keepItems, setKeepItems] = useState(false);
  const count = useItemCount(withConversations, () => itemsOfProject(project.id), onClose);
  const remove = (): Promise<unknown> =>
    attempt(async () => {
      await call("projects.delete", { id: project.id, conversations: withConversations, keepItems: withConversations && keepItems });
      onClose();
      go({ screen: "new" });
      await Promise.all([loadProjects(), loadConversations()]);
    });
  const choice = (value: boolean, label: string) => (
    <label className="radio"><input type="radio" name="conversations" checked={withConversations === value} onChange={() => setWithConversations(value)} />{label}</label>
  );
  return (
    <Dialog title={words.deleteTitle(project.name)} onClose={onClose}>
      <p>{words.deleteText}</p>
      <fieldset className="choices"><legend>{words.deleteChoice}</legend>{choice(false, words.keepThem)}{choice(true, words.deleteThem)}</fieldset>
      {withConversations && <KeepItems count={count} checked={keepItems} onChange={setKeepItems} />}
      <div className="dialog-actions">
        <Button onClick={onClose}>{strings.cancel}</Button>
        <ActionButton look="danger" blocked={withConversations && count === null ? strings.loading : null} action={remove}>{words.delete}</ActionButton>
      </div>
    </Dialog>
  );
}

export function MoveDialog({ conversation, onClose }: { conversation: Conversation; onClose: () => void }) {
  const list = useStore(projects, (state) => state.list) ?? [];
  const [chosen, setChosen] = useState(conversation.projectId ?? "");
  return (
    <Dialog title={words.moveTitle} onClose={onClose}>
      <form onSubmit={(event) => { event.preventDefault(); void updateConversation({ id: conversation.id, projectId: chosen || null }).then(onClose); }}>
        <SelectField label={words.moveLabel} value={chosen} onChange={setChosen}>
          <option value="">{words.noProject}</option>
          {list.map((project) => <option key={project.id} value={project.id}>{project.name}</option>)}
        </SelectField>
        <div className="dialog-actions">
          <Button onClick={onClose}>{strings.cancel}</Button>
          <Button type="submit" look="primary" needsServer>{words.moveAction}</Button>
        </div>
      </form>
    </Dialog>
  );
}

import type { Project } from "@newharness/protocol";
import { useMemo, useState } from "react";
import { ScreenHead } from "../conversation/conversation-screen.tsx";
import { Part } from "../settings/part.tsx";
import { ConversationRow } from "../shell/conversation-row.tsx";
import { AddSkill, SkillRow } from "../skills/skills-screen.tsx";
import { attempt } from "../state/calls.ts";
import { conversations } from "../state/conversations.ts";
import { preferences } from "../state/preferences.ts";
import { projects, updateProject, useProject } from "../state/projects.ts";
import { routeAddress } from "../state/route.ts";
import { useFeature } from "../state/server-info.ts";
import { useSkillList } from "../state/skills.ts";
import { useStore } from "../state/store.ts";
import { workspaces } from "../state/workspaces.ts";
import { strings } from "../strings.ts";
import { Button } from "../ui/button.tsx";
import { SelectField, Switch } from "../ui/field.tsx";
import { Icon } from "../ui/icons.tsx";
import { Loading } from "../ui/parts.tsx";
import { DeleteProjectDialog, ProjectNameDialog } from "./dialogs.tsx";
import { EditableText } from "./editable-text.tsx";
import { ProjectFiles } from "./project-files.tsx";

const words = strings.projects;

export function ProjectScreen({ id }: { id: string }) {
  const loaded = useStore(projects, (state) => state.list !== null);
  const project = useProject(id);
  if (project) return <ProjectPage key={id} project={project} />;
  return <><ScreenHead title={words.title} /><div className="screen-body">{loaded ? <p>{words.gone}</p> : <Loading />}</div></>;
}

function ProjectPage({ project }: { project: Project }) {
  const { id } = project;
  const [dialog, setDialog] = useState<"rename" | "delete" | null>(null);
  const hasSkills = useFeature("skills");
  const hasMemory = useFeature("memory");
  const hasAgent = useFeature("agent");
  return (
    <>
      <ScreenHead title={project.name}>
        <Button small look="quiet" needsServer onClick={() => setDialog("rename")}>{words.rename}</Button>
        {hasAgent && <a className="button button-small" href={routeAddress({ screen: "agent", projectId: id })} aria-label={strings.agent.newTitle}><Icon name="agent" size={16} />{strings.agent.newShort}</a>}
        <a className="button button-primary button-small" href={routeAddress({ screen: "new", projectId: id })}><Icon name="plus" size={16} /><span className="only-wide">{words.newChat}</span><span className="only-narrow">{strings.menu.newChat}</span></a>
      </ScreenHead>
      <div className="screen-body project">
        <ProjectConversations id={id} />
        <Part plain title={words.instructions}><EditableText label={words.instructions} help={words.instructionsHelp} saved={project.instructions} limit={20_000} rows={4} onSave={(instructions) => updateProject({ id, instructions })} /></Part>
        <Part plain title={words.notes}><EditableText preview label={words.notes} help={words.notesHelp} saved={project.notes} limit={100_000} rows={8} onSave={(notes) => updateProject({ id, notes })} /></Part>
        {hasAgent && <ProjectWorkspace project={project} />}
        <ProjectFiles project={project} />
        {hasSkills && <ProjectSkills id={id} />}
        {hasMemory && <ProjectMemory project={project} />}
        <Part plain title={words.delete}><Button look="danger" needsServer onClick={() => setDialog("delete")}>{words.delete}</Button></Part>
      </div>
      {dialog === "rename" && <ProjectNameDialog project={project} onClose={() => setDialog(null)} />}
      {dialog === "delete" && <DeleteProjectDialog project={project} onClose={() => setDialog(null)} />}
    </>
  );
}

function ProjectConversations({ id }: { id: string }) {
  const byId = useStore(conversations, (state) => state.byId);
  const list = useMemo(() => Object.values(byId).filter((each) => each.projectId === id && !each.archived).sort((a, b) => b.updatedAt.localeCompare(a.updatedAt)), [byId, id]);
  return (
    <Part title={words.conversations}>
      {list.length === 0 ? <p className="empty">{words.noConversations}</p> : <ul className="project-conversations">{list.map((conversation) => <ConversationRow key={conversation.id} conversation={conversation} dated />)}</ul>}
    </Part>
  );
}

function ProjectSkills({ id }: { id: string }) {
  const own = useSkillList(id)?.filter((skill) => skill.source === "project");
  return (
    <Part title={words.skills} help={words.skillsHelp}>
      <div className="skill-actions"><AddSkill projectId={id} /></div>
      {!own ? <Loading /> : own.length === 0 ? <p className="empty">{words.noSkills}</p> : <ul className="rows">{own.map((skill) => <SkillRow key={skill.id} skill={skill} />)}</ul>}
    </Part>
  );
}

/** Chosen by itself when agent work is started in the project. */
function ProjectWorkspace({ project }: { project: Project }) {
  const list = useStore(workspaces, (state) => state.list) ?? [];
  return (
    <Part plain title={strings.place.projectWorkspace}>
      <SelectField label={strings.place.projectWorkspace} help={strings.place.projectWorkspaceHelp} value={project.workspaceId ?? ""} onChange={(id) => void attempt(() => updateProject({ id: project.id, workspaceId: id || null }))}>
        <option value="">{strings.place.none}</option>
        {list.map((each) => <option key={each.id} value={each.id}>{each.name}</option>)}
      </SelectField>
    </Part>
  );
}

function ProjectMemory({ project }: { project: Project }) {
  const on = useStore(preferences, (state) => state.settings?.memory.enabled ?? true);
  return <Part plain title={words.memory}><Switch label={words.memory} help={on ? words.memoryHelp : words.memoryOff} checked={project.memory} onChange={(memory) => attempt(() => updateProject({ id: project.id, memory }))} /></Part>;
}

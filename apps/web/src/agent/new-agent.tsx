import type { ModelRef, PermissionMode, ReasoningEffort } from "@newharness/protocol";
import { useState } from "react";
import { AddModel, NoModelForMember } from "../conversation/add-model.tsx";
import { Composer } from "../conversation/composer.tsx";
import { EffortPicker, ModelPicker } from "../conversation/controls.tsx";
import { DropArea, ModelTrouble, ScreenHead } from "../conversation/conversation-screen.tsx";
import { useSandboxProblem } from "../skills/facts.tsx";
import { attempt } from "../state/calls.ts";
import { newAgent, startChat } from "../state/drafts.ts";
import { models } from "../state/models.ts";
import { projects } from "../state/projects.ts";
import { routeAddress } from "../state/route.ts";
import { serverInfo } from "../state/server-info.ts";
import { useStore } from "../state/store.ts";
import { workspaces } from "../state/workspaces.ts";
import { strings } from "../strings.ts";
import { SelectField, Switch } from "../ui/field.tsx";
import { Loading } from "../ui/parts.tsx";
import { newWorkspace, resolveWorkspace, WorkspaceSelect } from "../workspaces/workspace-select.tsx";
import { ModeChoice } from "./modes.tsx";

const words = strings.agent;

export function NewAgent({ workspaceId, projectId }: { workspaceId: string | null; projectId: string | null }) {
  const role = useStore(serverInfo, (state) => state.info?.user.role);
  const roles = useStore(models, (state) => state.roles);
  const list = useStore(workspaces, (state) => state.list);
  if (!role || !roles || !list) return <><ScreenHead title={words.newTitle} /><div className="screen-body"><Loading /></div></>;
  if (!roles.main) return role === "administrator" ? <AddModel /> : <NoModelForMember />;
  return <NewAgentForm main={roles.main} firstProject={projectId ?? ""} first={list.find((each) => each.id === workspaceId)?.id ?? list[0]?.id ?? newWorkspace} />;
}

function NewAgentForm({ main, first, firstProject }: { main: ModelRef; first: string; firstProject: string }) {
  const [workspace, setWorkspace] = useState(first);
  const [project, setProject] = useState(firstProject);
  const [incognito, setIncognito] = useState(false);
  const projectList = useStore(projects, (state) => state.list) ?? [];
  const [mode, setMode] = useState<PermissionMode>("ask");
  const [model, setModel] = useState<ModelRef>(main);
  const [effort, setEffort] = useState<ReasoningEffort>("medium");
  const [starting, setStarting] = useState(false);
  const noSandbox = useSandboxProblem();
  const start = async (): Promise<void> => {
    setStarting(true);
    await attempt(async () => {
      const workspaceId = await resolveWorkspace(workspace);
      setWorkspace(workspaceId);
      await startChat({ kind: "agent", workspaceId, mode, model, effort, ...(project && { projectId: project }), ...(incognito && { incognito }) }, newAgent);
    });
    setStarting(false);
  };
  return (
    <DropArea draftId={newAgent}>
      <ScreenHead title={words.newTitle} projectId={project || null} />
      <div className="new-chat">
        <div className="new-chat-inner">
          <p className="new-chat-lead">{words.newLead}</p>
          <ModelTrouble model={model} />
          {noSandbox && <p className="help">{noSandbox}</p>}
          <Composer
            draftId={newAgent} projectId={project || null} workspaceId={workspace === newWorkspace ? null : workspace} blocked={starting ? strings.chat.sending : null} onSend={() => void start()}
            controls={<><ModelPicker selected={model} onSelect={setModel} /><EffortPicker model={model} value={effort} onSelect={setEffort} /></>}
          />
          <div className="new-chat-options" role="group" aria-label={words.options}>
            <WorkspaceSelect value={workspace} onChange={setWorkspace} />
            <p className="help">{words.cloneHint} <a href={routeAddress({ screen: "workspaces", id: null })}>{strings.workspaces.title}</a></p>
            <ModeChoice value={mode} onChange={setMode} />
            {projectList.length > 0 && <SelectField label={strings.projects.moveLabel} value={project} onChange={setProject}><option value="">{strings.projects.noProject}</option>{projectList.map((each) => <option key={each.id} value={each.id}>{each.name}</option>)}</SelectField>}
            <Switch label={strings.chat.incognito} help={words.incognitoHelp} needsServer={false} checked={incognito} onChange={setIncognito} />
          </div>
        </div>
      </div>
    </DropArea>
  );
}

import type { ModelRef, PermissionMode } from "@newharness/protocol";
import { useState } from "react";
import { AddModel, NoModelForMember } from "../conversation/add-model.tsx";
import { Composer } from "../conversation/composer.tsx";
import { EffortPicker, ModelPicker } from "../conversation/controls.tsx";
import { DropArea, ModelTrouble, ScreenHead } from "../conversation/conversation-screen.tsx";
import { defaultModel } from "../conversation/model-menu.tsx";
import { OwnModelAway, useNewChatChoice } from "../conversation/own-default.tsx";
import { useWebChoice, WebSwitch } from "../conversation/web-switch.tsx";
import { useCommandsProblem } from "../skills/facts.tsx";
import { attempt } from "../state/calls.ts";
import { useLengthCheck } from "../state/check-lengths.ts";
import { newAgent, startChat } from "../state/drafts.ts";
import { aboutFolder, heldBlock, openFolder } from "../state/folders.ts";
import { trying } from "../state/helpers.ts";
import { findModel, models, sameModel } from "../state/models.ts";
import { preferences } from "../state/preferences.ts";
import { projects, useProject } from "../state/projects.ts";
import { serverInfo } from "../state/server-info.ts";
import { useStore } from "../state/store.ts";
import { useWorkspace, workspaces } from "../state/workspaces.ts";
import { strings } from "../strings.ts";
import { Button } from "../ui/button.tsx";
import { Switch } from "../ui/field.tsx";
import { Loading, Notice } from "../ui/parts.tsx";
import { canCopy, OwnCopy } from "../workspaces/copies.tsx";
import { BranchPicker, LocationPicker, ProjectPicker, WorkspacePicker } from "../workspaces/place.tsx";
import { Busy, isUntrusted, TrustQuestion } from "../workspaces/workspaces-screen.tsx";
import { newWorkspace, resolveWorkspace, usualWorkspace } from "../workspaces/workspace-select.tsx";
import { ModeChoice } from "./modes.tsx";

const words = strings.agent;

export function NewAgent({ workspaceId, projectId }: { workspaceId: string | null; projectId: string | null }) {
  const role = useStore(serverInfo, (state) => state.info?.user.role);
  const { connections, roles } = useStore(models);
  const own = useStore(preferences, ({ settings }) => settings?.newChat);
  const list = useStore(workspaces, (state) => state.list);
  const projectList = useStore(projects, (state) => state.list);
  if (!role || !connections || !roles || !own || !list || !projectList) return <><ScreenHead title={words.newTitle} /><div className="screen-body"><Loading /></div></>;
  const model = defaultModel(connections, roles, own.model);
  if (!model || (!roles.main && !sameModel(model, own.model))) return role === "administrator" ? <AddModel /> : <NoModelForMember />;
  const project = projectList.find((each) => each.id === projectId);
  const known = (id: string | null | undefined): string | undefined => list.find((each) => each.id === id)?.id;
  return <NewAgentForm main={model} firstProject={project?.id ?? null} asked={workspaceId} first={known(workspaceId) ?? known(project?.workspaceId) ?? usualWorkspace(list)} />;
}

function NewAgentForm({ main, first, firstProject, asked }: { main: ModelRef; first: string; firstProject: string | null; asked: string | null }) {
  const [wanted, setWanted] = useState(first);
  // One that was made a moment ago may not be in the list yet. It is taken when it comes, unless another is chosen first.
  const [awaited, setAwaited] = useState(asked === first ? null : asked);
  // A folder of the server's machine that was just chosen, until the workspace that stands for it is there.
  const [awaitedFolder, setAwaitedFolder] = useState<string | null>(null);
  const [ownCopy, setOwnCopy] = useState(false);
  const setWorkspace = (id: string): void => { if (id !== wanted) setOwnCopy(false); setAwaited(null); setAwaitedFolder(null); setWanted(id); };
  const arrived = useWorkspace(awaited);
  if (arrived) setWorkspace(arrived.id);
  const opened = useStore(workspaces, ({ list }) => (awaitedFolder === null ? undefined : list?.find((each) => each.offered?.name === awaitedFolder)?.id));
  if (opened !== undefined) setWorkspace(opened);
  const [wantedProject, setProject] = useState(firstProject);
  // What was chosen may be deleted meanwhile, here or in another window.
  const chosen = useWorkspace(wanted);
  const workspace = chosen?.id ?? newWorkspace;
  const folder = chosen?.offered;
  const held = awaitedFolder === null ? chosen?.held : undefined;
  const location = awaitedFolder ?? folder?.name ?? null;
  const chooseLocation = (name: string | null): void => {
    if (name === location && !held) return;
    if (name === null) return setWorkspace(usualWorkspace(workspaces.get().list ?? []));
    setAwaited(null);
    setAwaitedFolder(name);
    void attempt(() => openFolder(name)).then((done) => { if (!done) setAwaitedFolder((now) => (now === name ? null : now)); });
  };
  const project = useProject(wantedProject)?.id ?? null;
  const [incognito, setIncognito] = useState(false);
  const web = useWebChoice(incognito);
  const chooseProject = (id: string | null): void => {
    setProject(id);
    const own = projects.get().list?.find((each) => each.id === id)?.workspaceId;
    if (own) setWorkspace(own);
  };
  const [mode, setMode] = useState<PermissionMode>("ask");
  const { model, effort, picked, pickModel, pickEffort } = useNewChatChoice(main);
  const connections = useStore(models, (state) => state.connections);
  useLengthCheck(model.connectionId, model.model, !findModel(connections, model)?.model.contextSize);
  const helper = useStore(trying);
  const [starting, setStarting] = useState(false);
  const noCommands = useCommandsProblem();
  const start = async (goal?: string): Promise<void> => {
    setStarting(true);
    await attempt(async () => {
      const workspaceId = await resolveWorkspace(workspace);
      setWorkspace(workspaceId);
      await startChat({ kind: "agent", workspaceId, mode, ...(ownCopy && !incognito && canCopy(chosen) && { ownCopy: true }), ...(helper ? { helper: helper.helper } : { model, effort }), ...(project && { projectId: project }), ...(incognito && { incognito }), ...web.params }, newAgent, goal);
    });
    setStarting(false);
  };
  return (
    <DropArea draftId={newAgent}>
      <ScreenHead title={words.newTitle} projectId={project} />
      <div className="new-chat">
        <div className="new-chat-inner">
          <p className="new-chat-lead">{words.newLead}</p>
          {helper ? <Notice action={<Button small onClick={() => trying.set(null)}>{strings.helpers.notTrying}</Button>}>{strings.helpers.trying(helper.name)}</Notice> : <><ModelTrouble model={model} />{!picked && <OwnModelAway />}</>}
          {noCommands && <p className="help">{noCommands}</p>}
          <Composer
            agent draftId={newAgent} incognito={incognito} projectId={project} workspaceId={workspace === newWorkspace ? null : workspace} blocked={starting ? strings.chat.sending : awaitedFolder !== null ? strings.loading : heldBlock(held)} onSend={(goal) => void start(goal)}
            beside={<WebSwitch on={web.on} model={model} onSwitch={web.choose} />}
            controls={!helper && <><ModelPicker selected={model} onSelect={pickModel} /><EffortPicker model={model} value={effort} onSelect={pickEffort} /></>}
          />
          <div className="place" role="group" aria-label={strings.place.label}>
            <ProjectPicker value={project} onChange={chooseProject} />
            <LocationPicker value={location} held={held ? (chosen ?? undefined) : undefined} onChange={chooseLocation} onHeld={setWorkspace} />
            {location === null && !held && <WorkspacePicker value={workspace} onChange={setWorkspace} />}
            {chosen && (!held || chosen.git) && <BranchPicker workspace={chosen} />}
          </div>
          {chosen && <Busy workspace={chosen} />}
          {held && <p className="help" dir="auto">{heldBlock(held) ?? strings.folders.heldHelp(held.deviceName)}</p>}
          {folder && !folder.problem && <p className="help">{aboutFolder(folder)}</p>}
          {chosen && isUntrusted(chosen) && <TrustQuestion key={chosen.id} workspace={chosen} />}
          <div className="new-chat-options" role="group" aria-label={words.options}>
            <ModeChoice value={mode} onChange={setMode} />
            {!incognito && <OwnCopy workspaceId={workspace} checked={ownCopy} onChange={setOwnCopy} />}
            <Switch label={strings.chat.incognito} help={words.incognitoHelp} needsServer={false} checked={incognito} onChange={setIncognito} />
          </div>
        </div>
      </div>
    </DropArea>
  );
}

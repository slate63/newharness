import type { ModelRef, Params } from "@newharness/protocol";
import { useState } from "react";
import { SetupOffer } from "../setup/setup-offer.tsx";
import { useLengthCheck } from "../state/check-lengths.ts";
import { newChat, startChat } from "../state/drafts.ts";
import { findModel, models, sameModel } from "../state/models.ts";
import { preferences } from "../state/preferences.ts";
import { useProject } from "../state/projects.ts";
import { go } from "../state/route.ts";
import { serverInfo } from "../state/server-info.ts";
import { useStore } from "../state/store.ts";
import { addLinkText, dropLinkText, linkText } from "../state/this-computer.ts";
import { strings } from "../strings.ts";
import { Button } from "../ui/button.tsx";
import { TextArea, Switch } from "../ui/field.tsx";
import { Loading, Notice } from "../ui/parts.tsx";
import { AddModel, NoModelForMember } from "./add-model.tsx";
import { LocationPicker, ProjectPicker } from "../workspaces/place.tsx";
import { Composer } from "./composer.tsx";
import { EffortPicker, ModelPicker } from "./controls.tsx";
import { DropArea, ModelTrouble, ScreenHead } from "./conversation-screen.tsx";
import { defaultModel } from "./model-menu.tsx";
import { OwnModelAway, useNewChatChoice } from "./own-default.tsx";
import { useWebChoice, WebSwitch } from "./web-switch.tsx";

const words = strings.chat;

export function NewChat({ projectId }: { projectId: string | null }) {
  const info = useStore(serverInfo, (state) => state.info);
  const { connections, roles } = useStore(models);
  const own = useStore(preferences, ({ settings }) => settings?.newChat);
  if (!info || !connections || !roles || !own) return <><ScreenHead title={words.newTitle} /><div className="screen-body"><Loading /></div></>;
  const model = defaultModel(connections, roles, own.model);
  // Without a main model nothing can answer, unless this person has a connection or a choice of their own.
  if (!roles.main && !sameModel(model, own.model) && (info.user.role === "administrator" || !model)) return info.user.role === "administrator" ? <AddModel /> : <NoModelForMember />;
  return <NewChatForm projectId={projectId} main={model} />;
}

function NewChatForm({ main, projectId }: { main: ModelRef | null; projectId: string | null }) {
  const project = useProject(projectId);
  const { model, effort, picked, pickModel, pickEffort } = useNewChatChoice(main);
  const connections = useStore(models, (state) => state.connections);
  useLengthCheck(model?.connectionId, model?.model, !findModel(connections, model)?.model.contextSize);
  const [incognito, setIncognito] = useState(false);
  const web = useWebChoice(incognito);
  const [instructions, setInstructions] = useState("");
  const [starting, setStarting] = useState(false);

  const options: Params<"conversations.create"> = { kind: "chat", ...(model && { model }), effort, ...(project && { projectId: project.id }), ...(incognito && { incognito }), ...web.params, ...(instructions.trim() && { instructions: instructions.trim() }) };
  const start = async (goal?: string): Promise<void> => {
    if (!model) return;
    setStarting(true);
    await startChat(options, newChat, goal);
    setStarting(false);
  };
  return (
    <DropArea draftId={newChat}>
      <ScreenHead title={words.newTitle} projectId={projectId} />
      <div className="new-chat">
        <div className="new-chat-inner">
          <p className="new-chat-lead">{project ? strings.projects.newChatIn(project.name) : words.newLead}</p>
          <ModelTrouble model={model} />
          {!picked && <OwnModelAway />}
          <TextFromLink />
          <Composer
            draftId={newChat} incognito={incognito} projectId={projectId} newChat={options} blocked={starting ? words.sending : model ? null : words.noModel} onSend={(goal) => void start(goal)}
            beside={<WebSwitch on={web.on} model={model} research={!incognito} onSwitch={web.choose} />}
            controls={<><ModelPicker selected={model} onSelect={pickModel} /><EffortPicker model={model} value={effort} onSelect={pickEffort} /></>}
          />
          <div className="place" role="group" aria-label={strings.place.label}>
            <ProjectPicker value={project?.id ?? null} onChange={(id) => go({ screen: "new", ...(id && { projectId: id }) })} />
            <LocationPicker />
          </div>
          {projectId === null && <SetupOffer place="start" options={options} />}
          <div className="new-chat-options" role="group" aria-label={words.options}>
            <Switch label={words.incognito} help={words.incognitoHelp} checked={incognito} onChange={setIncognito} />
            <details>
              <summary>{words.instructions}</summary>
              <TextArea label={words.instructions} help={words.instructionsHelp} placeholder={words.instructionsPlaceholder} rows={4} maxLength={20_000} value={instructions} onChange={setInstructions} />
            </details>
          </div>
        </div>
      </div>
    </DropArea>
  );
}

/** A text that a link brought while the person had written something of their own already. */
function TextFromLink() {
  const { text } = useStore(linkText);
  const { waiting, add, drop } = strings.desktop.opened;
  if (text === "") return null;
  return (
    <Notice action={<><Button small onClick={addLinkText}>{add}</Button><Button look="quiet" small onClick={dropLinkText}>{drop}</Button></>}>
      <p role="status">{waiting}</p>
      <p className="link-text pre-line" dir="auto">{text}</p>
    </Notice>
  );
}

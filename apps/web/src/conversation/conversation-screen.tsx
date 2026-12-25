import { builtInEngine, type Conversation, type ModelRef, type PanelItem } from "@newharness/protocol";
import { useEffect, useMemo, useState, type ReactNode } from "react";
import { ModePicker } from "../agent/modes.tsx";
import { PlanCard } from "../agent/plan-card.tsx";
import { RewindDialog } from "../agent/rewind-dialog.tsx";
import { WorkStrip } from "../agent/work-strip.tsx";
import { PushOffer } from "../pulls/fix-buttons.tsx";
import { JobBar } from "../jobs/job-bar.tsx";
import { isOpen } from "../jobs/states.ts";
import { changeJob, useJob } from "../state/jobs.ts";
import { attempt, call } from "../state/calls.ts";
import { changes, loadChanges } from "../state/changes.ts";
import { loadComments } from "../state/comments.ts";
import { conversations, updateConversation } from "../state/conversations.ts";
import { useLengthCheck } from "../state/check-lengths.ts";
import { addFiles, canTakeBack, sendDraft, sentDrafts, sendToFork, takeBack } from "../state/drafts.ts";
import { findModel, modelLabel, models } from "../state/models.ts";
import { files, loadFiles, showFile } from "../state/files.ts";
import { open, openConversation, type OpenConversation } from "../state/open-conversation.ts";
import { loadPanel, openItem, panel } from "../state/panel.ts";
import { link } from "../state/session.ts";
import { useFeature, useIsAdministrator } from "../state/server-info.ts";
import { useStore } from "../state/store.ts";
import { showTerminals, terminalBlock } from "../state/terminals.ts";
import { showToast } from "../state/toasts.ts";
import { useWorkspace } from "../state/workspaces.ts";
import { canCopy, CopyLine } from "../workspaces/copies.tsx";
import { closePanel, endPanel, setMenuOpen, showPanel, view, type PanelKind } from "../state/view.ts";
import { strings } from "../strings.ts";
import { Button, IconButton } from "../ui/button.tsx";
import { DropTarget } from "../ui/drop-target.tsx";
import { Icon } from "../ui/icons.tsx";
import { ActionButton, Loading, Notice } from "../ui/parts.tsx";
import { Popover } from "../ui/popover.tsx";
import { useAtMessage } from "./at-message.ts";
import { following as readingAlong } from "../voice/player.ts";
import { ReadingBar } from "../voice/reading-bar.tsx";
import { end as endTalk, talk } from "../voice/talk-session.ts";
import { TalkView } from "../voice/talk-view.tsx";
import { AboutLine } from "./about-line.tsx";
import { Composer, useAttachBlock } from "./composer.tsx";
import { ContextMeter, ContextWarning, runCommand } from "./context-meter.tsx";
import { EffortPicker, ModelPicker, TalkButton } from "./controls.tsx";
import { GoalLine } from "./goal-line.tsx";
import { buildItems, isAnswered, type EventOf, type Item } from "./history.ts";
import { LinkGuard } from "./link-dialog.tsx";
import { LiveReply, MarkerView, Reply, UserMessage } from "./messages.tsx";
import { choosable, defaultModel } from "./model-menu.tsx";
import { NextModelLine } from "./next-model.tsx";
import { WithChatLinks } from "./past-chats.tsx";
import { PendingCards } from "./pending.tsx";
import { ConversationProposals } from "../memory/proposals.tsx";
import { useProject } from "../state/projects.ts";
import { routeAddress } from "../state/route.ts";
import { ResearchCards } from "../research/research-card.tsx";
import { SkillBar } from "./skill-bar.tsx";
import { useFollowing } from "./use-following.ts";
import { useSpokenReply } from "./use-spoken-reply.ts";
import { WebSwitch } from "./web-switch.tsx";

const words = strings.chat;
const none: PanelItem[] = [];

export function ConversationScreen({ id, eventId }: { id: string; /** The message to open it at. */ eventId?: string | undefined }) {
  const opened = useStore(openConversation, (state) => (state.current?.id === id ? state.current : null));
  const conversation = useStore(conversations, (state) => state.byId[id] ?? null);
  useEffect(() => void open(id), [id]);
  if (opened?.status === "gone") return <Problem text={words.gone} />;
  if (opened?.status === "failed") return <Problem text={`${words.failed} ${opened.problem ?? ""}`} retry={() => void open(id)} />;
  if (!opened || !conversation || opened.status === "loading") return <><ScreenHead title={conversation?.title ?? words.title} /><div className="screen-body"><Loading label={words.loading} /></div></>;
  return <LinkGuard key={id} opened={opened} conversation={conversation}><OpenedConversation opened={opened} conversation={conversation} eventId={eventId} /></LinkGuard>;
}

export function ScreenHead({ title, projectId = null, workspaceId = null, children }: { title: string; projectId?: string | null; workspaceId?: string | null; children?: ReactNode }) {
  return (
    <header className="screen-head">
      <IconButton icon="menu" className="only-narrow" label={strings.menu.open} onClick={() => setMenuOpen(true)} />
      <ProjectLink id={projectId} />
      <WorkspaceLink id={workspaceId} />
      <h1 title={title} dir="auto">{title}</h1>
      {children}
    </header>
  );
}

/** Says which project the screen belongs to and leads there. */
function ProjectLink({ id }: { id: string | null }) {
  const project = useProject(id);
  return project && <a className="project-link" href={routeAddress({ screen: "project", id: project.id })} title={strings.projects.in(project.name)}><Icon name="folder" size={16} /><span>{project.name}</span></a>;
}

function WorkspaceLink({ id }: { id: string | null }) {
  const workspace = useWorkspace(id);
  return workspace && <a className="project-link" href={routeAddress({ screen: "workspaces", id: workspace.id })} title={strings.workspaces.in(workspace.name)}><Icon name="box" size={16} /><span>{workspace.name}{workspace.git && ` (${workspace.git.branch})`}</span></a>;
}

function Problem({ text, retry }: { text: string; retry?: () => void }) {
  return (
    <>
      <ScreenHead title={words.title} />
      <div className="screen-body"><Notice tone="error" action={retry && <Button small needsServer onClick={retry}>{strings.retry}</Button>}>{text}</Notice></div>
    </>
  );
}

function OpenedConversation({ opened, conversation, eventId }: { opened: OpenConversation; conversation: Conversation; eventId: string | undefined }) {
  const { id, events, head, partial, pending, context } = opened;
  const { activity } = conversation;
  // The window belongs to the model that answers, also in a conversation that still names the one it began with.
  const model = context?.model ?? conversation.model;
  const busy = activity !== "idle";
  const { connections, roles } = useStore(models);
  // The server answers with its default model where a conversation still names the engine of earlier versions.
  const current = model.connectionId === builtInEngine ? defaultModel(connections, roles) : model;
  // The one the person chose answers from the next message on.
  const next = conversation.nextModel ?? current;
  useLengthCheck(next?.connectionId, next?.model, context?.assumed === true);
  const history = useMemo(() => buildItems(events, head), [events, head]);
  const { scroller, content, following, jump: toEnd } = useFollowing();
  const jump = (): void => {
    readingAlong.set({ on: false });
    toEnd();
  };
  const { elsewhere, dismiss } = useAtMessage(eventId, opened, scroller);
  useSpokenReply(partial, events, activity === "running");
  const open = useStore(view, (state) => state.panel);

  const hasPanel = useFeature("panel");
  const items = useStore(panel, (state) => (state.conversationId === id ? state.items : none));
  const online = useStore(link, ({ status }) => status === "open");
  useEffect(() => {
    if (hasPanel && online) void loadPanel(id);
  }, [hasPanel, online, id]);
  // Kept here because the message it belongs to disappears when the conversation goes back.
  const [rewinding, setRewinding] = useState<EventOf<"user"> | null>(null);
  const isAgent = conversation.kind === "agent";
  const workspace = useWorkspace(conversation.workspaceId);
  useEffect(() => {
    if (isAgent && online) void loadChanges(id);
  }, [isAgent, online, id]);
  useEffect(() => {
    if (!online) return;
    void loadFiles(id);
    void loadComments(id);
  }, [online, id]);
  const made = useStore(files, (state) => (state.conversationId === id ? state.list : null));
  const present = made?.filter((file) => !file.gone).length ?? 0;
  const changed = useStore(changes, (state) => (state.conversationId === id ? (state.overview?.changes.length ?? 0) : 0));
  useEffect(() => endPanel, []);
  const talking = useStore(talk, (state) => state.conversationId === id);
  useEffect(() => endTalk, []);
  const toggle = (kind: PanelKind) => (): void => {
    if (open === kind) return closePanel();
    const newest = items.toSorted((a, b) => a.updatedAt.localeCompare(b.updatedAt)).at(-1);
    if (kind === "items" && newest) openItem(newest.id, null);
    else if (kind === "files") showFile(null);
    else showPanel(kind);
  };

  const last = history.at(-1);
  /** The conversation ends with a plan, and nobody has said yet what becomes of it. */
  const isPlan = isAgent && conversation.mode === "plan" && !busy && last?.type === "reply" && last.last?.body.finish === "stop";
  const lastUser = history.findLast((item) => item.type === "user")?.event ?? null;
  const job = useJob(opened.jobId);
  // Stopping a job means pausing it, so that it can go on later.
  const stop = (): void => void (job ? changeJob(call("jobs.pause", { id: job.id })) : attempt(() => call("conversations.stop", { id })));
  const jobBlocks = !busy && job && isOpen(job.state) ? strings.jobs.composerBlocked : null;
  // The workspace is told anew when the place changes, the conversation only when something happens in it.
  const commands = isAgent ? (workspace?.commands ?? conversation.commands) : conversation.commands;
  const cards = <PendingCards pending={pending} commands={commands} />;
  return (
    <DropArea draftId={id}>
      <ScreenHead title={conversation.title || strings.menu.untitled} projectId={conversation.projectId} workspaceId={conversation.workspaceId}>
        {conversation.instructions && (
          <Popover label={words.instructionsShown} button={{ look: "quiet", small: true, children: words.instructions, className: "only-wide" }}>
            {() => <p className="pre-line" dir="auto">{conversation.instructions}</p>}
          </Popover>
        )}
        {items.length > 0 && <Button look="quiet" small icon="panel" aria-expanded={open === "items"} hint={strings.panel.openHint} aria-label={`${strings.panel.label}: ${strings.panel.open(items.length)}`} onClick={toggle("items")}><span className="only-wide">{strings.panel.open(items.length)}</span></Button>}
        {made && made.length > 0 && <Button look="quiet" small icon="folder" aria-expanded={open === "files"} hint={strings.files.openHint} aria-label={strings.files.button(present)} onClick={toggle("files")}><span className="only-wide">{strings.files.button(present)}</span></Button>}
        {isAgent && conversation.workspaceId && <Button look="quiet" small icon="box" aria-expanded={open === "workspace"} hint={strings.workfiles.openHint} aria-label={strings.workfiles.title} onClick={toggle("workspace")}><span className="only-wide">{strings.workfiles.button}</span></Button>}
        {isAgent && workspace && <Button look="quiet" small icon="terminal" aria-expanded={open === "terminal"} hint={strings.terminals.openHint} aria-label={strings.terminals.title} blocked={open === "terminal" ? null : terminalBlock(workspace)} onClick={() => { toggle("terminal")(); if (open !== "terminal") void showTerminals(workspace.id); }}><span className="only-wide">{strings.terminals.title}</span></Button>}
        {isAgent && <Button look="quiet" small icon="changes" aria-expanded={open === "changes"} aria-label={`${strings.agent.changes}: ${strings.agent.files(changed)}`} onClick={toggle("changes")}><span className="only-wide">{strings.agent.changes}</span>{changed > 0 && <span className="button-count">{changed}</span>}</Button>}
        <Button look="quiet" small icon="gauge" aria-expanded={open === "performance"} hint={words.detailsHint} aria-label={words.details} onClick={toggle("performance")}><span className="only-wide">{words.details}</span></Button>
      </ScreenHead>
      {job && <JobBar job={job} />}
      {conversation.incognito && <div className="incognito-bar"><Icon name="incognito" />{words.incognitoOn}</div>}
      <div className="transcript" ref={scroller} tabIndex={-1} id="conversation">
        <div className="transcript-inner" ref={content}>
          <Said opened={opened} conversation={conversation} history={history} items={items} isPlan={isPlan} onRewind={isAgent ? setRewinding : null} />
        </div>
      </div>
      <div className="dock">
        {!following && <Button small icon="down" className="jump" onClick={jump}>{words.jump}</Button>}
        {eventId !== undefined && elsewhere && <OtherVersion id={id} eventId={eventId} busy={busy} onClose={dismiss} />}
        {!talking && cards}
        {isPlan && <PlanCard id={id} />}
        <WorkStrip id={id} todo={opened.todo} background={opened.background} saving={opened.saving ?? false} />
        <ResearchCards conversationId={id} asked={lastUser?.at ?? null} />
        {isAgent && !busy && conversation.workspaceId && <PushOffer conversationId={id} workspaceId={conversation.workspaceId} />}
        {isAgent && !busy && conversation.workspaceId && <CopyLine workspaceId={conversation.workspaceId} />}
        <ConversationProposals id={id} />
        <SkillBar id={id} projectId={conversation.projectId} active={conversation.skills} suggested={opened.suggested} last={lastUser} busy={busy} />
        <ModelTrouble model={next} />
        {!conversation.nextModel && current !== model && <ModelTakesOver next={current} />}
        <NothingAnswers model={model} />
        {context && <ContextWarning id={id} context={context} busy={busy} onCompact={jump} />}
        {context && current && <NextModelLine id={id} current={current} context={context} />}
        <ReadingBar scroller={scroller} />
        <GoalLine id={id} goal={conversation.goal} />
        <Composer
          draftId={id} incognito={conversation.incognito} projectId={conversation.projectId} workspaceId={conversation.workspaceId} agent={isAgent} blocked={jobBlocks} onSend={() => { jump(); void sendDraft(id); }} onFork={{ send: () => void sendToFork(id), ...(isAgent && !conversation.incognito && canCopy(workspace) && { withFiles: () => void sendToFork(id, true) }) }} onCommand={(command) => runCommand(id, command, jump, showToast)} onStop={busy ? stop : undefined}
          beside={<WebSwitch on={conversation.web === "on"} model={next} begun={lastUser !== null} research={!isAgent && !conversation.incognito} onSwitch={(web) => updateConversation({ id, web })} />}
          controls={
            <>
              {!isAgent && <TalkButton id={id} blocked={busy ? words.busy : jobBlocks} />}
              <ModelPicker selected={next ?? model} onSelect={(ref) => void updateConversation({ id, model: ref })} />
              {isAgent && <ModePicker mode={conversation.mode} commands={commands} onSelect={(mode) => void (job ? changeJob(call("jobs.setMode", { id: job.id, mode })) : updateConversation({ id, mode }))} />}
              <EffortPicker model={next} value={conversation.effort} onSelect={(effort) => void updateConversation({ id, effort })} />
              {context && <ContextMeter id={id} context={context} most={findModel(connections, current)?.model.contextMaximum ?? null} busy={busy} onCompact={jump} skills={{ active: conversation.skills, projectId: conversation.projectId, last: lastUser }} />}
            </>
          }
        />
      </div>
      {talking && <TalkView cards={cards} />}
      {rewinding && <RewindDialog id={id} eventId={rewinding.id} text={rewinding.body.text} onClose={() => setRewinding(null)} />}
    </DropArea>
  );
}

/** What was said so far: the messages, the reply that is growing, and what waits to be read. */
export function Said({ opened, conversation, history, items, isPlan, onRewind }: { opened: OpenConversation; conversation: Conversation; history: Item[]; /** Those of the side panel. */ items: PanelItem[]; isPlan: boolean; onRewind: ((event: EventOf<"user">) => void) | null }) {
  const { id, events, head, partial, pending, context } = opened;
  const { activity } = conversation;
  const model = context?.model ?? conversation.model;
  const busy = activity !== "idle";
  const working = activity === "running" || activity === "queued" || partial !== null;
  const answered = useMemo(() => isAnswered(events, head), [events, head]);
  const last = history.at(-1);
  const lastSaid = history.findLast((item) => item.type !== "marker");
  // The event and the shorter list arrive one after the other.
  const queued = (opened.queued ?? []).filter((message) => !events.some((event) => event.id === message.id));
  const own = useStore(sentDrafts, (all) => all);
  return (
    <>
      {history.map((item) => <ItemView key={item.key} id={id} item={item} busy={busy} live={busy && item === last} newest={item === lastSaid} isPlan={isPlan && item === last} conversation={conversation} onRewind={onRewind} />)}
      {working && (partial !== null || pending.length === 0) && !(last?.type === "reply" && activity === "running" && partial === null && (hasRunningTool(last) || (answered && !context?.compacting))) && (
        <LiveReply partial={partial} model={model} showHead={last?.type !== "reply"} waiting={activity === "queued" ? words.queued : context?.compacting ? strings.context.compactingNow : words.reading} />
      )}
      {queued.length > 0 && (
        <ul className="queued" aria-label={words.queuedList}>
          {queued.map((message) => (
            <li key={message.id} className="message message-user message-queued">
              {message.about && <AboutLine about={message.about} />}
              <p className="user-text" dir="auto"><WithChatLinks text={message.text} /></p>
              {message.attachments.length > 0 && <p className="help">{message.attachments.map((file) => file.name).join(", ")}</p>}
              <footer className="message-foot"><span role="status">{pending.length > 0 ? words.queuedForAnswer : busy ? words.queuedMessage : words.queuedForNext}</span>{canTakeBack(message, own) && <Button look="quiet" small needsServer onClick={() => void takeBack(id, message, items)}>{words.takeBack}</Button>}</footer>
            </li>
          ))}
        </ul>
      )}
      {!working && !busy && last?.type === "user" && (
        <Notice tone="warn" action={<ActionButton small icon="retry" action={() => attempt(() => call("conversations.regenerate", { id, eventId: last.event.id }))}>{words.noReplyRetry}</ActionButton>}>{words.noReply}</Notice>
      )}
    </>
  );
}

const hasRunningTool = (item: Extract<Item, { type: "reply" }>): boolean => {
  const step = item.steps.at(-1);
  return step?.type === "assistant" && step.tools.some((use) => !use.result);
};

function ItemView({ id, item, busy, live, newest, isPlan, conversation, onRewind }: { id: string; item: Item; busy: boolean; live: boolean; newest: boolean; isPlan: boolean; conversation: Conversation; onRewind: ((event: EventOf<"user">) => void) | null }) {
  if (item.type === "user") return <UserMessage id={id} item={item} busy={busy} onRewind={onRewind} />;
  if (item.type === "marker") return <MarkerView event={item.event} />;
  return <Reply id={id} item={item} busy={busy} live={live} newest={newest} isPlan={isPlan} waiting={conversation.activity === "waiting"} lastModel={conversation.nextModel ?? conversation.model} />;
}

/** The connection of the model that answers next is switched off, so the server would refuse. */
export function ModelTrouble({ model }: { model: ModelRef | null }) {
  const administrator = useIsAdministrator();
  const connection = useStore(models, ({ connections }) => connections?.find((each) => each.id === model?.connectionId));
  if (!connection || connection.enabled) return null;
  return <Notice tone="warn">{words.notReady} {administrator ? words.notReadyHelp : words.notReadyMember}</Notice>;
}

/** Said before anything is sent, because the whole conversation then goes to a machine it has not been on. */
function ModelTakesOver({ next }: { next: ModelRef | null }) {
  const machine = useStore(models, ({ connections }) => connections?.find((each) => each.id === next?.connectionId)?.machine);
  return next && machine !== undefined && <Notice>{words.takesOver(modelLabel(next), machine)}</Notice>;
}

/** The model of this conversation is gone, and there is no other that could take over. */
function NothingAnswers({ model }: { model: ModelRef }) {
  const administrator = useIsAdministrator();
  const { roles, connections } = useStore(models);
  if (!roles || !connections || roles.main || findModel(connections, model) || choosable(connections).length > 0) return null;
  return <Notice tone="warn">{words.nothingAnswers} {administrator ? <a href={routeAddress({ screen: "settings", section: "models" })}>{words.nothingAnswersHelp}</a> : words.nothingAnswersMember}</Notice>;
}

/** A link leads to a message that is not on the branch shown. */
function OtherVersion({ id, eventId, busy, onClose }: { id: string; eventId: string; busy: boolean; onClose: () => void }) {
  const show = (): Promise<unknown> => attempt(() => call("conversations.selectBranch", { id, eventId }));
  return (
    <Notice action={<><ActionButton small blocked={busy ? words.busy : null} action={show}>{strings.chats.showVersion}</ActionButton><IconButton small icon="close" label={strings.close} onClick={onClose} /></>}>
      {strings.chats.otherVersion}
    </Notice>
  );
}

/** Files dropped anywhere on the conversation are attached. */
export function DropArea({ draftId, children }: { draftId: string; children: ReactNode }) {
  return <DropTarget className="conversation" blocked={useAttachBlock()} label={strings.attachments.drop} onFiles={(files) => addFiles(draftId, files)}>{children}</DropTarget>;
}

import "../styles/quick.css";
import type { Conversation, ModelRef, PanelItem, Params } from "@newharness/protocol";
import { useEffect, useMemo, useState, type MouseEvent } from "react";
import { ResearchCards } from "../research/research-card.tsx";
import { PasswordDialog } from "../shell/confirm-dialog.tsx";
import { ConnectionBanner, Toasts } from "../shell/status.tsx";
import { attempt, call } from "../state/calls.ts";
import { conversations, updateConversation } from "../state/conversations.ts";
import { newChat, sendDraft, startChat } from "../state/drafts.ts";
import { loadFiles } from "../state/files.ts";
import { models } from "../state/models.ts";
import { open, openConversation, type OpenConversation } from "../state/open-conversation.ts";
import { loadPanel, panel } from "../state/panel.ts";
import { preferences } from "../state/preferences.ts";
import { openInWindow } from "../state/quick.ts";
import { go, parseRoute, route } from "../state/route.ts";
import { serverInfo, useFeature } from "../state/server-info.ts";
import { link } from "../state/session.ts";
import { useStore } from "../state/store.ts";
import { showToast } from "../state/toasts.ts";
import { endPanel, view } from "../state/view.ts";
import { strings } from "../strings.ts";
import { Button } from "../ui/button.tsx";
import { Loading, Notice } from "../ui/parts.tsx";
import type { ChatCommand } from "./chat-command.ts";
import { Composer } from "./composer.tsx";
import { runCommand } from "./context-meter.tsx";
import { ModelPicker } from "./controls.tsx";
import { DropArea, ModelTrouble, Said } from "./conversation-screen.tsx";
import { buildItems } from "./history.ts";
import { LinkGuard } from "./link-dialog.tsx";
import { defaultModel } from "./model-menu.tsx";
import { useNewChatChoice } from "./own-default.tsx";
import { PendingCards } from "./pending.tsx";
import { useFollowing } from "./use-following.ts";
import { useWebChoice, WebSwitch } from "./web-switch.tsx";

const words = strings.quick;
const none: PanelItem[] = [];

/** The small page: a message box, and after sending the reply. Everything else is in the window. */
export function QuickView() {
  const ready = useStore(link, (state) => state.ready);
  const known = useStore(serverInfo, (state) => state.info !== null);
  const id = useStore(route, (current) => (current.screen === "conversation" ? current.id : null));
  const side = useStore(view, (state) => state.panel);
  useEffect(() => {
    if (side === null) return;
    endPanel();
    showToast("info", words.onlyWindow, id === null ? undefined : { label: words.openInWindow, run: () => void openInWindow(id) });
  }, [side, id]);
  /** A link to another screen, which is not here. */
  const follow = (event: MouseEvent): void => {
    const address = event.target instanceof Element ? event.target.closest("a[href^='#/']")?.getAttribute("href") : null;
    if (!address) return;
    event.preventDefault();
    const next = parseRoute(address);
    if (next.screen === "conversation") void openInWindow(next.id);
    else showToast("info", words.elsewhere);
  };
  return (
    <main id="main" className="main quick" aria-label={words.title} onClickCapture={follow}>
      <ConnectionBanner />
      <Toasts />
      {!ready || !known ? <Loading label={strings.connection.connecting} /> : id === null ? <QuickNew /> : <QuickChat key={id} id={id} />}
      <PasswordDialog />
    </main>
  );
}

function QuickNew() {
  const { connections, roles } = useStore(models);
  const own = useStore(preferences, ({ settings }) => settings?.newChat);
  if (!connections || !roles || !own) return <Loading />;
  return <QuickForm main={defaultModel(connections, roles, own.model)} />;
}

function QuickForm({ main }: { main: ModelRef | null }) {
  const { model, effort, pickModel } = useNewChatChoice(main);
  const web = useWebChoice(false);
  const [starting, setStarting] = useState(false);
  const options: Params<"conversations.create"> = { kind: "chat", ...(model && { model }), effort, ...web.params };
  const send = async (): Promise<void> => {
    if (!model) return;
    setStarting(true);
    await startChat(options);
    setStarting(false);
  };
  return (
    <DropArea draftId={newChat}>
      <div className="quick-lead"><h1>{strings.chat.newLead}</h1></div>
      <div className="dock">
        {!main && <Notice tone="warn">{strings.chat.nothingAnswers}</Notice>}
        <ModelTrouble model={model} />
        <Composer
          draftId={newChat} incognito={false} newChat={options} blocked={starting ? strings.chat.sending : model ? null : strings.chat.noModel} onSend={() => void send()}
          beside={<WebSwitch on={web.on} model={model} research onSwitch={web.choose} />} controls={<ModelPicker selected={model} onSelect={pickModel} />}
        />
      </div>
    </DropArea>
  );
}

function QuickChat({ id }: { id: string }) {
  const opened = useStore(openConversation, (state) => (state.current?.id === id ? state.current : null));
  const conversation = useStore(conversations, (state) => state.byId[id] ?? null);
  useEffect(() => void open(id), [id]);
  if (opened?.status === "gone" || opened?.status === "failed") return <><QuickHead id={null} /><div className="screen-body"><Notice tone="error">{opened.status === "gone" ? strings.chat.gone : `${strings.chat.failed} ${opened.problem ?? ""}`}</Notice></div></>;
  if (!opened || !conversation || opened.status === "loading") return <><QuickHead id={id} /><Loading label={strings.chat.loading} /></>;
  return <LinkGuard opened={opened} conversation={conversation}><QuickReply opened={opened} conversation={conversation} /></LinkGuard>;
}

function QuickHead({ id }: { id: string | null }) {
  return (
    <header className="quick-head">
      <Button look="quiet" small icon="plus" onClick={() => go({ screen: "new" })}>{words.another}</Button>
      {id !== null && <Button small onClick={() => void openInWindow(id)}>{words.openInWindow}</Button>}
    </header>
  );
}

function QuickReply({ opened, conversation }: { opened: OpenConversation; conversation: Conversation }) {
  const { id, events, head, pending, context } = opened;
  const history = useMemo(() => buildItems(events, head), [events, head]);
  const { scroller, content, following, jump } = useFollowing();
  const hasPanel = useFeature("panel");
  const items = useStore(panel, (state) => (state.conversationId === id ? state.items : none));
  const online = useStore(link, ({ status }) => status === "open");
  useEffect(() => {
    if (!online) return;
    void loadFiles(id);
    if (hasPanel) void loadPanel(id);
  }, [online, hasPanel, id]);
  const command = (given: ChatCommand): void => {
    // It opens the list of what fills the model's window, which is not here.
    if (given.name === "context") showToast("info", words.onlyWindow, { label: words.openInWindow, run: () => void openInWindow(id) });
    else runCommand(id, given, jump, showToast);
  };
  const busy = conversation.activity !== "idle";
  const lastUser = history.findLast((item) => item.type === "user")?.event ?? null;
  const model = conversation.nextModel ?? context?.model ?? conversation.model;
  return (
    <DropArea draftId={id}>
      <QuickHead id={id} />
      <div className="transcript" ref={scroller} tabIndex={-1}>
        <div className="transcript-inner" ref={content}><Said opened={opened} conversation={conversation} history={history} items={items} isPlan={false} onRewind={null} /></div>
      </div>
      <div className="dock">
        {!following && <Button small icon="down" className="jump" onClick={jump}>{strings.chat.jump}</Button>}
        <PendingCards pending={pending} commands={conversation.commands} />
        <ResearchCards conversationId={id} asked={lastUser?.at ?? null} />
        <ModelTrouble model={model} />
        <Composer
          draftId={id} incognito={conversation.incognito} projectId={conversation.projectId} blocked={null} onSend={() => { jump(); void sendDraft(id); }} onCommand={command} onStop={busy ? () => void attempt(() => call("conversations.stop", { id })) : undefined}
          beside={<WebSwitch on={conversation.web === "on"} model={model} begun={lastUser !== null} research={!conversation.incognito} onSwitch={(web) => updateConversation({ id, web })} />}
          controls={<ModelPicker selected={model} onSelect={(ref) => void updateConversation({ id, model: ref })} />}
        />
      </div>
    </DropArea>
  );
}

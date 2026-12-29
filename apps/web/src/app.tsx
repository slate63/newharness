import { Component, useEffect, useRef, type MouseEvent, type ReactNode } from "react";
import { CheckPage } from "./address/check-page.tsx";
import { NewAgent } from "./agent/new-agent.tsx";
import { FactoryScreen } from "./factory/factory-screen.tsx";
import { OrderScreen } from "./factory/order-screen.tsx";
import { JobsScreen } from "./jobs/jobs-screen.tsx";
import { FileQuestion } from "./workspaces/file-actions.tsx";
import { WorkspacesScreen } from "./workspaces/workspaces-screen.tsx";
import { CommentBox } from "./comments/comment-box.tsx";
import { ConnectorsScreen } from "./connectors/connectors-screen.tsx";
import { ConversationScreen } from "./conversation/conversation-screen.tsx";
import { NewChat } from "./conversation/new-chat.tsx";
import { LibraryScreen } from "./library/library-screen.tsx";
import { PreviewScreen } from "./panel/preview-panel.tsx";
import { TerminalScreen } from "./panel/terminal-panel.tsx";
import { SidePanel } from "./panel/side-panel.tsx";
import { PullScreen } from "./pulls/pull-panel.tsx";
import { ReviewScreen } from "./reviews/review-panel.tsx";
import { StartReview } from "./reviews/start-review.tsx";
import { MemoryScreen } from "./memory/memory-screen.tsx";
import { ProjectScreen } from "./projects/project-screen.tsx";
import { entryOf } from "./settings/menu.ts";
import { SettingsFrame } from "./settings/settings-frame.tsx";
import { SettingsScreen } from "./settings/settings-screen.tsx";
import { PasswordDialog } from "./shell/confirm-dialog.tsx";
import { Sidebar } from "./shell/sidebar.tsx";
import { Announcer, ConnectionBanner, Toasts } from "./shell/status.tsx";
import { UpdateQuestion } from "./shell/update-question.tsx";
import { MustAddFactor } from "./signin/must-add-factor.tsx";
import { GatePage, SignInPage } from "./signin/sign-in.tsx";
import { SharedScreen } from "./shares/shared-screen.tsx";
import { ScanDialog } from "./skills/scan-dialog.tsx";
import { SkillsScreen } from "./skills/skills-screen.tsx";
import { conversations } from "./state/conversations.ts";
import { panel as itemPanel } from "./state/panel.ts";
import { useProject } from "./state/projects.ts";
import { route, routeAddress, type Route } from "./state/route.ts";
import { serverInfo } from "./state/server-info.ts";
import { link, session, start } from "./state/session.ts";
import { useStore } from "./state/store.ts";
import { countUnread, markTab } from "./state/tab-mark.ts";
import { setMenuOpen, view } from "./state/view.ts";
import { strings } from "./strings.ts";
import { Button } from "./ui/button.tsx";
import { useNarrow } from "./ui/narrow.ts";
import { Loading, Notice } from "./ui/parts.tsx";

declare module "react" {
  interface CSSProperties {
    "--panel-width"?: string;
  }
}

const reload = (): void => location.reload();

/** A failure while drawing must not leave an empty page. */
export class Guard extends Component<{ children: ReactNode }, { failed: boolean }> {
  override state = { failed: false };
  static getDerivedStateFromError(): { failed: boolean } {
    return { failed: true };
  }
  override render(): ReactNode {
    if (!this.state.failed) return this.props.children;
    return <GatePage title={strings.app}><Notice tone="error">{strings.errors.render}</Notice><Button look="primary" onClick={reload}>{strings.errors.reload}</Button></GatePage>;
  }
}

export function App() {
  const phase = useStore(session, (state) => state.phase);
  const token = useStore(route, (current) => (current.screen === "address-check" ? current.token : null));
  // Whoever opens the link of a check has no session at that address yet, and needs none.
  if (token !== null) return <CheckPage key={token} token={token} />;
  return (
    <>
      <Screen phase={phase} />
      {phase !== "signed-in" && <Toasts floating />}
      <Announcer />
    </>
  );
}

function Screen({ phase }: { phase: ReturnType<typeof session.get>["phase"] }) {
  switch (phase) {
    case "starting": return <main className="gate"><Loading /></main>;
    case "unreachable": return <GatePage title={strings.signIn.unreachableTitle}><p>{strings.signIn.unreachable}</p><Button look="primary" onClick={() => void start()}>{strings.retry}</Button></GatePage>;
    case "outdated": return <GatePage title={strings.signIn.outdatedTitle}><p>{strings.signIn.outdated}</p><Button look="primary" onClick={reload}>{strings.errors.reload}</Button></GatePage>;
    case "setup": return <SignInPage setup />;
    case "signed-out": return <SignInPage setup={false} />;
    case "signed-in": return <SignedIn />;
  }
}

/** Who the user is decides what they see first, so nothing else is asked for until that is known. */
function SignedIn() {
  const mustAdd = useStore(serverInfo, (state) => state.info?.mustAddSecondFactor ?? false);
  return mustAdd ? <><Toasts floating /><MustAddFactor /></> : <Shell />;
}

function Shell() {
  const ready = useStore(link, (state) => state.ready);
  const known = useStore(serverInfo, (state) => state.info !== null);
  const isNarrow = useNarrow();
  const { menuOpen, panel, panelWidth } = useStore(view);
  const current = useStore(route);
  // Beside the library it is the conversation of the item that is open there.
  const itemsOf = useStore(itemPanel, (state) => state.conversationId);
  const beside = current.screen === "conversation" ? current.id : current.screen === "library" ? itemsOf : null;
  const side = panel && beside !== null ? { kind: panel, id: beside } : null;
  const menu = useRef<HTMLElement>(null);
  const drawer = isNarrow && menuOpen;
  // A link to the screen that is already open changes no address, so it has to close the menu itself.
  const closeIfHere = ({ target }: MouseEvent): void => {
    if (target instanceof Element && target.closest("a")?.hash === location.hash) setMenuOpen(false);
  };
  usePageTitle();
  useEffect(() => setMenuOpen(false), [current]);
  useEffect(() => {
    if (!drawer) return;
    const before = document.activeElement;
    menu.current?.querySelector<HTMLElement>("button")?.focus();
    // What opened the menu is gone when a link in it led to another screen.
    return () => (before instanceof HTMLElement && before.isConnected ? before : document.getElementById("main"))?.focus();
  }, [drawer]);
  return (
    <div className={side ? "shell shell-panel" : "shell"} style={side && panelWidth !== null ? { "--panel-width": `${panelWidth}px` } : undefined}>
      <a className="skip" href="#main" onClick={(event) => { event.preventDefault(); document.getElementById("main")?.focus(); }}>{strings.skipToContent}</a>
      <aside ref={menu} className={menuOpen ? "sidebar sidebar-open" : "sidebar"} aria-label={strings.menu.label} onClick={closeIfHere} onKeyDown={(event) => drawer && event.key === "Escape" && setMenuOpen(false)}><Sidebar /></aside>
      {drawer && <div className="veil" onClick={() => setMenuOpen(false)} />}
      <main id="main" className="main" tabIndex={-1} inert={drawer || (isNarrow && side !== null)}>
        <ConnectionBanner />
        {!(isNarrow && side) && <Toasts />}
        {ready && known ? <FramedScreen route={current} /> : <Loading label={strings.connection.connecting} />}
      </main>
      {side && <SidePanel kind={side.kind} conversationId={side.id} sheet={isNarrow} inert={drawer} />}
      {/* Out here, because on a phone the page behind the side panel is inert. */}
      {current.screen === "conversation" && <CommentBox key={current.id} conversationId={current.id} />}
      <StartReview />
      <ScanDialog />
      <FileQuestion />
      <PasswordDialog />
    </div>
  );
}

/** Everything the settings menu leads to is shown beside that menu, whichever address opened it. */
function FramedScreen({ route: current }: { route: Route }) {
  const entry = entryOf(current);
  const screen = <RouteScreen route={current} />;
  return entry === undefined ? screen : <SettingsFrame entry={entry} address={routeAddress(current)}>{screen}</SettingsFrame>;
}

function RouteScreen({ route: current }: { route: Route }) {
  switch (current.screen) {
    case "new": return <><UpdateQuestion /><NewChat projectId={current.projectId ?? null} /></>;
    case "conversation": return <ConversationScreen id={current.id} eventId={current.eventId} />;
    case "project": return <ProjectScreen id={current.id} />;
    case "skills": return <SkillsScreen id={current.id} projectId={current.projectId ?? null} />;
    case "memory": return <MemoryScreen />;
    case "library": return <LibraryScreen />;
    case "shared": return <SharedScreen key={current.id} id={current.id} />;
    case "agent": return <NewAgent key={`${current.workspaceId} ${current.projectId}`} workspaceId={current.workspaceId ?? null} projectId={current.projectId ?? null} />;
    case "jobs": return <JobsScreen />;
    case "factory": return <FactoryScreen />;
    case "order": return <OrderScreen key={current.id} id={current.id} />;
    case "workspaces": return <WorkspacesScreen id={current.id} />;
    case "pull": return <PullScreen key={current.id} id={current.id} />;
    case "review": return <ReviewScreen key={current.id} id={current.id} />;
    case "preview": return <PreviewScreen key={current.id} id={current.id} />;
    case "terminal": return <TerminalScreen key={current.id} workspaceId={current.id} />;
    case "connectors": return <ConnectorsScreen id={current.id} />;
    // It is shown in place of all this.
    case "address-check": return null;
    case "settings": return <SettingsScreen section={current.section ?? "general"} />;
  }
}

function usePageTitle(): void {
  const current = useStore(route);
  const conversationTitle = useStore(conversations, ({ byId }) => (current.screen === "conversation" ? (byId[current.id]?.title ?? "") : ""));
  const project = useProject(current.screen === "project" ? current.id : null);
  const title = { new: "", conversation: conversationTitle, project: project?.name ?? "", skills: strings.skills.title, memory: strings.memory.title, library: strings.items.library.title, shared: strings.shares.title, agent: strings.agent.newTitle, workspaces: strings.workspaces.title, jobs: strings.jobs.screen, factory: strings.factory.title, order: strings.factory.order, pull: strings.pulls.page.list, review: strings.reviews.title, preview: strings.previews.title, terminal: strings.terminals.title, connectors: strings.connectors.title, settings: strings.settings.title, "address-check": "" }[current.screen];
  const waiting = useStore(conversations, ({ byId }) => Object.values(byId).some((conversation) => conversation.activity === "waiting"));
  const unread = useStore(conversations, ({ byId }) => countUnread(byId));
  const info = useStore(serverInfo, (state) => state.info);
  useEffect(() => {
    const name = title ? `${title} - ${strings.app}` : strings.app;
    markTab(waiting && info ? `(${strings.menu.activity.waiting}) ${name}` : name, unread);
  }, [title, waiting, info, unread]);
  // After signing out the tab says nothing of what was there.
  useEffect(() => () => markTab(strings.app, 0), []);
}

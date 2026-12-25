import type { PushedEvent } from "@newharness/protocol";
import { closeNotice, notify } from "../host.ts";
import { attempt } from "./calls.ts";
import { loadConversations } from "./conversations.ts";
import { loadModels } from "./models.ts";
import { clearBadge, comparePush } from "./push.ts";
import { leaveConversation, reopen } from "./open-conversation.ts";
import { loadPreferences, preferences, updatePreferences } from "./preferences.ts";
import { watchHiding } from "./item-edits.ts";
import { watchInstall } from "./install.ts";
import { pageUsed, reportPresence, watchPresence } from "./presence.ts";
import { followBack } from "./layers.ts";
import { followAddress, go, parseRoute, route, routeAddress } from "./route.ts";
import { loadFolders } from "./folders.ts";
import { isQuick, openInWindow, watchQuick } from "./quick.ts";
import { takeOpened, watchComputer } from "./this-computer.ts";
import { loadWorkspaces } from "./workspaces.ts";
import "./users.ts";
import { loadJobs } from "./jobs.ts";
import { loadConnectors } from "./connectors.ts";
import { loadComputers } from "./devices.ts";
import { loadProposals } from "./memory.ts";
import { loadProjects } from "./projects.ts";
import { loadSkills } from "./skills.ts";
import { loadWebStatus } from "./web.ts";
import { loadResearch } from "./research.ts";
import { refreshInfo } from "./info.ts";
import { client, onLeft, onOpened, onPushed, start } from "./session.ts";
import { takeShared, watchShared } from "./shared.ts";
import { playSound, unlockSound } from "./sound.ts";
import { dismissTagged, showToast } from "./toasts.ts";
import { strings } from "../strings.ts";

/** Saves the browser's time zone for a person who has none yet, so that the assistant knows which day it is for them. */
export async function keepTimeZone(): Promise<void> {
  const { timeZone } = new Intl.DateTimeFormat().resolvedOptions();
  if (preferences.get().settings?.timeZone !== null || !timeZone) return;
  // Nobody asked for this, so nobody is told when it fails: the server's own time zone goes on counting.
  await attempt(() => updatePreferences({ timeZone }), () => undefined);
}

/** Who this page showed last. A page that was away while somebody else signed in, such as a hidden window, must not show them what the one before was writing. */
let person: string | null = null;
onLeft(() => { person = null; });

/**
 * Asks for everything again. Who the user is comes first: while they still have to add a second factor,
 * the server refuses every other request.
 */
export async function catchUp(): Promise<void> {
  const info = await refreshInfo();
  if (person !== null && person !== info.user.id) return location.reload();
  person = info.user.id;
  if (info.mustAddSecondFactor) return;
  void takeShared(info.user.id);
  if (!isQuick()) void takeOpened(openConversation);
  reportPresence();
  reopen();
  const has = (feature: string, load: () => Promise<void>): void => {
    if (info.features.includes(feature)) void attempt(load);
  };
  void attempt(loadConversations);
  void attempt(async () => { await loadPreferences(); await keepTimeZone(); });
  void attempt(loadModels);
  // Nobody asked for this, so nobody is told when it fails. It is tried again at the next start.
  void attempt(comparePush, () => undefined);
  has("skills", loadSkills);
  has("projects", loadProjects);
  has("memory", loadProposals);
  has("connectors", loadConnectors);
  has("agent", loadWorkspaces);
  has("agent", loadFolders);
  has("devices", loadComputers);
  has("jobs", loadJobs);
  has("web", loadWebStatus);
  has("research", loadResearch);
}

/** Where a click on a notification leads. */
function openAt(address: string): void {
  pageUsed();
  if (!address.startsWith("#/")) return;
  const next = parseRoute(address);
  if (isQuick() && next.screen === "conversation") void openInWindow(next.id);
  else go(next);
}
const openConversation = (id: string): void => openAt(routeAddress({ screen: "conversation", id }));
/** The service worker took the click and brought this page to the front. */
function watchWorker(): void {
  if (!("serviceWorker" in navigator)) return;
  navigator.serviceWorker.addEventListener("message", ({ data }: MessageEvent<{ open?: unknown } | null>) => { if (typeof data?.open === "string") openAt(data.open); });
  navigator.serviceWorker.startMessages();
}

/** Shows what the server decided this page should tell: as a notification of the browser, or in the page where that is not wanted or not possible. */
function tell({ id, show, title, body, conversationId }: Extract<PushedEvent, { type: "notification" }>): void {
  const settings = preferences.get().settings;
  if (settings?.sound) void playSound();
  // A newer one of the same conversation takes the place of the older.
  const tag = conversationId ?? id;
  const address = conversationId === undefined ? "" : routeAddress({ screen: "conversation", id: conversationId });
  const open = (): void => openAt(address);
  if (show !== "toast" && settings?.notifications && notify(title, body, address, open, tag)) return;
  showToast("info", body ? `${title}: ${body}` : title, conversationId !== undefined ? { label: strings.open, run: open } : undefined, tag);
}
/** Without a conversation, everything this page told is taken back. */
function untell(conversationId?: string): void {
  closeNotice(conversationId);
  dismissTagged(conversationId);
}

/** A phone cuts the connection of a page that is hidden, and often does not say so. */
function watchReturn(): void {
  let hiddenAt: number | null = null;
  const hidden = (): void => { hiddenAt ??= Date.now(); };
  const shown = (): void => {
    if (document.visibilityState !== "visible") return;
    clearBadge();
    client.returned(hiddenAt === null ? 0 : Date.now() - hiddenAt);
    hiddenAt = null;
  };
  document.addEventListener("visibilitychange", () => (document.visibilityState === "hidden" ? hidden() : shown()));
  addEventListener("pagehide", hidden);
  addEventListener("pageshow", shown);
  addEventListener("online", shown);
  if (document.visibilityState === "visible") clearBadge();
}

/** Wires the state modules together. After every (re)connection everything is asked for again, so the page catches up. */
export function startInterface(): void {
  watchInstall();
  onOpened(() => void attempt(catchUp));
  onPushed((event) => {
    if (event.type === "notification") tell(event);
    if (event.type === "notification.gone") untell(event.conversationId);
  });
  // Titles of conversations are not for whoever sits at the page after the person signed out.
  onLeft(untell);
  watchPresence();
  for (const kind of ["click", "keydown"]) addEventListener(kind, () => { if (preferences.get().settings?.sound) unlockSound(); }, { capture: true });
  followAddress();
  watchWorker();
  // What is opened with the desktop app, and its folders, are for the page in its main window.
  if (!isQuick()) watchComputer(openConversation);
  watchShared();
  watchQuick();
  followBack();
  watchReturn();
  watchHiding();
  // Settings lie over the conversation, so it stays open behind them; a new chat replaces it.
  route.subscribe(() => route.get().screen === "new" && leaveConversation());
  void start();
}

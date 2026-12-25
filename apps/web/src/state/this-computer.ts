import { type ComputerState, desktop, type Opened } from "../desktop-bridge.ts";
import { strings } from "../strings.ts";
import { attempt } from "./calls.ts";
import { addFiles, changeDraft, draftOf, drafts, newChat } from "./drafts.ts";
import { go, route } from "./route.ts";
import { serverInfo } from "./server-info.ts";
import { onLeft, session } from "./session.ts";
import { sharedNotice } from "./shared.ts";
import { createStore, useStore } from "./store.ts";
import { showToast } from "./toasts.ts";
import { loadWorkspaces, workspaces } from "./workspaces.ts";

const words = strings.desktop;

/** What the desktop app says of the computer it runs on. In a browser nothing is known of it. */
const thisComputer = createStore<ComputerState>({ connected: false, folders: [] });

/** `open` hears which conversation was asked for by a click on a notification of the app. */
export function watchComputer(open: (conversationId: string) => void): void {
  const app = desktop();
  if (!app) return;
  app.onOpen(open);
  app.onState((state) => thisComputer.set(state));
  let isWaiting = false;
  const say = (): void => { if (isWaiting && ["signed-out", "setup"].includes(session.get().phase)) sharedNotice.set(words.opened.signIn); };
  app.onOpened(() => { isWaiting = true; say(); void takeOpened(open); });
  session.subscribe(() => { say(); if (session.get().phase === "signed-in") isWaiting = false; });
  addEventListener("keydown", () => { typedAt = performance.now(); }, { capture: true });
  // What still waits in the app was meant for the person who has just left. Nobody asked for this, so nobody is told when it fails.
  onLeft(() => { visit = {}; dropLinkText(); if (!isWrong) app.dropOpened().catch(() => undefined); });
  // Nobody asked for this, so nobody is told when it fails.
  void attempt(async () => thisComputer.set(await app.state()), () => undefined);
}

/** Whether a workspace is a folder of the computer that shows this page. */
export const useIsHere = (workspaceId: string): boolean => useStore(thisComputer, ({ folders }) => folders.some(({ id }) => id === workspaceId));

/** Lets the person choose and link a folder of this computer. Gives its workspace once the server knows it, or null. */
export async function chooseFolderHere(): Promise<string | null> {
  const chosen = await desktop()?.chooseFolder();
  if (!chosen) return null;
  await loadWorkspaces();
  if (workspaces.get().list?.some(({ id }) => id === chosen.workspaceId)) return chosen.workspaceId;
  showToast("info", words.linked);
  return null;
}
export const showFoldersHere = async (): Promise<void> => desktop()?.openFolders();

export const revealLabel = (): string => words.reveal[desktop()?.platform ?? "linux"];
export const revealFile = (workspaceId: string, path: string): Promise<unknown> => attempt(async () => {
  if ((await desktop()?.reveal(workspaceId, path)) === false) showToast("error", words.notRevealed);
});

/** A text that a link brought and that is not in the message box, because something of the person stands there. Only the last one is kept. */
export const linkText = createStore<{ text: string }>({ text: "" });
export const dropLinkText = (): void => linkText.set({ text: "" });
export function addLinkText(): void {
  const { text } = linkText.get();
  dropLinkText();
  if (text) changeDraft(newChat, (draft) => ({ ...draft, text: draft.text ? `${draft.text}\n${text}` : text, fromLink: true }));
}

/** Another one after each signing out, so that nothing that was on its way reaches the next person at this page. */
let visit = {};
let typedAt = -Infinity;
const justNow = 2000;
/** Whether the person is in the middle of something. A link, which any web page can call, then does not change what is before them. */
function isWriting(): boolean {
  if (performance.now() - typedAt < justNow || document.querySelector("dialog[open]")) return true;
  const at = document.activeElement;
  return at instanceof HTMLTextAreaElement || at instanceof HTMLInputElement ? at.value !== "" : at instanceof HTMLElement && at.isContentEditable;
}

/** `isWrong`: the app gave an answer that this page cannot use, as an older one does. It is not asked again until the page is loaded anew. */
let isTaking = false, isMore = false, isWrong = false;
/** Takes what was opened with the desktop app. The app keeps it until somebody is signed in, because until then nobody can say whose it is. */
export async function takeOpened(open: (conversationId: string) => void): Promise<void> {
  const app = desktop(), { info } = serverInfo.get();
  if (!app || isWrong || session.get().phase !== "signed-in" || !info || info.mustAddSecondFactor) return;
  isMore = isTaking;
  if (isTaking) return;
  isTaking = true;
  const now = visit;
  try {
    for (let next = await app.take(); next !== null && now === visit; next = await app.take()) show(next, open);
  } catch { isWrong = true; } finally { isTaking = false; }
  if (isMore) await takeOpened(open);
}

function show(opened: Opened, open: (conversationId: string) => void): void {
  const { files, notes, text: brought, chat, show: label } = words.opened;
  const toNew = (): void => { if (route.get().screen !== "new") go({ screen: "new" }); };
  const lead = (says: string, run: () => void): void => { if (isWriting()) showToast("info", says, { label, run }, undefined, 60); else run(); };
  switch (opened.kind) {
    case "file":
      toNew();
      addFiles(newChat, [opened.file]);
      return showToast("info", files);
    case "conversation": return lead(chat, () => open(opened.id));
    case "text":
      linkText.set({ text: opened.text });
      if (draftOf(drafts.get(), newChat).text === "") addLinkText();
      return route.get().screen === "new" ? undefined : lead(brought, toNew);
    case "note": return showToast("error", opened.name ? `${opened.name}: ${notes[opened.note]}` : notes[opened.note]);
  }
}

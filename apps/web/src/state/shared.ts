import { strings } from "../strings.ts";
import { dropShared, sharedMark, takeKept, waitsFor } from "../worker/share.ts";
import { addFiles, changeDraft, newChat } from "./drafts.ts";
import { isInstalled } from "./install.ts";
import { go } from "./route.ts";
import { onLeft, session } from "./session.ts";
import { createStore } from "./store.ts";
import { showToast } from "./toasts.ts";

/**
 * What another app shared with the installed one, on its way from the service worker into the message box of a new chat. Three things have to be true
 * before a person sees it: this page was opened by sharing and holds the mark; it is the installed app, because a page elsewhere can send the same to a tab
 * of the browser; and whoever is signed in was signed in here before it was shared.
 */

/** What the sign-in page says about it. */
export const sharedNotice = createStore<string | null>(null);
/** Who was signed in on this device last, by their id. It goes when they sign out. */
const personKey = "newharness.person";
let mark: string | null = null;
/** Another one after each signing out, so that what began before it does not go on after it. */
let visit = {};
let timer: ReturnType<typeof setTimeout> | undefined;

/** Storage may be forbidden. Then nobody is known here, and nothing shared is given to anyone. */
function lastPerson(): string | null {
  try { return localStorage.getItem(personKey); } catch { return null; }
}
function rememberPerson(id: string | null): void {
  try { if (id === null) localStorage.removeItem(personKey); else localStorage.setItem(personKey, id); } catch { /* See above. */ }
}
/** Only a safe address has a worker, and so something to take. */
const canShare = (): boolean => globalThis.isSecureContext && "serviceWorker" in navigator && "caches" in globalThis;
const drop = (id?: string): Promise<void> => dropShared(id).catch(() => undefined);

function tell(notice: string | null): void {
  clearTimeout(timer);
  sharedNotice.set(notice);
}
/** Without the mark in the address, loading the page again asks for nothing. */
function forgetMark(): void {
  mark = null;
  history.replaceState(history.state, "", location.pathname + location.hash);
}

/** Called once when the page starts. */
export function watchShared(): void {
  onLeft(() => {
    visit = {};
    rememberPerson(null);
    if (mark !== null) forgetMark();
    tell(null);
  });
  mark = new URLSearchParams(location.search).get(sharedMark);
  if (mark === null) return;
  if (!canShare() || !isInstalled()) {
    if (canShare()) void drop(mark);
    return forgetMark();
  }
  session.subscribe(() => { if (["signed-out", "setup"].includes(session.get().phase)) void waitForSignIn(); });
}

/** Nobody can say whose it is when nobody was signed in, and the next to sign in may be someone else. */
async function waitForSignIn(): Promise<void> {
  const id = mark;
  if (id === null || sharedNotice.get() !== null) return;
  if (lastPerson() === null) {
    forgetMark();
    tell(strings.attachments.shared.nobody);
    return drop(id);
  }
  const left = await waitsFor(id, Date.now()).catch(() => 0);
  if (mark !== id) return;
  if (left > 0) {
    tell(strings.attachments.shared.signIn);
    timer = setTimeout(() => { void drop(id); tell(strings.attachments.shared.gone); }, left);
  } else tell(strings.attachments.shared.gone);
}

/** Puts what was shared into a new chat, where the person sees it before anything is sent. Called whenever it is known who is signed in. */
export async function takeShared(person: string): Promise<void> {
  if (!canShare()) return;
  const now = visit;
  const id = mark;
  if (id !== null) forgetMark();
  tell(null);
  if (lastPerson() !== person) {
    // In this order, so that another window of the same person finds nothing of the one before.
    await drop();
    if (now === visit) rememberPerson(person);
    return;
  }
  if (id === null) return;
  const taken = await takeKept(id, Date.now()).catch(() => null);
  // Whoever signed out meanwhile leaves nothing behind for the next one at this page.
  if (now !== visit) return;
  const words = strings.attachments.shared;
  if (taken === null) return showToast("error", words.gone);
  if (taken === "too-much") return showToast("error", words.tooMuch);
  go({ screen: "new" });
  if (taken.files.length) addFiles(newChat, taken.files);
  if (taken.link) changeDraft(newChat, (draft) => ({ ...draft, text: draft.text ? `${draft.text}\n${taken.link}` : taken.link }));
  if (taken.files.length || taken.link) showToast("info", words.here);
}

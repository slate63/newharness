import { applyChanges } from "@newharness/documents";
import type { PanelItem } from "@newharness/protocol";
import type { EditorHandle } from "../editor/text-editor.tsx";
import { createSaver, type Draft, type Newest, type Saver, type SaveState } from "../panel/save-item.ts";
import { RequestError } from "../protocol-client.ts";
import { strings } from "../strings.ts";
import { copyText } from "../ui/parts.tsx";
import { call } from "./calls.ts";
import { conversations } from "./conversations.ts";
import { serverInfo } from "./server-info.ts";
import { link, onLeft, onPushed, onSignedOut, session } from "./session.ts";
import { createStore } from "./store.ts";
import { dismissToast, showToast, toasts } from "./toasts.ts";

/**
 * Items whose text is being edited on this page. An edit outlives its editor until everything is saved, so closing the panel,
 * going to another chat or losing the connection loses nothing. What only this page knows is also kept for after a reload.
 */
const words = strings.items.edit;
export const longestEdited = 1_000_000;
/** The server closes a connection that sends more than 4 MB at once. */
const mostAtOnce = 3_900_000;

export type ItemEdit = { item: PanelItem; state: SaveState };
/** By the item's id. */
export const itemEdits = createStore<Record<string, ItemEdit>>({});

type Held = { saver: Saver; editor: { current: EditorHandle | null }; isOpen: boolean; isIncognito: boolean; /** What was said after the editor was closed. */ told: { id: number; status: SaveState["status"] } | null };
const held = new Map<string, Held>();
const titleOf = (title: string): string => title || strings.panel.untitled;
const newestHash = (item: PanelItem): string => item.versions.at(-1)?.hash ?? "";

export const textOf = (id: string): string => held.get(id)?.saver.text() ?? "";
export const editorOf = (id: string): Held["editor"] | undefined => held.get(id)?.editor;
/** Whether somebody is writing in the panel now. Then nothing else takes its place by itself. The grid of a sheet is open whenever the sheet is shown, so there it takes the focus as well. */
export const isWriting = (): boolean => [...held].some(([id, { isOpen, saver }]) => isOpen && (itemEdits.get()[id]?.item.type !== "sheet" || saver.isUnsaved() || document.activeElement?.closest(".item-editor") != null));
const isUnsaved = (id: string): boolean => held.get(id)?.saver.isUnsaved() ?? false;

function drop(id: string): void {
  const edit = held.get(id);
  if (!edit) return;
  edit.saver.stop();
  if (edit.told) dismissToast(edit.told.id);
  held.delete(id);
  itemEdits.set(({ [id]: _gone, ...others }) => others);
  guardPage();
}
/** The item is deleted on purpose, and what was written in it too. */
export function forgetEdit(id: string): void {
  drop(id);
  dropDraft(id);
}

function begin(item: PanelItem, base: { text: string; hash: string }, text?: string): void {
  const { id, conversationId } = item;
  if (held.has(id)) return;
  const isIncognito = conversations.get().byId[conversationId]?.incognito ?? false;
  const saver = createSaver(base, {
    async send(baseHash, change) {
      if (new Blob([JSON.stringify(change)]).size > mostAtOnce) throw new RequestError("invalid", words.tooMuch);
      // It may have left its chat for the library since.
      return newestHash(await call("panel.save", { conversationId: itemEdits.get()[id]?.item.conversationId ?? conversationId, id, baseHash, changes: [change] }));
    },
    load: () => loadNewest(itemEdits.get()[id]?.item ?? item),
    hold: (draft) => { if (draft === null) dropDraft(id); else if (!isIncognito) keepDraft(itemEdits.get()[id]?.item ?? item, draft); },
    changed(changes) {
      const edit = held.get(id);
      if (!edit) return;
      if (changes.length) edit.editor.current?.apply(changes);
      itemEdits.set((all) => (all[id] ? { ...all, [id]: { ...all[id], state: edit.saver.state() } } : all));
      guardPage();
      tellAfterClosing(id);
    },
  }, text);
  held.set(id, { saver, editor: { current: null }, isOpen: false, isIncognito, told: null });
  itemEdits.set((all) => ({ ...all, [id]: { item, state: saver.state() } }));
  guardPage();
}

async function loadNewest(item: PanelItem): Promise<Newest> {
  const { conversationId, id } = item;
  const { content, hash } = await call("panel.content", { conversationId, id });
  const makerIn = (each: PanelItem | undefined) => each?.versions.find((version) => version.hash === hash)?.by;
  const by = makerIn(item) ?? makerIn((await call("panel.list", { conversationId })).find((each) => each.id === id)) ?? "model";
  return { text: content, hash, by };
}

/** Whether a text is too long for the editor. Its size counts bytes, of which a character can take several. */
export async function isTooLong({ conversationId, id, bytes }: PanelItem): Promise<boolean> {
  return bytes > longestEdited && (await call("panel.content", { conversationId, id })).content.length > longestEdited;
}
/** Gets the newest text ready for an editor. Text of this item that is not saved yet goes on where it was. */
export async function startEdit(item: PanelItem): Promise<void> {
  if (held.has(item.id)) return;
  const { content, hash } = await call("panel.content", { conversationId: item.conversationId, id: item.id });
  if (content.length > longestEdited) throw new RequestError("invalid", words.tooLong);
  begin(item, { text: content, hash });
}
/** Goes on with the text from before a reload. The saver brings it together with what has changed since. */
export function continueDraft(item: PanelItem): void {
  const draft = draftOf(item.id);
  if (!draft) return;
  begin(item, { text: applyChanges(draft.text, draft.back ? [draft.back] : []), hash: draft.hash }, draft.text);
  void held.get(item.id)?.saver.flush();
}

export function openEditor(id: string): void {
  const edit = held.get(id);
  if (!edit) return;
  edit.isOpen = true;
  if (edit.told) dismissToast(edit.told.id);
  edit.told = null;
}
/** Saves what is left. If that does not work, the person is told, wherever they are by then. */
export function leaveEditor(id: string): void {
  const edit = held.get(id);
  if (!edit) return;
  edit.isOpen = false;
  void edit.saver.flush().then(() => tellAfterClosing(id));
}

let openItemIn: (conversationId: string, id: string) => void = () => undefined;
/** Set by the panel, which knows how to get to an item. */
export const onOpenItem = (open: typeof openItemIn): void => { openItemIn = open; };

function tellAfterClosing(id: string): void {
  const edit = held.get(id);
  const shown = itemEdits.get()[id];
  if (!edit || !shown || edit.isOpen || session.get().phase !== "signed-in") return;
  const { status, problem } = edit.saver.state();
  if (status === "saving" || edit.told?.status === status) return;
  if (edit.told) dismissToast(edit.told.id);
  edit.told = null;
  const title = titleOf(shown.item.title);
  if (status === "saved") return drop(id);
  if (status === "gone") {
    const text = edit.saver.text();
    const isLost = isUnsaved(id);
    forgetEdit(id);
    if (isLost) offerCopy(title, text);
    return;
  }
  showToast("error", status === "offline" ? words.leftOffline(title) : words.leftRefused(title, problem), { label: strings.open, run: () => openItemIn(shown.item.conversationId, id) });
  edit.told = { id: toasts.get().list.at(-1)!.id, status };
}
const offerCopy = (title: string, text: string): void => showToast("error", words.leftDeleted(title), { label: words.copyText, run: () => void copyText(text) });

/** Saves at once, for what is about to use the text. Throws with the reason when it cannot be saved. */
export async function saveNow(id: string): Promise<void> {
  const edit = held.get(id);
  if (!edit) return;
  await edit.saver.flush();
  const { status, problem } = edit.saver.state();
  if (status === "offline") throw new RequestError("disconnected", "");
  if (status === "refused") throw new RequestError("refused", words.notSaved(problem));
  if (status === "gone") throw new RequestError("not-found", words.deleted);
}
export const retrySave = (id: string): Promise<void> => held.get(id)?.saver.look() ?? Promise.resolve();
export const flushEdit = (id: string): void => void held.get(id)?.saver.flush();
export const clashSeen = (id: string): void => held.get(id)?.saver.clashSeen();
export const changeEdit = (id: string, changes: Parameters<Saver["change"]>[0]): void => held.get(id)?.saver.change(changes);

/** Tries to save everything, and names what could not be. */
export async function unsavedTitles(): Promise<string[]> {
  await Promise.all([...held.values()].map(({ saver }) => saver.flush()));
  const open = [...held.keys()].filter(isUnsaved);
  return [...open.map((id) => itemEdits.get()[id]?.item.title ?? ""), ...allDrafts().filter(({ id }) => !held.has(id)).map(({ title }) => title)].map(titleOf);
}

// Drafts for after a reload. They stand in this tab's own storage, which ends with the tab.

const prefix = "item-draft:";
export type KeptDraft = Draft & { id: string; user: string; conversationId: string; title: string };

function keepDraft({ id, conversationId, title }: PanelItem, draft: Draft): void {
  const kept: KeptDraft = { ...draft, id, conversationId, title, user };
  try {
    sessionStorage.setItem(prefix + id, JSON.stringify(kept));
  } catch {
    // Storage may be full or switched off. The page then still asks before it is closed.
  }
}
export function dropDraft(id: string): void {
  try { sessionStorage.removeItem(prefix + id); } catch { /* Without storage there is no draft. */ }
}
function allDrafts(): KeptDraft[] {
  try {
    const keys = Array.from({ length: sessionStorage.length }, (_unused, index) => sessionStorage.key(index)).filter((key) => key?.startsWith(prefix));
    return keys.flatMap((key) => {
      const draft = readDraft(sessionStorage.getItem(key!));
      return draft ? [draft] : [];
    });
  } catch { return []; }
}
function readDraft(stored: string | null): KeptDraft | null {
  try {
    const draft = JSON.parse(stored ?? "null") as KeptDraft | null;
    if (typeof draft?.text !== "string" || typeof draft.hash !== "string") return null;
    applyChanges(draft.text, draft.back ? [draft.back] : []);
    return draft;
  } catch { return null; }
}
/** Text of an item from before a reload that nobody has decided about. */
export const draftOf = (id: string): KeptDraft | null => (held.has(id) ? null : (allDrafts().find((draft) => draft.id === id) ?? null));

/** The item of a chat that has unsaved text. For items that are gone the text is offered to copy. */
export function unsavedIn(conversationId: string, items: PanelItem[]): string | null {
  const isThere = (id: string): boolean => items.some((item) => item.id === id);
  const drafts = allDrafts().filter((draft) => draft.conversationId === conversationId && !held.has(draft.id));
  for (const { id, title, text } of drafts) {
    if (isThere(id)) continue;
    dropDraft(id);
    offerCopy(titleOf(title), text);
  }
  const edits = Object.values(itemEdits.get()).filter(({ item }) => item.conversationId === conversationId && isUnsaved(item.id)).map(({ item }) => item.id);
  return [...edits, ...drafts.map(({ id }) => id)].find(isThere) ?? null;
}

// What happens around the edits.

/** Whose edits these are. Another person who signs in here gets nothing of them. */
let user = "";
onSignedOut(() => {
  for (const id of [...held.keys(), ...allDrafts().map((draft) => draft.id)]) forgetEdit(id);
});
/** A session can end without the person. What they wrote waits for them, and the page around it says no title to whoever sits there. */
let waitingToast: number | null = null;
onLeft(() => {
  for (const edit of held.values()) {
    if (edit.told) dismissToast(edit.told.id);
    edit.told = null;
  }
  if (![...held.keys()].some(isUnsaved)) return;
  showToast("error", words.leftSignedOut);
  waitingToast = toasts.get().list.at(-1)!.id;
});
let lastInfo = serverInfo.get().info;
serverInfo.subscribe(() => {
  const { info } = serverInfo.get();
  if (!info || info === lastInfo) return;
  lastInfo = info;
  if (waitingToast !== null) dismissToast(waitingToast);
  waitingToast = null;
  if (user !== info.user.id) {
    for (const id of held.keys()) forgetEdit(id);
    for (const draft of allDrafts()) if (draft.user !== info.user.id) dropDraft(draft.id);
    user = info.user.id;
  }
  // It is asked for after each connection, so this is also the moment to save what had to wait.
  if (link.get().status === "open") for (const { saver } of held.values()) void saver.look();
});

onPushed((event) => {
  if (event.type === "panel.changed") {
    const { item } = event;
    if (!held.has(item.id)) return;
    itemEdits.set((all) => (all[item.id] ? { ...all, [item.id]: { ...all[item.id]!, item } } : all));
    held.get(item.id)?.saver.news(newestHash(item));
  }
  // The next look finds that the item is gone.
  if (event.type === "panel.deleted") void held.get(event.id)?.saver.look();
  if (event.type === "conversation.deleted") for (const [id, { isIncognito }] of held) if (isIncognito && itemEdits.get()[id]?.item.conversationId === event.id) forgetEdit(id);
});

const askBeforeClosing = (event: BeforeUnloadEvent): void => event.preventDefault();
/** The browser asks before the page is closed, for as long as something is not saved. */
function guardPage(): void {
  if ([...held.keys()].some(isUnsaved)) addEventListener("beforeunload", askBeforeClosing);
  else removeEventListener("beforeunload", askBeforeClosing);
}
/** A phone may end a hidden page without another word. */
export function watchHiding(): void {
  document.addEventListener("visibilitychange", () => { if (document.visibilityState === "hidden") for (const { saver } of held.values()) void saver.flush(); });
}

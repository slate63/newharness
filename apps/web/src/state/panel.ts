import type { PanelItem } from "@newharness/protocol";
import { afterChange, type PanelState, putItem, withoutItem } from "../panel/after-change.ts";
import { attempt, call } from "./calls.ts";
import { conversations } from "./conversations.ts";
import { forgetEdit, isWriting, onOpenItem, unsavedIn } from "./item-edits.ts";
import { go, route } from "./route.ts";
import { onLeft, onPushed } from "./session.ts";
import { createStore } from "./store.ts";
import { closePanel, showPanel, view } from "./view.ts";
import { hasUnsavedFile } from "./workfiles.ts";

const empty: PanelState = { conversationId: null, items: [], shown: null, version: null };
export const panel = createStore<PanelState>(empty);
onLeft(() => panel.set(empty));

/** An item that was made in the open conversation before its panel was there. */
let early: PanelItem | null = null;
/** Whether a new item may open by itself. */
const mayOpen = (): boolean => matchMedia("(min-width: 801px)").matches && !isWriting() && !hasUnsavedFile();

onPushed((event) => {
  // The items that were kept have left the chat by now.
  if (event.type === "conversation.deleted" && route.get().screen === "library") panel.set((state) => (state.conversationId === event.id ? { ...state, items: [] } : state));
  if (event.type === "panel.deleted") panel.set((state) => withoutItem(state, event.conversationId, event.id));
  if (event.type !== "panel.changed") return;
  const before = panel.get(), here = route.get();
  // Beside the library one item is shown, which can lose its chat meanwhile. Nothing else takes its place.
  if (here.screen === "library") return panel.set((state) => (state.items.some(({ id }) => id === event.item.id) ? afterChange({ ...state, conversationId: event.item.conversationId }, event.item, false) : state));
  if (before.conversationId !== event.item.conversationId && here.screen === "conversation" && here.id === event.item.conversationId) early = event.item;
  // While another kind of panel or none is open, the last item is not being looked at.
  const state = view.get().panel === "items" ? before : { ...before, shown: null };
  const after = afterChange(state, event.item, mayOpen());
  panel.set(after);
  if (after.shown !== null && after.shown !== state.shown) showPanel("items");
});

/** The item to open once its conversation is there. */
let next: string | null = null;
/** Shows an item, whichever conversation it is in. One that is in none of those listed is in the library. */
export function goToItem(conversationId: string, id: string): void {
  const here = route.get();
  if (here.screen === "conversation" && here.id === conversationId && panel.get().conversationId === conversationId) return openItem(id, null);
  if (!conversations.get().byId[conversationId]) return go({ screen: "library", id });
  next = id;
  go({ screen: "conversation", id: conversationId });
}
onOpenItem(goToItem);

export async function loadPanel(conversationId: string): Promise<void> {
  const isNew = panel.get().conversationId !== conversationId;
  if (isNew) panel.set({ ...empty, conversationId });
  const missed = early?.conversationId === conversationId ? early.id : null;
  early = null;
  await attempt(async () => {
    const items = await call("panel.list", { conversationId });
    if (panel.get().conversationId !== conversationId) return;
    panel.set((state) => ({ ...state, items }));
    // Text that is not saved must not wait unseen until somebody happens to open its item.
    const wanted = items.find(({ id }) => id === next)?.id ?? (isNew ? unsavedIn(conversationId, items) : null) ?? (missed !== null && mayOpen() && items.some(({ id }) => id === missed) ? missed : null);
    next = null;
    if (wanted !== null) openItem(wanted, null);
  });
}

export function openItem(id: string, version: number | null): void {
  panel.set((state) => {
    const newest = state.items.find((item) => item.id === id)?.versions.at(-1)?.number;
    return { ...state, shown: id, version: version === newest ? null : version };
  });
  showPanel("items");
}
/** Beside the library, where the other items of its chat are not offered. */
export function showAlone(item: PanelItem): void {
  panel.set(({ shown, version }) => ({ conversationId: item.conversationId, items: [item], shown: item.id, version: shown === item.id ? version : null }));
  showPanel("items");
}
export function leaveItems(): void {
  closePanel();
  panel.set(empty);
}
export const showVersion = (version: number | null): void => panel.set((state) => ({ ...state, version }));

export async function restoreVersion(conversationId: string, id: string, version: number): Promise<void> {
  const item = await call("panel.restore", { conversationId, id, version });
  panel.set((state) => ({ ...state, items: putItem(state.items, item), version: null }));
}

/** Deletes an item with all its versions, and closes the panel if it was shown there. */
export async function deleteItem({ conversationId, id }: PanelItem): Promise<void> {
  await call("panel.delete", { conversationId, id });
  forgetEdit(id);
  const wasShown = panel.get().shown === id;
  panel.set((state) => withoutItem(state, conversationId, id));
  if (wasShown && view.get().panel === "items") closePanel();
}

import type { PanelItem } from "@newharness/protocol";
import { afterChange, type PanelState, putItem, withoutItem } from "../panel/after-change.ts";
import { attempt, call } from "./calls.ts";
import { forgetEdit, isWriting, onOpenItem, unsavedIn } from "./item-edits.ts";
import { go, route } from "./route.ts";
import { onLeft, onPushed } from "./session.ts";
import { createStore } from "./store.ts";
import { closePanel, showPanel, view } from "./view.ts";

const empty: PanelState = { conversationId: null, items: [], shown: null, version: null };
export const panel = createStore<PanelState>(empty);
onLeft(() => panel.set(empty));

/** An item that was made in the open conversation before its panel was there. */
let early: PanelItem | null = null;
/** Whether a new item may open by itself. */
const mayOpen = (): boolean => matchMedia("(min-width: 801px)").matches && !isWriting();

onPushed((event) => {
  if (event.type === "panel.deleted") panel.set((state) => withoutItem(state, event.conversationId, event.id));
  if (event.type !== "panel.changed") return;
  const before = panel.get(), here = route.get();
  if (before.conversationId !== event.item.conversationId && here.screen === "conversation" && here.id === event.item.conversationId) early = event.item;
  // While another kind of panel or none is open, the last item is not being looked at.
  const state = view.get().panel === "items" ? before : { ...before, shown: null };
  const after = afterChange(state, event.item, mayOpen());
  panel.set(after);
  if (after.shown !== null && after.shown !== state.shown) showPanel("items");
});

/** The item to open once its conversation is there. */
let next: string | null = null;
/** Shows an item, whichever conversation it is in. */
export function goToItem(conversationId: string, id: string): void {
  const here = route.get();
  if (here.screen === "conversation" && here.id === conversationId && panel.get().conversationId === conversationId) return openItem(id, null);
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

import type { PanelItem } from "@newharness/protocol";

/** What the model made in the open conversation. `shown` is the item in the panel; `version` is null for the newest. */
export type PanelState = { conversationId: string | null; items: PanelItem[]; shown: string | null; version: number | null };

/** Replaces an item by id, or adds it at the end. */
export const putItem = (items: PanelItem[], item: PanelItem): PanelItem[] => (items.some((each) => each.id === item.id) ? items.map((each) => (each.id === item.id ? item : each)) : [...items, item]);

/** Without a deleted item. One that is being looked at stays chosen, so that the panel can say it is gone. */
export const withoutItem = (state: PanelState, conversationId: string, id: string): PanelState => (state.conversationId === conversationId ? { ...state, items: state.items.filter((each) => each.id !== id) } : state);

/** A new item opens by itself where there is room beside the conversation. A visible item follows its newest version. */
export function afterChange(state: PanelState, item: PanelItem, mayOpen: boolean): PanelState {
  if (item.conversationId !== state.conversationId) return state;
  const known = state.items.find((each) => each.id === item.id);
  const items = putItem(state.items, item);
  if (!known && mayOpen) return { ...state, items, shown: item.id, version: null };
  // Their count stays the same once the oldest ones go.
  const newest = ({ versions }: PanelItem) => versions.at(-1)?.number ?? 0;
  const grew = known !== undefined && newest(item) > newest(known);
  return { ...state, items, version: state.shown === item.id && grew ? null : state.version };
}

import type { PanelItem } from "@newharness/protocol";

/** What the model made in the open conversation. `shown` is the item in the panel; `version` is null for the newest. */
export type PanelState = { conversationId: string | null; items: PanelItem[]; shown: string | null; version: number | null };

/** Replaces an item by id, or adds it at the end. */
export const putItem = (items: PanelItem[], item: PanelItem): PanelItem[] => (items.some((each) => each.id === item.id) ? items.map((each) => (each.id === item.id ? item : each)) : [...items, item]);

/** A new item opens by itself where there is room beside the conversation. A visible item follows its newest version. */
export function afterChange(state: PanelState, item: PanelItem, mayOpen: boolean): PanelState {
  if (item.conversationId !== state.conversationId) return state;
  const known = state.items.find((each) => each.id === item.id);
  const items = putItem(state.items, item);
  if (!known && mayOpen) return { ...state, items, shown: item.id, version: null };
  const grew = known !== undefined && item.versions.length > known.versions.length;
  return { ...state, items, version: state.shown === item.id && grew ? null : state.version };
}

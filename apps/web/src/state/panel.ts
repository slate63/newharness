import { afterChange, putItem, type PanelState } from "../panel/after-change.ts";
import { attempt, call } from "./calls.ts";
import { onLeft, onPushed } from "./session.ts";
import { createStore } from "./store.ts";
import { showPanel, view } from "./view.ts";

const empty: PanelState = { conversationId: null, items: [], shown: null, version: null };
export const panel = createStore<PanelState>(empty);
onLeft(() => panel.set(empty));

onPushed((event) => {
  if (event.type !== "panel.changed") return;
  const before = panel.get();
  // While another kind of panel or none is open, the last item is not being looked at.
  const state = view.get().panel === "items" ? before : { ...before, shown: null };
  const after = afterChange(state, event.item, matchMedia("(min-width: 801px)").matches);
  panel.set(after);
  if (after.shown !== null && after.shown !== state.shown) showPanel("items");
});

export async function loadPanel(conversationId: string): Promise<void> {
  if (panel.get().conversationId !== conversationId) panel.set({ ...empty, conversationId });
  await attempt(async () => {
    const items = await call("panel.list", { conversationId });
    panel.set((state) => (state.conversationId === conversationId ? { ...state, items } : state));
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

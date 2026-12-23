import { createStore } from "./store.ts";

/** What is open around the conversation: the drawer on narrow screens, and the panel beside the conversation. */
export type PanelKind = "performance" | "items" | "changes" | "files";
export const view = createStore<{ menuOpen: boolean; panel: PanelKind | null; panelWidth: number | null }>({ menuOpen: false, panel: null, panelWidth: readWidth() });

export const setMenuOpen = (menuOpen: boolean): void => view.set((state) => ({ ...state, menuOpen }));

let opener: Element | null = null;
export function showPanel(panel: PanelKind): void {
  if (view.get().panel === null) opener = document.activeElement;
  view.set((state) => ({ ...state, panel }));
}
/** The focus goes back to what opened the panel, unless it has moved on to something outside the panel. */
export function closePanel(): void {
  const inside = document.activeElement?.closest(".panel") !== null || document.activeElement === document.body;
  view.set((state) => ({ ...state, panel: null }));
  if (inside && opener instanceof HTMLElement && opener.isConnected) opener.focus({ preventScroll: true });
  opener = null;
}

const widthKey = "newharness.panel-width";
function readWidth(): number | null {
  try {
    return Number(localStorage.getItem(widthKey)) || null;
  } catch {
    return null;
  }
}
/** Null goes back to the usual width. */
export function setPanelWidth(panelWidth: number | null): void {
  view.set((state) => ({ ...state, panelWidth }));
  try {
    if (panelWidth === null) localStorage.removeItem(widthKey);
    else localStorage.setItem(widthKey, String(panelWidth));
  } catch {
    // Storage may be switched off; the width then lasts until the page is reloaded.
  }
}

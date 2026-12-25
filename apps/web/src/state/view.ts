import { openLayer } from "./layers.ts";
import { askToLeave, whenLeft } from "./leaving.ts";
import { createStore } from "./store.ts";

/** What is open around the conversation: the drawer on narrow screens, and the panel beside the conversation. `files` are those the conversation made, `workspace` those of its workspace, `pull` a pull request of that. */
export type PanelKind = "performance" | "items" | "changes" | "files" | "workspace" | "pull" | "review" | "preview" | "terminal";
export const view = createStore<{ menuOpen: boolean; panel: PanelKind | null; panelWidth: number | null }>({ menuOpen: false, panel: null, panelWidth: readWidth() });

/** Each says that its layer was closed. Null while it is closed. */
let menuLayer: (() => void) | null = null;
let panelLayer: (() => void) | null = null;

export function setMenuOpen(menuOpen: boolean): void {
  if (menuOpen) menuLayer ??= openLayer(() => setMenuOpen(false));
  else {
    menuLayer?.();
    menuLayer = null;
  }
  view.set((state) => ({ ...state, menuOpen }));
}

let opener: Element | null = null;
export function showPanel(panel: PanelKind): void {
  const before = view.get().panel;
  if (before === null) opener = document.activeElement;
  whenLeft(before === null || before === panel ? null : askToLeave("panel"), () => {
    panelLayer ??= openLayer(closePanel);
    view.set((state) => ({ ...state, panel }));
  });
}
export const closePanel = (): void => whenLeft(askToLeave("panel"), endPanel);
/** Closes the panel without a question, for when its conversation is gone from the screen. The focus goes back to what opened the panel, unless it has moved on to something outside the panel. */
export function endPanel(): void {
  const inside = document.activeElement?.closest(".panel") !== null || document.activeElement === document.body;
  panelLayer?.();
  panelLayer = null;
  view.set((state) => ({ ...state, panel: null }));
  const target = opener;
  opener = null;
  if (!inside || !(target instanceof HTMLElement) || !target.isConnected) return;
  target.focus({ preventScroll: true });
  // On a phone the page behind the panel takes no focus until it is drawn without the panel.
  if (document.activeElement !== target) setTimeout(() => { if (document.activeElement === document.body) target.focus({ preventScroll: true }); });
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

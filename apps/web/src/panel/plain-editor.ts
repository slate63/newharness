import { createStore, useStore } from "../state/store.ts";

/** Whether this browser uses a plain text field in place of the editor. */
const key = "newharness.plain-editor";
function read(): boolean {
  try { return localStorage.getItem(key) === "yes"; } catch { return false; }
}
const choice = createStore({ isPlain: read() });
export const usePlainEditor = (): boolean => useStore(choice, ({ isPlain }) => isPlain);

export function setPlainEditor(isPlain: boolean): void {
  choice.set({ isPlain });
  try {
    if (isPlain) localStorage.setItem(key, "yes");
    else localStorage.removeItem(key);
  } catch {
    // Storage may be switched off; the choice then lasts until the page is reloaded.
  }
}

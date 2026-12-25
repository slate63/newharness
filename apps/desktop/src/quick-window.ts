import { app, type BrowserWindow, globalShortcut, nativeTheme, type Session } from "electron";
import type { PageBridge } from "./page-bridge.ts";
import { bringForward, makePageWindow, openPage } from "./page-window.ts";
import { type Keys, nameKeys, readKeys } from "./quick-keys.ts";
import type { Origins } from "./session-rules.ts";
import type { AppStorage } from "./storage.ts";
import { strings } from "./strings/en.ts";
import { showKey } from "./windows/open.ts";
import type { KeyFacts } from "./windows/shapes.ts";

/** Where the server's page shows only a message box and the reply. */
const address = "/?view=quick";
type Around = { own: Session; origins: Origins; main: BrowserWindow; bridge: PageBridge };

/**
 * The small window. It shows the server's page, so it is held by the same rules as the main one. It is never above all others, because a question of
 * the app must stay in front of it.
 */
class QuickWindow {
  readonly #around: Around;
  #window: BrowserWindow | undefined;
  #isEnding = false;

  constructor(around: Around) {
    this.#around = around;
    app.on("before-quit", () => { this.#isEnding = true; });
  }

  show(): void {
    // Somebody is still here, for example because they chose to stay when the app was about to end.
    this.#isEnding = false;
    this.#window ??= this.#make();
    this.#window.show();
    this.#window.focus();
  }
  end(): void { this.#window?.destroy(); }

  #make(): BrowserWindow {
    const { own, origins, main, bridge } = this.#around;
    const window = makePageWindow(own, origins, {
      path: address, holdsWork: false,
      // There is nothing to show. The main window says what is wrong and asks for another address, and the next press begins anew.
      onLost: () => {
        const isSeen = window.isVisible();
        window.destroy();
        if (isSeen) bringForward(main);
        return Promise.resolve();
      },
    }, {
      width: 560, height: 520, minWidth: 360, minHeight: 320, show: false, center: true, minimizable: false, maximizable: false, fullscreenable: false, autoHideMenuBar: true,
      backgroundColor: nativeTheme.shouldUseDarkColors ? "#161616" : "#ffffff",
      // On macOS it comes up without the rest of the app, and the program the person was in stays the one they go back to.
      ...(process.platform === "darwin" && { type: "panel" }),
    });
    const contents = window.webContents;
    bridge.serveQuick(window);
    // The app hides it by itself, so that no page can keep it on the screen.
    contents.on("before-input-event", (_event, { type, key, isComposing, control, alt, meta, shift }) => {
      if (type === "keyDown" && key === "Escape" && !isComposing && !control && !alt && !meta && !shift) window.hide();
    });
    contents.on("render-process-gone", () => window.destroy());
    // What was written stays until the app ends.
    window.on("close", (event) => {
      if (this.#isEnding) return;
      event.preventDefault();
      window.hide();
    });
    window.once("closed", () => { this.#window = undefined; });
    void openPage(window, origins.server, address);
    return window;
  }
}

/** The key from anywhere and the window it opens. The person chooses the key in a window of the app; no page can set, change or read it. Gives what opens that window. */
export function addQuickWindow(around: Around, storage: AppStorage): () => void {
  const quick = new QuickWindow(around);
  let held: { accelerator: string; label: string } | undefined, problem = "";
  const facts = (): KeyFacts => ({ label: held?.label ?? "", problem });
  const release = (): void => {
    if (held) globalShortcut.unregister(held.accelerator);
    held = undefined;
  };
  /** Puts these keys in the place of the ones before. Those stay when another program has the new ones. */
  const hold = (keys: Keys | undefined): boolean => {
    const next = keys && nameKeys(keys, process.platform);
    problem = next ? "" : strings.windows.keyRule[process.platform === "darwin" ? "mac" : "other"];
    if (!next) return false;
    if (next.accelerator === held?.accelerator) return true;
    if (!globalShortcut.register(next.accelerator, () => quick.show())) {
      problem = strings.windows.keyTaken;
      return false;
    }
    release();
    held = next;
    return true;
  };
  const choose = (value: unknown): KeyFacts => {
    const keys = value === "off" ? undefined : readKeys(value);
    if (value === "off") {
      release();
      problem = "";
      storage.saveKeys(undefined);
    } else if (hold(keys)) storage.saveKeys(keys);
    return facts();
  };
  const open = (): void => { if (!around.main.isDestroyed()) showKey(facts, choose, around.main); };

  const end = (): void => { release(); quick.end(); };
  // Without its main window the app ends, and a window that is only hidden would keep it going.
  around.main.once("closed", end);
  app.on("will-quit", end);

  const known = storage.keys();
  // The person counts on the keys, so they hear at once when another program has them by now.
  if (known && !hold(known)) open();
  return open;
}

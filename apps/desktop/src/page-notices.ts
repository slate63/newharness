import { type BrowserWindow, Notification } from "electron";

type Notice = { title: string; body: string; conversationId: string | undefined };

/** After one that could not be shown, no other is tried for so long. On Linux the app stands still while it waits for the system to answer. */
const pause = 60_000;
/** The system may say nothing at all. */
const longestWait = 3000;

/** Signs that turn the direction of a text or cannot be seen are left out. On Linux the system would read markup, and a link in it would open without a question. */
function plain(text: string): string {
  const seen = text.replace(/[\p{Cc}\u061C\u200E\u200F\u202A-\u202E\u2066-\u2069]+/gu, " ");
  return process.platform === "linux" ? seen.replaceAll("<", "\u2039") : seen;
}

/** Notifications that the server's page asks for. */
export class Notices {
  readonly #window: BrowserWindow;
  readonly #open: (conversationId: string) => void;
  /** Those that stand, by their conversation. They are kept here, because a click on one that was thrown away is not heard. */
  readonly #standing = new Map<string, Notification>();
  #count = 0;
  #notBefore = 0;

  constructor(window: BrowserWindow, open: (conversationId: string) => void) {
    this.#window = window;
    this.#open = open;
    // Whoever looks at the page sees what they told of. The page cannot take them back itself, also when the person signs out.
    window.on("focus", () => this.#clear());
    window.once("closed", () => this.#clear());
  }
  #clear(): void {
    const standing = [...this.#standing.values()];
    this.#standing.clear();
    for (const each of standing) each.close();
  }

  /** Whether it was shown. A newer one of the same conversation takes the place of the older. */
  async show({ title, body, conversationId }: Notice): Promise<boolean> {
    if (performance.now() < this.#notBefore || !Notification.isSupported()) return false;
    const key = conversationId ?? `other ${this.#count++}`;
    const notice = new Notification({ title: plain(title), body: plain(body) });
    this.#standing.get(key)?.close();
    this.#standing.set(key, notice);
    const forget = (): void => { if (this.#standing.get(key) === notice) this.#standing.delete(key); };
    notice.on("close", forget);
    notice.on("click", () => {
      forget();
      if (this.#window.isDestroyed()) return;
      if (this.#window.isMinimized()) this.#window.restore();
      this.#window.show();
      this.#window.focus();
      if (conversationId !== undefined) this.#open(conversationId);
    });
    const isShown = await new Promise<boolean>((done) => {
      const late = setTimeout(() => done(false), longestWait);
      const settle = (answer: boolean) => (): void => { clearTimeout(late); done(answer); };
      notice.on("show", settle(true));
      notice.on("failed", settle(false));
      notice.show();
    });
    if (!isShown) {
      forget();
      notice.close();
      this.#notBefore = performance.now() + pause;
    }
    return isShown;
  }
}

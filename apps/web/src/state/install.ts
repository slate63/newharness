import { createStore } from "./store.ts";

/** What Chrome and its relatives hand to a page that they would install. Other browsers never do. */
type InstallOffer = Event & { prompt: () => Promise<unknown> };

/** The browser's offer, while it can still be used, and whether this page saw the app being installed. */
export const installing = createStore<{ offer: InstallOffer | null; done: boolean }>({ offer: null, done: false });

/** Listens from the start of the page, because the browser makes its offer once, long before anybody opens the settings. */
export function watchInstall(): void {
  addEventListener("beforeinstallprompt", (event) => {
    // The page asks itself, beside the words that say who learns of it.
    event.preventDefault();
    installing.set({ offer: event as InstallOffer, done: false });
  });
  addEventListener("appinstalled", () => installing.set({ offer: null, done: true }));
}

/** Opens the browser's own question. An offer works once; after a no the browser may make another. */
export async function install(): Promise<void> {
  const { offer } = installing.get();
  installing.set((before) => ({ ...before, offer: null }));
  await offer?.prompt();
}

export type Device = { system: "apple" | "android"; kind: "phone" | "ipad" | "tablet" };

/** Which phone or tablet this is, or null for a computer. */
export function deviceOf(userAgent: string, touchPoints: number): Device | null {
  if (/\b(iPhone|iPod)\b/.test(userAgent)) return { system: "apple", kind: "phone" };
  // An iPad calls itself a Mac, and no Mac has a touch screen.
  if (/\biPad\b/.test(userAgent) || (/\bMacintosh\b/.test(userAgent) && touchPoints > 1)) return { system: "apple", kind: "ipad" };
  if (/\bAndroid\b/.test(userAgent)) return { system: "android", kind: /\bMobile\b/.test(userAgent) ? "phone" : "tablet" };
  return null;
}

/** Whether this page was opened from the home screen as an app. Safari on an iPhone has a word of its own for it. */
export const isInstalled = (): boolean => matchMedia("(display-mode: standalone)").matches || ("standalone" in navigator && navigator.standalone === true);

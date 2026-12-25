import type { HostFunction } from "@newharness/protocol";
import { desktop } from "./desktop-bridge.ts";
import { downloadAddress } from "./protocol-client.ts";
import { serverInfo } from "./state/server-info.ts";
import { useStore } from "./state/store.ts";
import { showToast } from "./state/toasts.ts";
import { strings } from "./strings.ts";

/**
 * Everything that depends on what is showing the interface: picking files, saving files, notifications.
 * The core says what is available and how. In a browser these use the browser. In the desktop app, what the app itself offers comes first.
 */
export type HostAbility = { available: boolean; reason: string | null };

export function judge(name: HostFunction["name"], list: HostFunction[] | undefined): HostAbility {
  const app = desktop();
  if (app?.has.has(name)) return { available: true, reason: null };
  if (name === "link-folder") return { available: false, reason: app ? strings.desktop.noFolders : strings.desktop.openApp };
  const found = list?.find((each) => each.name === name);
  if (!found) return { available: false, reason: strings.host.missing };
  if (!found.available || found.via === "none") return { available: false, reason: found.reason || strings.host.missing };
  return found.via === "browser" ? { available: true, reason: null } : { available: false, reason: strings.host.notYet };
}
export const hostAbility = (name: HostFunction["name"]): HostAbility => judge(name, serverInfo.get().info?.hostFunctions);

/** The reason a host function cannot be used, or null when it can. */
export const useHostBlock = (name: HostFunction["name"]): string | null => useStore(serverInfo, ({ info }) => judge(name, info?.hostFunctions).reason);

/** With `camera` a phone opens its camera for one photo. */
export function pickFiles(options: { accept?: string; folder?: boolean; camera?: boolean } = {}): Promise<File[]> {
  return new Promise((resolve) => {
    const input = document.createElement("input");
    input.type = "file";
    input.multiple = options.accept === undefined && !options.camera;
    input.webkitdirectory = options.folder ?? false;
    if (options.accept !== undefined) input.accept = options.accept;
    if (options.camera) {
      input.accept = "image/*";
      input.setAttribute("capture", "environment");
    }
    input.addEventListener("change", () => resolve([...(input.files ?? [])]));
    input.addEventListener("cancel", () => resolve([]));
    input.click();
  });
}

/** Saves what a ticket stands for; the server names the file. */
export function saveTicket(ticket: string): void {
  const ability = hostAbility("save-file");
  if (!ability.available) throw new Error(ability.reason ?? strings.host.missing);
  save(downloadAddress(ticket), "");
}

/** Saves bytes that this page holds. */
export function saveBytes(name: string, mediaType: string, bytes: ArrayBuffer): void {
  const ability = hostAbility("save-file");
  if (!ability.available) throw new Error(ability.reason ?? strings.host.missing);
  const address = URL.createObjectURL(new Blob([bytes], { type: mediaType }));
  save(address, name);
  // The browser reads it after the click, and does not say when it is done.
  setTimeout(() => URL.revokeObjectURL(address), 60_000);
}

function save(address: string, name: string): void {
  const anchor = document.createElement("a");
  anchor.href = address;
  anchor.download = name;
  document.body.append(anchor);
  anchor.click();
  anchor.remove();
}

/** Opens an address outside the app. Call it straight from a click, or the browser takes it for an advertisement. */
export function openInBrowser(address: string): void {
  if (hostAbility("open-browser").available) window.open(address, "_blank", "noopener,noreferrer");
}

/** The same, and says whether a tab opened. A browser tells that only of a tab that begins empty. */
export function opensInBrowser(address: string): boolean {
  const tab = hostAbility("open-browser").available ? window.open("about:blank", "_blank") : null;
  if (!tab) return false;
  // The page that opens there must not reach this one.
  tab.opener = null;
  tab.location.replace(address);
  return true;
}

/**
 * The same for an address that has to be asked for first. The tab opens empty at the click, since a later one would be blocked, and gets its address when it is known.
 * With null it closes again.
 */
export function openTab(): (address: string | null) => void {
  const tab = hostAbility("open-browser").available ? window.open("about:blank", "_blank") : null;
  // The page that opens there must not reach this one.
  if (tab) tab.opener = null;
  return (address) => {
    if (address === null) tab?.close();
    else if (tab) tab.location.replace(address);
    else openInBrowser(address);
  };
}

/** Whether browsers keep notifications from this address, whatever the person allows. */
export const lacksCertificate = (): boolean => !window.isSecureContext;
/** The desktop app shows them itself, so there the address does not matter. */
export const noticesLackCertificate = (): boolean => lacksCertificate() && !appTells();
const appTells = (): boolean => desktop()?.has.has("notify") ?? false;

/** The app's service worker, once it runs. Browsers have it only at a safe address. */
let worker: ServiceWorkerRegistration | undefined;
if (typeof navigator !== "undefined" && "serviceWorker" in navigator) void navigator.serviceWorker.ready.then((ready) => { worker = ready; }, () => undefined);
export const appWorker = (): ServiceWorkerRegistration | undefined => (worker?.active ? worker : undefined);

/** Asks for permission if needed. Returns why notifications cannot be shown, or null. */
export async function prepareNotifications(): Promise<string | null> {
  const ability = hostAbility("notify");
  if (!ability.available) return ability.reason;
  if (appTells()) return null;
  if (lacksCertificate()) return strings.notices.noCertificate;
  // Safari on an iPhone has it only in an installed app.
  if (!("Notification" in window)) return strings.notices.onlyInstalled;
  if ((await Notification.requestPermission()) !== "granted") return strings.host.denied;
  // On a phone only the worker may show one.
  if (appWorker()) return null;
  try {
    // Chrome on Android asks, agrees and then throws, so only making one shows whether it can.
    new Notification(strings.app, { silent: true }).close();
    return null;
  } catch {
    return strings.notices.onlyInstalled;
  }
}

/** What this page shows now, by its tag. */
const open = new Map<string, Notification>();

/**
 * Returns false when it could not be shown, so the caller can show it in the page instead. With a tag, a newer one takes the place of the older.
 * A click leads to `address`, the part after the #: the worker sees to that for what it shows, and `onClick` for the rest. The desktop app names the
 * conversation instead, which is the tag wherever there is an address.
 */
export function notify(title: string, body: string, address: string, onClick: () => void, tag?: string): boolean {
  const inPage = (): void => showToast("info", body ? `${title}: ${body}` : title, address ? { label: strings.open, run: onClick } : undefined, tag);
  const app = desktop();
  if (app && appTells()) {
    app.notify({ title, body, ...(address && tag !== undefined && { conversationId: tag }) }).then((isShown) => { if (!isShown) inPage(); }, inPage);
    return true;
  }
  if (!hostAbility("notify").available || !("Notification" in window) || Notification.permission !== "granted") return false;
  const shower = appWorker();
  if (shower) {
    shower.showNotification(title, { body, icon: "/icon.svg", data: { address }, ...(tag !== undefined && { tag }) })
      .catch(inPage);
    return true;
  }
  let notification: Notification;
  try {
    notification = new Notification(title, { body, icon: "/icon.svg", ...(tag !== undefined && { tag }) });
  } catch {
    // Chrome on Android has the class and the permission, but throws here.
    return false;
  }
  notification.addEventListener("click", () => {
    window.focus();
    onClick();
    notification.close();
  });
  if (tag !== undefined) {
    open.set(tag, notification);
    // The one it replaced closes too, and must not take this one's place away.
    notification.addEventListener("close", () => { if (open.get(tag) === notification) open.delete(tag); });
  }
  return true;
}

/** Takes back what this page showed under a tag, or under any. */
export function closeNotice(tag?: string): void {
  for (const [each, notification] of [...open]) if (tag === undefined || each === tag) notification.close();
  // Those of the worker too, which may be from a push message.
  void appWorker()?.getNotifications(tag === undefined ? {} : { tag }).then((shown) => { for (const each of shown) each.close(); }, () => undefined);
}

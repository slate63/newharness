import type { HostFunction } from "@newharness/protocol";
import { downloadAddress } from "./protocol-client.ts";
import { serverInfo } from "./state/server-info.ts";
import { useStore } from "./state/store.ts";
import { strings } from "./strings.ts";

/**
 * Everything that depends on what is showing the interface: picking files, saving files, notifications.
 * The core says what is available and how. In a browser these use the browser; a later desktop app will answer "host".
 */
export type HostAbility = { available: boolean; reason: string | null };

export function judge(name: HostFunction["name"], list: HostFunction[] | undefined): HostAbility {
  const found = list?.find((each) => each.name === name);
  if (!found) return { available: false, reason: strings.host.missing };
  if (!found.available || found.via === "none") return { available: false, reason: found.reason || strings.host.missing };
  return found.via === "browser" ? { available: true, reason: null } : { available: false, reason: strings.host.notYet };
}
export const hostAbility = (name: HostFunction["name"]): HostAbility => judge(name, serverInfo.get().info?.hostFunctions);

/** The reason a host function cannot be used, or null when it can. */
export const useHostBlock = (name: HostFunction["name"]): string | null => useStore(serverInfo, ({ info }) => judge(name, info?.hostFunctions).reason);

export function pickFiles(options: { accept?: string; folder?: boolean } = {}): Promise<File[]> {
  return new Promise((resolve) => {
    const input = document.createElement("input");
    input.type = "file";
    input.multiple = options.accept === undefined;
    input.webkitdirectory = options.folder ?? false;
    if (options.accept !== undefined) input.accept = options.accept;
    input.addEventListener("change", () => resolve([...(input.files ?? [])]));
    input.addEventListener("cancel", () => resolve([]));
    input.click();
  });
}

/** Saves what a ticket stands for; the server names the file. */
export function saveTicket(ticket: string): void {
  const ability = hostAbility("save-file");
  if (!ability.available) throw new Error(ability.reason ?? strings.host.missing);
  const anchor = document.createElement("a");
  anchor.href = downloadAddress(ticket);
  anchor.download = "";
  document.body.append(anchor);
  anchor.click();
  anchor.remove();
}

/** Opens an address outside the app. Call it straight from a click, or the browser takes it for an advertisement. */
export function openInBrowser(address: string): void {
  if (hostAbility("open-browser").available) window.open(address, "_blank", "noopener,noreferrer");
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

/** Asks for permission if needed. Returns why notifications cannot be shown, or null. */
export async function prepareNotifications(): Promise<string | null> {
  const ability = hostAbility("notify");
  if (!ability.available) return ability.reason;
  if (!window.isSecureContext) return strings.host.needsHttps;
  if (!("Notification" in window)) return strings.host.missing;
  return (await Notification.requestPermission()) === "granted" ? null : strings.host.denied;
}

/** Returns false when it could not be shown, so the caller can show it in the page instead. */
export function notify(title: string, body: string, onClick: () => void): boolean {
  if (!hostAbility("notify").available || !("Notification" in window) || Notification.permission !== "granted") return false;
  let notification: Notification;
  try {
    notification = new Notification(title, { body, icon: "/icon.svg" });
  } catch {
    // Chrome on Android has the class and the permission, but throws here.
    return false;
  }
  notification.addEventListener("click", () => {
    window.focus();
    onClick();
    notification.close();
  });
  return true;
}

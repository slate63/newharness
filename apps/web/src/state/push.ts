import type { NoticeDevice, NoticeText, Result } from "@newharness/protocol";
import { appWorker, lacksCertificate } from "../host.ts";
import { RequestError } from "../protocol-client.ts";
import { strings } from "../strings.ts";
import { call } from "./calls.ts";
import { deviceOf, isInstalled } from "./install.ts";
import { serverInfo } from "./server-info.ts";
import { onSigningOut } from "./session.ts";

const words = strings.notices.push;

/** What this browser last told the server, to see when the browser has changed it by itself, and whose it was. */
type Known = { userId: string; endpoint: string; name: string };
const knownKey = "push";
/** Storage may be forbidden. Then push is off here. */
function known(): Known | null {
  try { return JSON.parse(localStorage.getItem(knownKey) ?? "null") as Known | null; } catch { return null; }
}
function remember(next: Known | null): void {
  try { if (next) localStorage.setItem(knownKey, JSON.stringify(next)); else localStorage.removeItem(knownKey); } catch { /* See above. */ }
}
const longestStart = 10_000;
const userId = (): string => serverInfo.get().info?.user.id ?? "";

/** Why this browser cannot be told while its page is closed, or null when it can. */
export function pushBlock({ devices, blocked }: Result<"notices.devices">): string | null {
  if (lacksCertificate()) return words.needsSafe;
  if (blocked) return blocked;
  if (deviceOf(navigator.userAgent, navigator.maxTouchPoints)?.system === "apple" && !isInstalled()) return words.installFirst;
  if (!("PushManager" in window) || !("Notification" in window) || !appWorker()) return words.cannot;
  return devices.some(({ here }) => here) ? words.already : null;
}

/** A name to begin with, which the person can change. */
export function nameHere(): string {
  const device = deviceOf(navigator.userAgent, navigator.maxTouchPoints);
  return !device ? words.names.computer : device.system === "android" ? words.names.android : device.kind === "ipad" ? words.names.ipad : words.names.iphone;
}

const base64 = (bytes: ArrayBuffer): string => btoa(String.fromCharCode(...new Uint8Array(bytes))).replaceAll("+", "-").replaceAll("/", "_").replace(/=+$/, "");
/** Whether it was made for the key that the server signs with now. */
const fits = ({ options }: PushSubscription, pushKey: string): boolean => options.applicationServerKey !== null && base64(options.applicationServerKey) === pushKey;

/** Subscribes anew and tells the server. What does not reach the server is taken back. */
async function subscribe(manager: PushManager, pushKey: string, name: string, text?: NoticeText): Promise<NoticeDevice> {
  await (await manager.getSubscription())?.unsubscribe();
  // Chrome gives a subscription only to a page that promises to show each message.
  const made = await manager.subscribe({ userVisibleOnly: true, applicationServerKey: pushKey }).catch(() => { throw new RequestError("unavailable", words.noService); });
  try { return await tell(made, name, text); } catch (error) { await made.unsubscribe().catch(() => undefined); throw error; }
}
async function tell(made: PushSubscription, name: string, text?: NoticeText): Promise<NoticeDevice> {
  const { endpoint = "", keys = {} } = made.toJSON();
  const { device } = await call("notices.addDevice", { kind: "push", name, endpoint, p256dh: keys.p256dh ?? "", auth: keys.auth ?? "", ...(text && { text }) });
  remember({ userId: userId(), endpoint, name });
  return device;
}

/** To be called straight from a click, because the browser may ask for permission. */
export async function switchOnPush(name: string, text: NoticeText): Promise<NoticeDevice> {
  if ((await Notification.requestPermission()) !== "granted") throw new RequestError("refused", strings.host.denied);
  const { pushKey, blocked } = await call("notices.devices", {}), manager = appWorker()?.pushManager;
  if (pushKey === null || !manager) throw new RequestError("unavailable", blocked || words.cannot);
  return subscribe(manager, pushKey, name, text);
}

async function forget(): Promise<void> {
  remember(null);
  await (await appWorker()?.pushManager?.getSubscription())?.unsubscribe();
}
/** The server first: a browser that is told nothing any more must not stay on its list. */
export async function switchOffPush(): Promise<void> {
  const { devices } = await call("notices.devices", {}), here = devices.find((device) => device.here);
  if (here) await call("notices.removeDevice", { id: here.id });
  await forget();
}
onSigningOut(async () => { if (known()) await switchOffPush(); });

/**
 * Compares what this browser holds with the server's list, at every start. A browser may change or lose its push address without a word, and a device
 * may have been removed from another one.
 */
export async function comparePush(): Promise<void> {
  const before = known();
  if (!before) return;
  // Right after the page has loaded, its worker may not run yet.
  await Promise.race([navigator.serviceWorker?.ready, new Promise((resolve) => { setTimeout(resolve, longestStart); })]);
  const manager = appWorker()?.pushManager;
  if (!manager) return;
  // It was somebody else's. Whoever is signed in now switches it on themselves, or not at all.
  if (before.userId !== userId()) return forget();
  const { devices, pushKey } = await call("notices.devices", {});
  // Not possible for now. What is there stays for when it is.
  if (pushKey === null) return;
  const now = await manager.getSubscription(), here = devices.find((device) => device.here);
  if (Notification.permission !== "granted") {
    if (here) await call("notices.removeDevice", { id: here.id });
    return forget();
  }
  if (now && now.endpoint === before.endpoint && fits(now, pushKey)) return here ? undefined : forget();
  if (now && fits(now, pushKey)) return void await tell(now, before.name);
  if (here) await subscribe(manager, pushKey, before.name); else await forget();
}

/** The mark on the app's icon goes once the person sees the page. */
export function clearBadge(): void {
  if ("clearAppBadge" in navigator) void navigator.clearAppBadge().catch(() => undefined);
}

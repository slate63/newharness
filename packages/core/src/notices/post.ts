import type { Services } from "../server/services.ts";
import { noAnswer, type Sent } from "./channel.ts";
import { type DeviceRow, placeOf } from "./devices.ts";

const failed = (problem: string, status: number | null = null): Sent => ({ ok: false, status, problem });

/** What it means that nothing was answered. The text of the error is not passed on, because it can hold the address, which can be a secret. */
function problemOf(error: unknown, place: string): string {
  for (let cause = error, depth = 0; cause instanceof Error && depth < 5; cause = cause.cause, depth++) {
    // The first three are sentences of the network helper.
    if (cause.message.includes(" is a private address")) return "This address leads into your home network. An administrator has to tick that for this host under What notifications may use.";
    if (cause.message.includes(" is not an enabled route ")) return `${place} is not on the administrator's list for notifications. Ask them to add it.`;
    if (cause.message.includes(" offline switch ")) return "Offline mode is on.";
    if (/CERT|SELF_SIGNED|UNABLE_TO_VERIFY/.test(String((cause as NodeJS.ErrnoException).code ?? ""))) return `It did not work: the server at ${place} has no valid certificate.`;
  }
  return `It did not work: the server at ${place} cannot be reached.`;
}

/** Sends JSON to the address of a device. */
export const post = (fetchFor: Services["fetchFor"], { userId, secret }: DeviceRow, headers: Record<string, string>, body: object, signal: AbortSignal): Promise<Sent> =>
  send(fetchFor, userId, new URL(secret.url ?? ""), { "content-type": "application/json", ...headers }, JSON.stringify(body), signal);

/**
 * Sends something for a person, through the network helper. An answer that leads elsewhere is a failure and not followed. Nothing of an answer
 * but its number is read or passed on, so that a device is no way to look at another machine.
 */
export async function send(fetchFor: Services["fetchFor"], userId: string, url: URL, headers: Record<string, string>, body: string | Uint8Array<ArrayBuffer>, signal: AbortSignal): Promise<Sent> {
  const place = placeOf(url);
  try {
    // The connection is not kept: one that stays open would still lead to a host after the administrator took it off the list.
    const response = await fetchFor("notify", userId)(url.href, { method: "POST", headers: { connection: "close", ...headers }, body, signal });
    response.body?.cancel().catch(() => { /* It had ended already. */ });
    return response.ok ? { ok: true } : failed(`It did not work: the server at ${place} answered ${response.status}.`, response.status);
  } catch (error) { return failed(signal.aborted ? noAnswer : problemOf(error, place)); }
}

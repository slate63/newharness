import { createHmac } from "node:crypto";
import { hostMatches, isPrivateAddress } from "@newharness/nethelper";
import { isPrivateHost } from "../address/reach.ts";
import { portOf } from "../connectors/config.ts";
import { UserError } from "../errors.ts";
import { within } from "../online/fetch-page.ts";
import type { Services } from "../server/services.ts";
import { newId } from "../storage/ids.ts";
import type { UserSpace } from "../users/space.ts";
import type { HookAnswer } from "./format.ts";
import { hooksOf, type HeldHook } from "./store.ts";
import { answerOf, type Happened, inputOf } from "./told.ts";

const mostAnswer = 64 * 1024;
export const notAllowedHere = "This address is not allowed on this server. Ask the administrator.";

/** Refuses an address that leads into a network of the administrator's which they have not listed. */
export async function needReachable(s: Pick<Services, "network" | "settings" | "spaces">, space: UserSpace, address: string): Promise<void> {
  const url = hooksOf(s).checkAddress(space, address);
  const host = url.hostname.replace(/^\[|\]$/g, "").replace(/\.$/, "");
  if (s.settings().allowedPrivate.some((entry) => hostMatches(entry, host, portOf(url)))) return;
  if (isPrivateHost(url.hostname) || (await s.network.lookup(host)).some(isPrivateAddress)) throw new UserError("refused", notAllowedHere);
}

/** The headers of Standard Webhooks. What follows `whsec_` is the key in base64; any other secret is the key as it is written. */
export function signed(id: string, at: number, body: string, secret: string): Record<string, string> {
  const time = String(Math.floor(at / 1000));
  const key = secret.startsWith("whsec_") ? Buffer.from(secret.slice(6), "base64") : Buffer.from(secret);
  return { "webhook-id": id, "webhook-timestamp": time, "webhook-signature": `v1,${createHmac("sha256", key).update(`${id}.${time}.${body}`).digest("base64")}` };
}

/** The first bytes of an answer. The rest is not waited for. */
async function beginning(response: Response, signal: AbortSignal): Promise<string> {
  const reader = response.body?.getReader(), pieces: Uint8Array[] = [];
  let size = 0;
  try {
    while (reader && size < mostAnswer) {
      const { done, value } = await within(() => reader.read(), signal);
      if (done) break;
      pieces.push(value);
      size += value.length;
    }
  } finally { reader?.cancel().catch(() => { /* It had ended already. */ }); }
  return Buffer.concat(pieces).subarray(0, mostAnswer).toString("utf8");
}

/** Tells an address what happened. A redirect is a failure: it could lead to a host that nobody agreed to. */
export async function tellAddress(s: Services, space: UserSpace, hook: HeldHook, happened: Happened, signal: AbortSignal): Promise<HookAnswer> {
  if (hook.action.kind !== "address") throw new Error("Not an address.");
  if (s.settings().offline) return { failed: "the server's offline mode is on" };
  const url = hooksOf(s).checkAddress(space, hook.action.url);
  const body = JSON.stringify(inputOf(hook, happened, true));
  const secret = hook.hasSecret ? hooksOf(s).secretOf(space, hook.id) : undefined;
  if (hook.hasSecret && secret === undefined) return { failed: "its secret is gone" };
  let response: Response;
  try {
    response = await within(() => s.fetchFor("hook", space.id)(url.href.split("#", 1)[0] ?? "", {
      method: "POST", body, signal,
      // One that is kept would stay open after the host is closed again.
      headers: { "content-type": "application/json", "user-agent": `NewHarness/${s.config.version} (+https://github.com/slate63/newharness)`, connection: "close", ...(secret === undefined ? {} : signed(`msg_${newId()}`, Date.now(), body, secret)) },
    }), signal);
  } catch (error) {
    if (signal.aborted) throw error;
    return { failed: `${url.hostname} cannot be reached` };
  }
  if (response.status < 200 || response.status >= 300) {
    response.body?.cancel().catch(() => { /* It had ended already. */ });
    return { failed: `${url.hostname} answered with ${response.status}` };
  }
  return answerOf(hook, 0, await beginning(response, signal), "");
}

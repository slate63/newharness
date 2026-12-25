import { createPrivateKey, type KeyObject } from "node:crypto";
import { addressOf } from "../address/address.ts";
import type { Services } from "../server/services.ts";
import { SERVER_OWNER } from "../storage/secrets.ts";
import { type Channel, isUrgent, type Message, type Sent } from "./channel.ts";
import { noticeServer } from "./devices.ts";
import { send } from "./post.ts";
import { encryptPush, LONGEST_PUSH, newPushKey, pushToken } from "./push-crypto.ts";

const keyName = "notice-vapid";
/** Well inside the time a token holds. */
const tokenKept = 6 * 60 * 60_000;
const minute = 60, hour = 60 * minute;
const switchedOff = "The administrator has not switched this on.";
const needsSafeAddress = "Browsers allow this only at a safe address.";

/** The key by which push services know this server. Made when it is first needed, and kept: every browser that was added holds to it. */
function serverKey(secrets: Services["secrets"]): { private: string; public: string } {
  const kept = secrets.get(SERVER_OWNER, keyName);
  if (kept) return JSON.parse(kept) as { private: string; public: string };
  const made = newPushKey();
  secrets.set(SERVER_OWNER, keyName, JSON.stringify(made));
  return made;
}

/** What a browser needs to subscribe, or why no browser can be told here. */
export function pushOffer(s: Services): { pushKey: string | null; blocked: string } {
  const blocked = addressOf(s).origin() === null ? needsSafeAddress : noticeServer(s.db).push ? "" : switchedOff;
  return { pushKey: blocked ? null : serverKey(s.secrets).public, blocked };
}

/** What the browser reads. Safari shows it by itself, and in other browsers the service worker does. */
function textOf({ title, body, link, tag }: Message): string {
  const words = [...body];
  for (;;) {
    const text = JSON.stringify({ web_push: 8030, notification: { title, body: words.join(""), navigate: link, tag, app_badge: "1" } });
    const over = Buffer.byteLength(text) - LONGEST_PUSH;
    if (over <= 0 || words.length === 0) return text;
    // A character takes six bytes at most, or twelve when it is written as two.
    words.length = Math.max(0, words.length - Math.ceil(over / 12));
  }
}
const lifeOf = (kind: Message["kind"]): number => (kind === "test" ? minute : isUrgent(kind) ? 24 * hour : 4 * hour);

/** A browser whose page may be closed, through the push service of its maker, which cannot read what is sent (RFC 8030, 8291 and 8292). */
export function pushChannel(s: Services): Channel {
  const keys = new Map<string, KeyObject>();
  const tokens = new Map<string, { token: string; until: number }>();
  const tokenFor = (secret: string, endpoint: URL, subject: string): string => {
    const name = `${endpoint.origin} ${subject}`, now = Date.now(), kept = tokens.get(name);
    if (kept && kept.until > now && keys.has(secret)) return kept.token;
    const key = keys.get(secret) ?? createPrivateKey(secret);
    // There is one key. After another took its place, what the old one signed is worth nothing.
    if (!keys.has(secret)) { keys.clear(); tokens.clear(); keys.set(secret, key); }
    const token = pushToken(key, endpoint.origin, subject, new Date(now));
    tokens.set(name, { token, until: now + tokenKept });
    return token;
  };
  return {
    kind: "push",
    send: async ({ userId, secret: { endpoint = "", p256dh = "", auth = "" } }, message, signal): Promise<Sent> => {
      const { blocked } = pushOffer(s), subject = addressOf(s).origin();
      if (blocked || subject === null) return { ok: false, status: null, problem: blocked };
      const key = serverKey(s.secrets), url = new URL(endpoint);
      const sent = await send(s.fetchFor, userId, url, {
        "content-type": "application/octet-stream", "content-encoding": "aes128gcm", ttl: String(lifeOf(message.kind)), topic: message.mark,
        urgency: message.kind === "test" || isUrgent(message.kind) ? "high" : "normal", authorization: `vapid t=${tokenFor(key.private, url, subject)}, k=${key.public}`,
      }, new Uint8Array(encryptPush(textOf(message), { p256dh, auth })), signal);
      if (sent.ok) return sent;
      if (sent.status === 404 || sent.status === 410) return { ...sent, problem: "This browser takes no more messages. Turn it on again.", gone: true };
      return sent.status === 403 ? { ...sent, problem: "Turn it on again.", pause: true } : sent;
    },
  };
}

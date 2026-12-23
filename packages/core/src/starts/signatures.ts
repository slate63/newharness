import { createHmac, timingSafeEqual } from "node:crypto";
import type { IncomingHttpHeaders } from "node:http";
import type { StartWhen } from "@newharness/protocol";
import { sha256 } from "../storage/ids.ts";

export type CallCheck = Extract<StartWhen, { kind: "address" }>["check"];
export type CheckedCall = { ok: boolean; /** The same for a call that comes again. Null when nothing tells it from another. */ key: string | null };

const refused: CheckedCall = { ok: false, key: null };
const furthestOff = 5 * 60_000;

/** Compares hashes of both, which are equally long, so that the time taken says nothing about either. */
const same = (given: string, wanted: string): boolean => timingSafeEqual(Buffer.from(sha256(given), "hex"), Buffer.from(sha256(wanted), "hex"));
const hmac = (secret: string | Buffer, body: Buffer) => createHmac("sha256", secret).update(body);

/** Whether one of the signatures of Standard Webhooks is right. They hold for five minutes. */
function isSigned(header: (name: string) => string, body: Buffer, secret: string, now: number): boolean {
  const id = header("webhook-id"), time = header("webhook-timestamp");
  if (!id || !/^\d{1,12}$/.test(time) || Math.abs(now - Number(time) * 1000) > furthestOff) return false;
  // What follows the prefix is the key in base64. Node reads both alphabets of it.
  const key = Buffer.from(secret.replace(/^(st|whsec)_/, ""), "base64");
  const wanted = `v1,${hmac(key, Buffer.concat([Buffer.from(`${id}.${time}.`), body])).digest("base64")}`;
  return header("webhook-signature").split(" ").some((given) => same(given, wanted));
}

/** Whether whoever called knows the secret. It is checked over the very bytes that came. */
export function checkCall(kind: CallCheck, headers: IncomingHttpHeaders, body: Buffer, secret: string, now: number): CheckedCall {
  const header = (name: string): string => { const value = headers[name]; return typeof value === "string" ? value : ""; };
  // The number of a delivery is not signed, so somebody could send the same call again under another.
  const signed = (): CheckedCall => ({ ok: true, key: sha256(body) });
  const unsigned = (): CheckedCall => { const name = header("idempotency-key"); return { ok: true, key: name ? sha256(name) : null }; };
  switch (kind) {
    case "secret": return same(/^Bearer +(\S+)$/i.exec(header("authorization"))?.[1] ?? "", secret) ? unsigned() : refused;
    case "github": return same(header("x-hub-signature-256"), `sha256=${hmac(secret, body).digest("hex")}`) ? signed() : refused;
    case "forgejo": {
      const wanted = hmac(secret, body).digest("hex");
      return ["x-forgejo-signature", "x-gitea-signature"].some((name) => same(header(name), wanted)) ? signed() : refused;
    }
    case "gitlab": return isSigned(header, body, secret, now) ? signed() : same(header("x-gitlab-token"), secret) ? unsigned() : refused;
    case "standard": return isSigned(header, body, secret, now) ? signed() : refused;
  }
}

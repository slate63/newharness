import { createCipheriv, createHmac, createPublicKey, diffieHellman, generateKeyPairSync, type KeyObject, randomBytes, sign } from "node:crypto";
import { UserError } from "../errors.ts";

/** Every message is filled up to this many bytes before it is encrypted, so a push service cannot tell a short one from a long one. */
const PADDED = 1024;
/** The longest text, in bytes of UTF-8. Whoever sends cuts the body before. */
export const LONGEST_PUSH = 1000;
/** The record size named in the header. One record holds the whole message. */
const RECORD = 4096;
/** How long a signed token holds, in seconds. A push service takes at most 24 hours. */
const TOKEN_LASTS = 12 * 60 * 60;

const curve = { namedCurve: "P-256" } as const;
const one = Buffer.from([1]);
const hmac = (key: Buffer, ...parts: (Buffer | string)[]): Buffer => {
  const hash = createHmac("sha256", key);
  for (const part of parts) hash.update(part);
  return hash.digest();
};
const refused = (): UserError => new UserError("invalid", "This browser gave a key for notifications that cannot be used. Switch notifications off and on again in this browser.");

/** The public point of a P-256 key as browsers and push services write it: 0x04, x, y, 65 bytes. */
const point = (key: KeyObject): Buffer => {
  const { crv, x, y } = (key.type === "private" ? createPublicKey(key) : key).export({ format: "jwk" });
  if (crv !== "P-256" || !x || !y) throw new Error("The key for push messages is not of the curve P-256.");
  const side = (value: string): Buffer => { const bytes = Buffer.from(value, "base64url"); return Buffer.concat([Buffer.alloc(32 - bytes.length), bytes]); };
  return Buffer.concat([Buffer.from([4]), side(x), side(y)]);
};

/** The browser's public key. One of another length, or a point that is not on the curve, is refused. */
const receiver = (p256dh: string): { raw: Buffer; key: KeyObject } => {
  const raw = Buffer.from(p256dh, "base64url");
  if (raw.length !== 65 || raw[0] !== 4) throw refused();
  try {
    return { raw, key: createPublicKey({ format: "jwk", key: { kty: "EC", crv: "P-256", x: raw.subarray(1, 33).toString("base64url"), y: raw.subarray(33).toString("base64url") } }) };
  } catch { throw refused(); }
};

/**
 * The body of a push message for one browser, by RFC 8291 with the content coding `aes128gcm` of RFC 8188.
 * Only that browser can read it: the push service sees its length, which is always the same, and nothing else.
 * `to` holds the two values of the browser's subscription, in base64url. `fixed` is for checking against the example of the RFC:
 * it names the salt and the sender's key, which are otherwise new for every message, and may name another padded length.
 */
export const encryptPush = (text: string, to: { p256dh: string; auth: string }, fixed?: { salt: Buffer; key: KeyObject; padTo?: number }): Buffer => {
  const plain = Buffer.from(text, "utf8");
  if (plain.length > LONGEST_PUSH) throw new Error(`A push message holds at most ${LONGEST_PUSH} bytes of text. This one has ${plain.length}.`);
  const browser = receiver(to.p256dh), auth = Buffer.from(to.auth, "base64url");
  if (auth.length !== 16) throw refused();
  const key = fixed?.key ?? generateKeyPairSync("ec", curve).privateKey, salt = fixed?.salt ?? randomBytes(16);
  if (salt.length !== 16) throw new Error("The salt of a push message has 16 bytes.");
  const own = point(key);

  const shared = diffieHellman({ privateKey: key, publicKey: browser.key });
  const material = hmac(hmac(auth, shared), "WebPush: info\0", browser.raw, own, one);
  const base = hmac(salt, material);
  const contentKey = hmac(base, "Content-Encoding: aes128gcm\0", one).subarray(0, 16);
  const nonce = hmac(base, "Content-Encoding: nonce\0", one).subarray(0, 12);

  // The text, the byte 2 that ends the last record, then zeros.
  const padded = Buffer.alloc(Math.max(fixed?.padTo ?? PADDED, plain.length + 1));
  plain.copy(padded);
  padded[plain.length] = 2;
  const cipher = createCipheriv("aes-128-gcm", contentKey, nonce);
  const sealed = Buffer.concat([cipher.update(padded), cipher.final(), cipher.getAuthTag()]);

  const head = Buffer.alloc(21);
  salt.copy(head);
  head.writeUInt32BE(RECORD, 16);
  head[20] = own.length;
  return Buffer.concat([head, own, sealed]);
};

/**
 * The token that tells a push service which server sends (RFC 8292). It is signed with the server's key for push messages and holds for 12 hours.
 * `audience` is the push service: its origin is taken, so the address of a subscription may be given. `subject` is an address at which the server's keeper could be told of a problem.
 */
export const pushToken = (key: KeyObject, audience: string, subject: string, now: Date): string => {
  const part = (value: object): string => Buffer.from(JSON.stringify(value)).toString("base64url");
  const claims = { aud: new URL(audience).origin, exp: Math.floor(now.getTime() / 1000) + TOKEN_LASTS, sub: subject };
  const signed = `${part({ typ: "JWT", alg: "ES256" })}.${part(claims)}`;
  return `${signed}.${sign("sha256", Buffer.from(signed), { key, dsaEncoding: "ieee-p1363" }).toString("base64url")}`;
};

/** A new key of the server for push messages. `private` is PEM, read with `createPrivateKey`; `public` is what a browser needs to subscribe and what stands beside the token, in base64url. */
export const newPushKey = (): { private: string; public: string } => {
  const pair = generateKeyPairSync("ec", curve);
  return { private: pair.privateKey.export({ type: "pkcs8", format: "pem" }).toString(), public: point(pair.publicKey).toString("base64url") };
};

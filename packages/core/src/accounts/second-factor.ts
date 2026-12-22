import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";

const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
const step = 30;

export function newTotpSecret(): string {
  return [...randomBytes(32)].map((byte) => alphabet[byte % 32]).join("");
}

function decode(secret: string): Buffer {
  const bits = [...secret.toUpperCase()].map((c) => alphabet.indexOf(c).toString(2).padStart(5, "0")).join("");
  return Buffer.from((bits.match(/.{8}/g) ?? []).map((byte) => Number.parseInt(byte, 2)));
}

export function totpCode(secret: string, counter: number): string {
  const message = Buffer.alloc(8);
  message.writeBigUInt64BE(BigInt(counter));
  const digest = createHmac("sha1", decode(secret)).update(message).digest();
  const offset = (digest[19] as number) & 15;
  return String((digest.readUInt32BE(offset) & 0x7fffffff) % 1_000_000).padStart(6, "0");
}

/** Returns the time step the code belongs to, so the caller can refuse to accept the same one twice. */
export function matchTotp(secret: string, code: string, at: number = Date.now()): number | undefined {
  const given = Buffer.from(code.replace(/\s/g, "").padEnd(6).slice(0, 6));
  const current = Math.floor(at / 1000 / step);
  for (const counter of [current, current - 1, current + 1]) if (timingSafeEqual(given, Buffer.from(totpCode(secret, counter)))) return counter;
  return undefined;
}

export const totpUri = (username: string, secret: string): string =>
  `otpauth://totp/NewHarness:${encodeURIComponent(username)}?secret=${secret}&issuer=NewHarness`;

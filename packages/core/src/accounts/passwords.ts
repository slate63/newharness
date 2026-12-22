import { argon2, randomBytes, timingSafeEqual } from "node:crypto";
import { promisify } from "node:util";

const derive = promisify(argon2);
const cost = { memory: 65_536, passes: 3, parallelism: 1 };

/** Argon2id, in the usual text form so the cost can be raised later. */
export async function hashPassword(password: string): Promise<string> {
  const nonce = randomBytes(16);
  const key = await derive("argon2id", { message: password.normalize("NFKC"), nonce, tagLength: 32, ...cost });
  return `$argon2id$v=19$m=${cost.memory},t=${cost.passes},p=${cost.parallelism}$${nonce.toString("base64url")}$${Buffer.from(key).toString("base64url")}`;
}

export async function verifyPassword(password: string, stored: string): Promise<boolean> {
  const match = /^\$argon2id\$v=19\$m=(\d+),t=(\d+),p=(\d+)\$([\w-]+)\$([\w-]+)$/.exec(stored);
  if (!match) return false;
  const expected = Buffer.from(match[5] as string, "base64url");
  const key = await derive("argon2id", {
    message: password.normalize("NFKC"), nonce: Buffer.from(match[4] as string, "base64url"), tagLength: expected.length,
    memory: Number(match[1]), passes: Number(match[2]), parallelism: Number(match[3]),
  });
  return timingSafeEqual(Buffer.from(key), expected);
}

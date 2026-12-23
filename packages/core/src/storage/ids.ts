import { createHash, randomBytes } from "node:crypto";

const alphabet = "0123456789abcdefghjkmnpqrstvwxyz";

/** Sortable by time, unguessable in the rest. */
export function newId(): string {
  let time = Date.now();
  let head = "";
  for (let i = 0; i < 9; i++) { head = alphabet[time % 32] + head; time = Math.floor(time / 32); }
  return head + [...randomBytes(13)].map((byte) => alphabet[byte % 32]).join("");
}

/** Short enough for a model to copy. Unique only among a few, and no secret. */
export const newKey = (): string => [...randomBytes(6)].map((byte) => alphabet[byte % 32]).join("");

/** Where something that looks like one of them stands in a text. */
export const idInText = new RegExp(`(?<![0-9a-z])[${alphabet}]{22}(?![0-9a-z])`, "g");

/** A code a person can type: groups without look-alike characters. */
export function newCode(): string {
  const text = [...randomBytes(12)].map((byte) => alphabet[byte % 32]).join("").toUpperCase();
  return `${text.slice(0, 4)}-${text.slice(4, 8)}-${text.slice(8)}`;
}

export const sha256 = (value: string | Uint8Array): string => createHash("sha256").update(value).digest("hex");
export const now = (): string => new Date().toISOString();

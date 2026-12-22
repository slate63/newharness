import { randomBytes, timingSafeEqual } from "node:crypto";
import type { ApiKey, KeyAccess } from "@newharness/protocol";
import { notFound, UserError } from "../errors.ts";
import type { Database, Row } from "../storage/database.ts";
import { newCode, newId, sha256 } from "../storage/ids.ts";
import type { Backoff } from "./backoff.ts";

const most = 50;
const minute = 60_000;
const form = /^nh_([0-9a-z]{12})_([\w-]{43})$/;

export type KeyOutcome = { ok: true; id: string; userId: string; access: KeyAccess } | { ok: false; problem: string; retryAfterSeconds?: number };

/** Keys for programs that use the server in someone's name. A key is shown once and kept only as a hash. */
export class ApiKeys {
  readonly #db: Database;
  readonly #backoff: Backoff;
  readonly #clock: () => number;
  readonly #countAddresses: boolean;
  constructor(db: Database, backoff: Backoff, clock: () => number, countAddresses: boolean) { this.#db = db; this.#backoff = backoff; this.#clock = clock; this.#countAddresses = countAddresses; }

  #key(row: Row): ApiKey {
    const iso = (value: unknown) => (value === null ? null : new Date(Number(value)).toISOString());
    return { id: String(row.id), name: String(row.name), start: `nh_${String(row.start)}`, access: row.access as KeyAccess, createdAt: iso(row.created_at) as string, lastUsedAt: iso(row.last_used_at), expiresAt: iso(row.expires_at) };
  }
  list(userId: string): ApiKey[] { return this.#db.all("SELECT * FROM api_keys WHERE user_id = ? AND ended = 0 ORDER BY created_at DESC, id DESC", userId).map((row) => this.#key(row)); }

  create(userId: string, input: { name: string; access: KeyAccess; expiresAt?: string | null | undefined }): ApiKey & { key: string } {
    const at = this.#clock();
    const expires = input.expiresAt ? Date.parse(input.expiresAt) : null;
    if (expires !== null && expires <= at) throw new UserError("invalid", "Choose an end date in the future.");
    if (this.list(userId).length >= most) throw new UserError("conflict", `You have ${most} API keys, which is the most one person can have. Remove one first.`);
    const start = newCode().replaceAll("-", "").toLowerCase();
    // As many random bits as a session has, so a fast hash is enough: there is nothing to try out that a person chose.
    const secret = randomBytes(32).toString("base64url");
    const id = newId();
    this.#db.run("INSERT INTO api_keys (id, user_id, name, start, secret_hash, access, created_at, expires_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)", id, userId, input.name, start, sha256(secret), input.access, at, expires);
    return { ...this.#key(this.#db.get("SELECT * FROM api_keys WHERE id = ?", id) as Row), key: `nh_${start}_${secret}` };
  }
  remove(userId: string, id: string): ApiKey {
    const row = this.#db.get("SELECT * FROM api_keys WHERE id = ? AND user_id = ? AND ended = 0", id, userId);
    if (!row) throw notFound("API key");
    this.#db.run("UPDATE api_keys SET ended = 1, name = '' WHERE id = ?", id);
    return this.#key(row);
  }
  endAll(userId: string): void { this.#db.run("UPDATE api_keys SET ended = 1, name = '' WHERE user_id = ? AND ended = 0", userId); }

  alive(id: string): boolean {
    return this.#db.get("SELECT 1 AS one FROM api_keys k JOIN users u ON u.id = k.user_id WHERE k.id = ? AND k.ended = 0 AND (k.expires_at IS NULL OR k.expires_at > ?) AND u.disabled = 0", id, this.#clock()) !== undefined;
  }

  /** The key behind a request. Wrong ones wait as wrong passwords do: for the key they name, and for the address where addresses can be told apart. */
  check(text: string, address: string): KeyOutcome {
    const [, start = "", secret = ""] = form.exec(text) ?? [];
    const row = start ? this.#db.get("SELECT * FROM api_keys WHERE start = ?", start) : undefined;
    const subjects = [...(row ? [`key:${start}`] : []), ...(this.#countAddresses ? [`key-address:${address}`] : [])];
    const wait = Math.max(0, ...subjects.map((subject) => this.#backoff.wait(subject)));
    if (wait > 0) { const retryAfterSeconds = Math.ceil(wait / 1000); return { ok: false, problem: `Too many wrong API keys. Try again in ${retryAfterSeconds} seconds.`, retryAfterSeconds }; }
    // The hashes are compared in the same time however much of them agrees.
    const right = timingSafeEqual(Buffer.from(sha256(secret), "hex"), Buffer.from(row ? String(row.secret_hash) : sha256("none"), "hex"));
    if (!row || !right) {
      for (const subject of subjects) this.#backoff.fail(subject);
      return { ok: false, problem: "That API key is wrong." };
    }
    // Whoever holds the whole key is not guessing, so a forgotten program does not make others at its address wait.
    if (!this.alive(String(row.id))) return { ok: false, problem: "This API key has been removed or has expired. Make a new one in Settings, under API." };
    // As with a password, the right one ends the count.
    for (const subject of subjects) this.#backoff.clear(subject);
    const at = this.#clock();
    if (at - Number(row.last_used_at ?? 0) > minute) this.#db.run("UPDATE api_keys SET last_used_at = ? WHERE id = ?", at, String(row.id));
    return { ok: true, id: String(row.id), userId: String(row.user_id), access: row.access as KeyAccess };
  }
}

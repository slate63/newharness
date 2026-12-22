import type { Database } from "../storage/database.ts";

const free = 5;
const longest = 15 * 60_000;
const forgetAfter = 24 * 3600_000;

/** Progressive waits after repeated failures, up to fifteen minutes. Never a permanent lock a stranger could cause. */
export class Backoff {
  readonly #db: Database;
  readonly #clock: () => number;
  constructor(db: Database, clock: () => number = Date.now) { this.#db = db; this.#clock = clock; }

  /** Milliseconds to wait, or 0. */
  wait(subject: string): number {
    const row = this.#db.get("SELECT blocked_until FROM sign_in_failures WHERE subject = ?", subject);
    return Math.max(0, Number(row?.blocked_until ?? 0) - this.#clock());
  }
  fail(subject: string): void {
    const now = this.#clock();
    const row = this.#db.get("SELECT count, updated_at FROM sign_in_failures WHERE subject = ?", subject);
    const count = row && now - Number(row.updated_at) < forgetAfter ? Number(row.count) + 1 : 1;
    const delay = count < free ? 0 : Math.min(longest, 5000 * 2 ** (count - free));
    this.#db.run("INSERT INTO sign_in_failures VALUES (?, ?, ?, ?) ON CONFLICT(subject) DO UPDATE SET count = excluded.count, blocked_until = excluded.blocked_until, updated_at = excluded.updated_at",
      subject, count, now + delay, now);
    this.#db.run("DELETE FROM sign_in_failures WHERE updated_at < ?", now - forgetAfter);
  }
  clear(subject: string): void { this.#db.run("DELETE FROM sign_in_failures WHERE subject = ?", subject); }
}

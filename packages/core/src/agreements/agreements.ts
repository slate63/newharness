import type { Database } from "../storage/database.ts";
import { now } from "../storage/ids.ts";

/** What one person agreed to, each with the hash of exactly what they were shown. When that changes, they have not agreed. */
export class Agreements {
  readonly #db: Database;
  constructor(db: Database) { this.#db = db; }
  agreed(kind: string, subject: string, hash: string): boolean {
    return this.#db.get("SELECT 1 AS one FROM agreements WHERE kind = ? AND subject = ? AND hash = ?", kind, subject, hash) !== undefined;
  }
  /** Replaces an earlier one. */
  agree(kind: string, subject: string, hash: string): void {
    this.#db.run("INSERT INTO agreements (kind, subject, hash, at) VALUES (?, ?, ?, ?) ON CONFLICT (kind, subject) DO UPDATE SET hash = excluded.hash, at = excluded.at", kind, subject, hash, now());
  }
  /** Whether there is one whose subject begins with this. */
  anyBelow(kind: string, start: string): boolean { return this.#db.get("SELECT 1 AS one FROM agreements WHERE kind = ? AND starts_with(subject, ?) LIMIT 1", kind, start) !== undefined; }
  forget(kind: string, subject: string): void { this.#db.run("DELETE FROM agreements WHERE kind = ? AND subject = ?", kind, subject); }
  /** All whose subject begins with this. */
  forgetBelow(kind: string, start: string): void { this.#db.run("DELETE FROM agreements WHERE kind = ? AND starts_with(subject, ?)", kind, start); }
}

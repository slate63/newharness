import { UserError } from "../errors.ts";
import type { Database } from "../storage/database.ts";

const msOfDay = 86_400_000, daysKept = 400;
/** Whose the searches of removed people are. No account has this id. */
const removed = "removed";

/** The day as it is in UTC, the same for everyone. */
const dayOf = (at: number) => new Date(at).toISOString().slice(0, 10);

/** Counts searches, for each person and day. */
export class WebUse {
  readonly #db: Database;
  constructor(db: Database) { this.#db = db; }

  thisMonth(): number {
    return Number(this.#db.get("SELECT COALESCE(SUM(searches), 0) AS sum FROM web_use WHERE day LIKE ?", `${dayOf(Date.now()).slice(0, 7)}-%`)?.sum);
  }
  today(userId: string): number {
    return Number(this.#db.get("SELECT searches FROM web_use WHERE user_id = ? AND day = ?", userId, dayOf(Date.now()))?.searches ?? 0);
  }
  /** Counts one search before it is sent, or refuses it. Nothing else runs in between, so searches made at once cannot pass a limit. */
  take(userId: string, { searchesPerMonth, searchesPerPersonPerDay }: { searchesPerMonth: number; searchesPerPersonPerDay: number }): void {
    this.#db.transaction(() => {
      if (this.thisMonth() >= searchesPerMonth) {
        const month = new Date().toLocaleString("en-US", { month: "long", timeZone: "UTC" });
        throw new UserError("refused", `This server's ${searchesPerMonth.toLocaleString("en-US")} searches for ${month} are used up. The administrator can raise the limit.`);
      }
      if (this.today(userId) >= searchesPerPersonPerDay) throw new UserError("refused", `Your ${searchesPerPersonPerDay.toLocaleString("en-US")} searches for today are used up. They start again at midnight UTC.`);
      this.#db.run("INSERT INTO web_use VALUES (?, ?, 1) ON CONFLICT (user_id, day) DO UPDATE SET searches = web_use.searches + 1", userId, dayOf(Date.now()));
    });
  }
  /** Keeps a removed person's searches in the month's sum, without saying whose they were. */
  remove(userId: string): void {
    this.#db.transaction(() => {
      this.#db.run("INSERT INTO web_use SELECT ?, day, searches FROM web_use WHERE user_id = ? ON CONFLICT (user_id, day) DO UPDATE SET searches = web_use.searches + excluded.searches", removed, userId);
      this.#db.run("DELETE FROM web_use WHERE user_id = ?", userId);
    });
  }
  forgetOld(): void { this.#db.run("DELETE FROM web_use WHERE day < ?", dayOf(Date.now() - daysKept * msOfDay)); }
}

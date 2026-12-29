import type { Start } from "@newharness/protocol";
import { UserError } from "../errors.ts";
import type { Services } from "../server/services.ts";
import { DatabaseError, jsonFor } from "../storage/database.ts";
import type { UserSpace, UserSpaces } from "../users/space.ts";
import { type Arrival, describeArrivals } from "./content.ts";
import type { Starts } from "./starts.ts";

/** One thing that is new. `key` tells it from all others of the same start, so that nothing starts work twice. */
export type News = Arrival & { key: string };
export type Looked = {
  /** Where things stand now, for the next look. The same object as before when nothing changed. */
  state: unknown;
  /** Whether what is new is the person's own, private material. */
  private: boolean;
  news: News[];
  /** The least time to the next look. */
  waitMs?: number;
  /** Why it cannot look now. That is no failure: what was known stays, and it looks again. */
  held?: string;
  /** Why there is nothing to look at any more. The start is switched off. */
  gone?: string;
};
/** A kind of thing that is asked regularly whether something is new. */
export type WatchSource = {
  /** Where it asks, or null when it asks nobody else. Each host is asked one thing at a time. */
  host(start: Start, space: UserSpace): string | null;
  /** `state` is null at the first look, which only notes where things stand. What it throws counts as a failure, with its words. */
  look(space: UserSpace, start: Start, state: unknown): Promise<Looked>;
  /** Throws when this cannot be watched, before a start is saved. */
  refuse?(space: UserSpace, start: Pick<Start, "when" | "enabled">): Promise<void>;
};
type Kind = Start["when"]["kind"];
type Due = { space: UserSpace; id: string; at: number; host: string | null; source: WatchSource };

const minute = 60_000, day = 24 * 60 * minute;
const mostRequests = 2, mostFailures = 10;
const everyMs = ({ when }: Pick<Start, "when">): number => ("everyMinutes" in when ? when.everyMinutes : 1) * minute;
/** What is watched, without how often. */
const watched = ({ when }: Pick<Start, "when">): string => JSON.stringify({ ...when, everyMinutes: 0, settleSeconds: 0 });

/** Looks regularly for what starts work: in turn, two hosts at once, and one thing at a time on each. All it knows stands in `start_state`. */
export class Watcher {
  readonly #starts: Starts;
  readonly #log: (line: string) => void;
  readonly #sources = new Map<Kind, WatchSource>();
  /** By person and start. */
  readonly #looking = new Set<string>();
  /** Hosts that are being asked. "" stands for all that is on this server. */
  readonly #hosts = new Set<string>();
  #waiting: Due[] = [];
  #closed = false;
  /** Told when a start was switched off. */
  switchedOff: () => void = () => {};
  constructor(starts: Starts, log: (line: string) => void) { this.#starts = starts; this.#log = log; }

  register(kind: Kind, source: WatchSource): void { this.#sources.set(kind, source); }
  close(): void { this.#closed = true; this.#waiting = []; }

  async refuse(space: UserSpace, start: Pick<Start, "when" | "enabled">): Promise<void> { await this.#sources.get(start.when.kind)?.refuse?.(space, start); }
  /** After a start was saved. One that is new, was off or watched something else begins with where things stand now. */
  saved(space: UserSpace, before: Start | undefined, start: Start): void {
    if (!this.#sources.has(start.when.kind)) return;
    if (before?.enabled && watched(before) === watched(start)) space.db.run("UPDATE start_state SET next_at = LEAST(next_at, ?), body = (body::jsonb - 'lookFailures')::text WHERE start_id = ?", Date.now() + everyMs(start), start.id);
    else space.db.run("UPDATE start_state SET next_at = 0, body = (body::jsonb - 'watch' - 'lookFailures')::text WHERE start_id = ?", start.id);
  }

  /** From the clock of the jobs. */
  tick(spaces: readonly UserSpace[], at: number): void {
    if (this.#closed || !this.#sources.size) return;
    const due: Due[] = [];
    for (const space of spaces) {
      // One person's trouble does not hold up the others.
      try {
        for (const row of space.db.all(
          "SELECT s.id, s.body, coalesce(t.next_at, 0) AS next_at FROM schedules s LEFT JOIN start_state t ON t.start_id = s.id WHERE coalesce(t.next_at, 0) <= ?", at,
        )) {
          // Those that watch nothing are always due here. An old one does not say what it waits for: it only repeats.
          const { enabled, when } = JSON.parse(String(row.body)) as Pick<Start, "enabled"> & Partial<Pick<Start, "when">>, source = when && this.#sources.get(when.kind);
          if (!enabled || !source) continue;
          const start = this.#starts.get(space, String(row.id));
          due.push({ space, id: start.id, at: Number(row.next_at), source, host: source.host(start, space) });
        }
      } catch (error) { this.#say(space, error); }
    }
    this.#waiting = due.sort((a, b) => a.at - b.at);
    this.#next();
  }
  #say(space: UserSpace, error: unknown): void { if (!this.#closed) this.#log(`Watching for account ${space.id}: ${error instanceof Error ? (error.stack ?? error.message) : String(error)}`); }

  #next(): void {
    if (this.#closed) return;
    this.#waiting = this.#waiting.filter((due) => {
      const name = `${due.space.id} ${due.id}`, host = due.host ?? "";
      if (this.#looking.has(name)) return false;
      if (this.#hosts.has(host) || (host && [...this.#hosts].filter(Boolean).length >= mostRequests)) return true;
      this.#looking.add(name);
      this.#hosts.add(host);
      void this.#look(due).catch((error: unknown) => this.#say(due.space, error)).finally(() => {
        this.#looking.delete(name);
        this.#hosts.delete(host);
        this.#next();
      });
      return false;
    });
  }

  /** The start, while it is still there, on, and watches the same. */
  #still(space: UserSpace, start: Pick<Start, "id" | "when">): Start | undefined {
    if (this.#closed) return undefined;
    try {
      const now = this.#starts.get(space, start.id);
      return now.enabled && watched(now) === watched(start) ? now : undefined;
    } catch (error) { if (error instanceof UserError) return undefined; throw error; }
  }
  async #look({ space, id, source }: Due): Promise<void> {
    const start = this.#starts.get(space, id);
    if (!start.enabled) return;
    const { watch = null, lookFailures = 0 } = JSON.parse(String(space.db.get("SELECT body FROM start_state WHERE start_id = ?", id)?.body ?? "{}")) as { watch?: unknown; lookFailures?: number };
    let found: Looked | undefined, problem = "";
    try { found = await source.look(space, start, watch); } catch (error) {
      // Not the fault of what is watched. The next look at the clock tries again.
      if (error instanceof DatabaseError) throw error;
      if (!(error instanceof UserError)) this.#say(space, error);
      problem = error instanceof UserError ? error.message : "Something went wrong inside the server.";
    }
    const now = this.#still(space, start);
    if (!now) return;
    const every = everyMs(now);
    if (!found) {
      const failures = lookFailures + 1;
      if (failures >= mostFailures) this.#switchOff(space, now, problem);
      else this.#note(space, now, Math.max(every, Math.min(day, every * 2 ** (failures - 1))), problem, { lookFailures: failures });
      return;
    }
    if (found.gone !== undefined) { this.#switchOff(space, now, found.gone); return; }
    const wait = Math.max(every, found.waitMs ?? 0);
    if (found.held !== undefined) { this.#note(space, now, wait, found.held, {}); return; }
    const { state, news } = found, isPrivate = found.private;
    // Together, so that a server that stops here neither forgets what came in nor starts work for it twice.
    space.db.transaction(() => {
      this.#note(space, now, wait, "", { lookFailures: 0, ...(state === watch ? {} : { watch: state }) });
      const fresh = watch === null ? [] : news.filter(({ key }) => !this.#starts.known(space, id, key));
      if (!fresh.length) return;
      this.#starts.remember(space, id, fresh.map(({ key }) => key));
      this.#starts.begin(space, this.#starts.get(space, id), { by: "outside", content: describeArrivals(fresh), private: isPrivate });
    });
  }
  #note(space: UserSpace, start: Start, wait: number, problem: string, change: { watch?: unknown; lookFailures?: number }): void {
    space.db.run(
      "INSERT INTO start_state VALUES (?, ?, 0, ?) ON CONFLICT(start_id) DO UPDATE SET next_at = excluded.next_at, body = (start_state.body::jsonb || excluded.body::jsonb)::text",
      start.id, Date.now() + wait, jsonFor(change),
    );
    this.#starts.setProblem(space, start.id, problem);
  }
  #switchOff(space: UserSpace, start: Start, reason: string): void {
    this.#starts.switchOff(space, start, `${start.name} is switched off: ${reason}`);
    this.switchedOff();
  }
}

/** Kept for each server, because several can run in one process. */
const known = new WeakMap<UserSpaces, Watcher>();
export function provideWatcher({ config, spaces }: Pick<Services, "config" | "spaces">, starts: Starts): Watcher {
  const watcher = new Watcher(starts, config.log);
  known.set(spaces, watcher);
  return watcher;
}
export function watcherOf({ spaces }: Pick<Services, "spaces">): Watcher {
  const watcher = known.get(spaces);
  if (!watcher) throw new Error("The watcher is not there yet.");
  return watcher;
}

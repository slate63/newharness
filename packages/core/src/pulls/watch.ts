import type { Pull, PullFacts } from "@newharness/protocol";
import { UserError } from "../errors.ts";
import { WaitError } from "../git-hosts/request.ts";
import type { Services } from "../server/services.ts";
import type { UserSpace, UserSpaces } from "../users/space.ts";
import { type KeptPull, pulls, type Pulls } from "./pulls.ts";
import { shownToPerson } from "./strangers.ts";

export type PullNews = "failed" | "passed" | "remark" | "merged" | "closed";
type NewsHandler = (space: UserSpace, pull: KeptPull, news: PullNews) => void;
type Watched = { space: UserSpace; id: string; /** When the host is asked next. */ next: number; shownUntil: number; failures: number; isAsking: boolean };

const second = 1000, minute = 60 * second, day = 24 * 60 * minute;
const most = 20, tickEvery = 5 * second, shownFor = 30 * second, endsAfter = 14 * day, longestAway = 30 * minute;

/** How long until the host is asked again, when it answered. Nobody outside can call a server at home, so it has to ask. */
export function untilNext({ checks, changedAt, checkedAt }: Pick<KeptPull, "checks" | "changedAt" | "checkedAt">, isShown: boolean, now: number): number {
  if (isShown) return 20 * second;
  if (now - Date.parse(changedAt ?? checkedAt) > day) return 30 * minute;
  return checks.some(({ state }) => state === "running" || state === "waiting") ? minute : 5 * minute;
}
/** 5, 10, 20 and then 30 minutes, when it did not. */
export const untilRetry = (failures: number): number => Math.min(longestAway, 5 * minute * 2 ** (failures - 1));

type Seen = Pick<PullFacts, "state" | "headCommit" | "checks" | "threads">;
export const hasPassed = ({ checks }: Seen): boolean => checks.some(({ state }) => state === "passed") && checks.every(({ state }) => state === "passed" || state === "skipped");
/** What a person wants to be told of, with the name of the check or the beginning of the remark. What the account of the token wrote is no news. */
export function newsOf(before: Seen, after: Seen, account: string): { news: PullNews; text: string }[] {
  if (after.state !== "open") return before.state === "open" ? [{ news: after.state, text: "" }] : [];
  const isSame = before.headCommit === after.headCommit, found: { news: PullNews; text: string }[] = [];
  const failed = after.checks.filter(({ id, state }) => state === "failed" && !(isSame && before.checks.some((check) => check.id === id && check.state === "failed")));
  if (failed.length) found.push({ news: "failed", text: failed.map(({ name }) => name).join(", ") });
  else if (hasPassed(after) && !(isSame && hasPassed(before))) found.push({ news: "passed", text: "" });
  const known = new Set(before.threads.flatMap(({ comments }) => comments.map(({ id }) => id)));
  const remarks = after.threads.flatMap(({ comments }) => comments).filter(({ id, author }) => !known.has(id) && author.toLowerCase() !== account.toLowerCase());
  const newest = remarks.toSorted((one, other) => one.at.localeCompare(other.at)).at(-1);
  if (newest) found.push({ news: "remark", text: `${newest.author}: ${newest.text}` });
  return found;
}

const said: Record<PullNews, string> = { failed: "A check failed.", passed: "All checks passed.", remark: "There is a new remark.", merged: "It was merged.", closed: "It was closed." };

/** Asks the hosts again and again for the pull requests that somebody wants to be told of. Which ones is kept with them, so a restart ends nothing. */
export class PullWatch {
  readonly #s: Services;
  readonly #pulls: Pulls;
  readonly #watched = new Map<string, Watched>();
  readonly #handlers: NewsHandler[] = [];
  #timer: NodeJS.Timeout | undefined;
  constructor(services: Services, kept: Pulls) {
    this.#s = services;
    this.#pulls = kept;
    kept.onTaken((space, before, after, byPerson) => { this.#taken(space, before, after, byPerson); });
  }

  onNews(handler: NewsHandler): void { this.#handlers.push(handler); }
  start(): void {
    for (const { id } of this.#s.accounts.users()) {
      const space = this.#s.spaces.get(id);
      for (const pull of this.#pulls.watched(space)) this.#add(space, pull.id);
    }
    this.#timer = setInterval(() => { this.tick(); }, tickEvery).unref();
  }
  close(): void { clearInterval(this.#timer); this.#watched.clear(); }
  forget(userId: string): void { for (const [key, { space }] of this.#watched) if (space.id === userId) this.#watched.delete(key); }

  #key(space: UserSpace, id: string): string { return `${space.id} ${id}`; }
  #add(space: UserSpace, id: string, next = 0): void { this.#watched.set(this.#key(space, id), { space, id, next, shownUntil: 0, failures: 0, isAsking: false }); }

  async set(space: UserSpace, id: string, on: boolean): Promise<Pull> {
    const pull = this.#pulls.kept(space, id);
    if (!on || pull.watching) return this.#pulls.shown(space, on ? pull : this.end(space, pull));
    if (pull.state !== "open") throw new UserError("invalid", "This pull request is not open any more.");
    const checkMost = (): void => { if (this.#pulls.watched(space).length >= most) throw new UserError("refused", `You are watching ${most} pull requests. Stop one first.`); };
    checkMost();
    // What is there already is no news.
    const fresh = await this.#pulls.refresh(space, id);
    checkMost();
    if (fresh.state !== "open") return this.#pulls.shown(space, fresh);
    const kept = this.#pulls.keep(space, { ...fresh, watching: true });
    this.#add(space, id, Date.now() + untilNext(kept, true, Date.now()));
    return this.#pulls.shown(space, kept);
  }
  end(space: UserSpace, pull: KeptPull): KeptPull {
    this.#watched.delete(this.#key(space, pull.id));
    return pull.watching ? this.#pulls.keep(space, { ...pull, watching: false, fixing: pull.fixing?.alone ? null : pull.fixing, round: undefined, tries: undefined, triedAt: undefined }) : pull;
  }

  /** A page shows it. It asks again before this ends. */
  shown(space: UserSpace, id: string): void {
    const watched = this.#watched.get(this.#key(space, id));
    if (!watched) return;
    const now = Date.now(), wasShown = watched.shownUntil > now;
    watched.shownUntil = now + shownFor;
    if (!wasShown && watched.failures === 0) watched.next = Math.min(watched.next, now + untilNext(this.#pulls.kept(space, id), true, now));
  }

  /** Begins to ask for all whose time has come. */
  tick(now = Date.now()): void {
    for (const watched of this.#watched.values()) if (!watched.isAsking && watched.next <= now) void this.#look(watched);
  }
  async #look(watched: Watched): Promise<void> {
    const { space, id } = watched, key = this.#key(space, id);
    watched.isAsking = true;
    try {
      const before = this.#pulls.kept(space, id);
      if (Date.now() - Date.parse(before.changedAt ?? before.checkedAt) > endsAfter) { this.end(space, before); return; }
      const after = await this.#pulls.refresh(space, id, false);
      watched.failures = 0;
      watched.next = Date.now() + untilNext(after, watched.shownUntil > Date.now(), Date.now());
    } catch (error) {
      // Its workspace was deleted, or its owner.
      if (!this.#isThere(space, id)) { this.#watched.delete(key); return; }
      if (error instanceof WaitError) { watched.next = Date.now() + Math.max(error.waitMs, minute); return; }
      watched.next = Date.now() + untilRetry(++watched.failures);
      if (!(error instanceof UserError)) this.#s.config.log(`Watching a pull request: ${error instanceof Error ? (error.stack ?? error.message) : String(error)}`);
    } finally { watched.isAsking = false; }
  }
  #isThere(space: UserSpace, id: string): boolean { try { return this.#s.spaces.get(space.id) === space && this.#pulls.kept(space, id).watching; } catch { return false; } }

  /** Whoever asked the host, the news of a watched one are the same. Somebody who asked with a click sees them, and is not told. */
  #taken(space: UserSpace, before: KeptPull, after: KeptPull, byPerson: boolean): void {
    if (!before.watching) return;
    const news = newsOf(before, after, this.#pulls.accountOf(space, after));
    if (after.state !== "open") this.end(space, after);
    for (const { news: what, text } of news) {
      if (!byPerson) this.tell(space, after, said[what], text);
      for (const handler of this.#handlers) handler(space, after, what);
    }
  }
  tell(space: UserSpace, pull: KeptPull, state: string, text: string): void {
    const { number, title, conversationId } = shownToPerson(pull), isThere = conversationId !== null && space.has(conversationId);
    this.#s.engine.notices.tell(space, { kind: "pull", ...(isThere && { conversationId }), title: `#${number} ${title}`, state, text: shownToPerson({ ...pull, title: text }).title });
  }
}

/** Kept for each server, because several can run in one process. */
const made = new WeakMap<UserSpaces, PullWatch>();
export function pullWatch(services: Services): PullWatch {
  const found = made.get(services.spaces) ?? new PullWatch(services, pulls(services));
  made.set(services.spaces, found);
  return found;
}

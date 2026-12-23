import type { NoticeKind, PushedEvent } from "@newharness/protocol";
import type { Services } from "../server/services.ts";
import { newId } from "../storage/ids.ts";
import { type Bus, deliver } from "../users/bus.ts";
import type { UserSpace } from "../users/space.ts";
import { mostText, mostTitle, oneLine, onlyFixedWords, runEnded, untitled } from "./texts.ts";

/** Something a person may want to know while they look elsewhere. */
export type Notice = {
  kind: NoticeKind; conversationId?: string; title: string;
  /** Says only that there is something. */
  state: string;
  /** What it says; empty when there is no more than `state`. */
  text: string;
};
/** `private`: nothing but the fixed words may leave the server. */
export type AwayNotice = Notice & { id: string; private: boolean };
export type EndedRun = {
  conversationId: string; began: number;
  /** By the person. */
  stopped: boolean;
  /** An API key began it, and nobody wrote into it from a browser. */
  quiet: boolean;
  /** It was the work of a job, which tells for itself. */
  job: boolean;
  /** The number of steps, when it was paused after so many. */
  limit: number | null;
};
type Connected = Pick<Services, "engine" | "spaces" | "config">;
type AwayHandler = (space: UserSpace, notice: AwayNotice) => void | Promise<void>;

/** A person waits for a shorter reply where they are. */
const shortest = 5000;
/** So long after its end somebody may still turn to it, or a new reply may begin. */
const settling = 2000;
/** After that long a message in a page counts as not seen. */
const unseen = 180_000;
/** One conversation tells of a reply once in this time. */
const apart = 30_000;
const mostRemembered = 1000;

/**
 * Decides who is told that something happened, from what the pages report. Everything is asked for one person: their conversations, their pages and
 * their settings. Nothing here fails for whoever calls it, because the work it tells of is over or goes on without it.
 */
export class Notices {
  readonly #bus: Bus;
  #services: Connected | undefined;
  #closed = false;
  readonly #handlers = new Set<AwayHandler>();
  /** What is about to be told of replies that just ended, by conversation. */
  readonly #ending = new Map<string, NodeJS.Timeout>();
  /** What was shown in a page and may not have been seen, by the id of the notice. */
  readonly #shown = new Map<string, NodeJS.Timeout>();
  /** The newest notices, oldest first. `about` names the person and the conversation. */
  readonly #told = new Map<string, { about: string | undefined; gone: boolean }>();
  /** When each conversation last told of a reply. */
  readonly #replies = new Map<string, number>();

  constructor(bus: Bus) { this.#bus = bus; }
  /** Called once by the feature. Before that nothing is told, so an engine in a test needs none of it. */
  connect(services: Connected): void { this.#services = services; }

  #log(error: unknown): void { this.#services?.config.log(`Notifications: ${error instanceof Error ? (error.stack ?? error.message) : String(error)}`); }
  /** Whatever goes wrong in it is logged. Without services, and once closed, nothing is done at all. */
  #quietly(work: (services: Connected) => void): void {
    if (this.#closed || !this.#services) return;
    try { work(this.#services); } catch (error) { this.#log(error); }
  }
  #later(timers: Map<string, NodeJS.Timeout>, key: string, wait: number, work: (services: Connected) => void): void {
    clearTimeout(timers.get(key));
    timers.set(key, setTimeout(() => { timers.delete(key); this.#quietly(work); }, wait).unref());
  }
  #about(space: UserSpace, conversationId: string): string { return `${space.id} ${conversationId}`; }
  /** Whether the person still has an account, and the conversation. */
  #isThere({ spaces }: Connected, space: UserSpace, conversationId: string | undefined): boolean {
    try { if (spaces.get(space.id) !== space) return false; } catch { return false; }
    return conversationId === undefined || space.has(conversationId);
  }

  /** At the end of every run that is no helper's. */
  ended(space: UserSpace, run: EndedRun): void {
    this.#quietly((services) => { this.#markUnread(services, space, run.conversationId); });
    this.#quietly(() => {
      const about = this.#about(space, run.conversationId);
      // What ended just before is old news, whatever this one was.
      clearTimeout(this.#ending.get(about));
      this.#ending.delete(about);
      if (run.job || run.quiet || run.stopped || Date.now() - run.began < shortest) return;
      this.#later(this.#ending, about, settling, (services) => {
        if (!this.#isThere(services, space, run.conversationId) || services.engine.isRunning(run.conversationId)) return;
        const { title } = space.conversation(run.conversationId);
        this.tell(space, { kind: "reply", conversationId: run.conversationId, title, ...runEnded(space.storeFor(run.conversationId).path(run.conversationId), run.began, run.limit) });
      });
    });
  }

  /** Whatever ended there, unless a page looks at it right now. The conversation of a job is not in the list, and the job tells for itself. */
  #markUnread(services: Connected, space: UserSpace, id: string): void {
    if (!this.#isThere(services, space, id) || this.#bus.looksAt(space.id, id)) return;
    if (!space.db.get("SELECT 1 AS one FROM jobs WHERE conversation_id = ?", id)) this.#setUnread(services, space, id, true);
  }
  /** Every page is told of a change. The conversation keeps its place in the list. */
  #setUnread({ engine }: Connected, space: UserSpace, id: string, unread: boolean): void {
    if ((space.conversation(id).unread ?? false) === unread) return;
    space.storeFor(id).update(id, { unread });
    engine.announce(space, id);
  }

  tell(space: UserSpace, notice: Notice): void {
    this.#quietly((services) => {
      const { conversationId } = notice;
      if (!this.#isThere(services, space, conversationId)) return;
      if (conversationId !== undefined && this.#bus.looksAt(space.id, conversationId)) return;
      const about = conversationId === undefined ? undefined : this.#about(space, conversationId);
      if (notice.kind === "reply" && about !== undefined && !this.#mayTellReply(about)) return;

      const isPrivate = conversationId !== undefined && space.conversation(conversationId).incognito;
      const said = isPrivate ? onlyFixedWords(notice) : notice;
      const away: AwayNotice = { ...said, id: newId(), private: isPrivate, title: oneLine(said.title, mostTitle) || untitled, state: oneLine(said.state, mostText), text: oneLine(said.text, mostText) };
      this.#told.set(away.id, { about, gone: false });
      for (const [oldest] of this.#told) { if (this.#told.size <= mostRemembered) break; this.#told.delete(oldest); }

      const inUse = this.#bus.inUse(space.id);
      if (!inUse.length) {
        this.#toBrowsers(space, away);
        this.#toAway(space, away);
        return;
      }
      const event = this.#event(space, away, "toast");
      for (const page of inUse) deliver(page, event);
      this.#later(this.#shown, away.id, unseen, (still) => {
        if (!this.#isThere(still, space, conversationId)) return;
        // A browser shows one for each conversation, so an older one would take the place of a newer.
        if (!this.#bus.inUse(space.id).length && this.#isNewest(away.id, about)) this.#toBrowsers(space, away);
        this.#toAway(space, away);
      });
    });
  }
  #mayTellReply(about: string): boolean {
    const at = Date.now();
    for (const [key, last] of this.#replies) if (at - last >= apart) this.#replies.delete(key);
    if (this.#replies.has(about)) return false;
    this.#replies.set(about, at);
    return true;
  }
  #isNewest(id: string, about: string | undefined): boolean { return about === undefined || [...this.#told].findLast(([, entry]) => entry.about === about)?.[0] === id; }
  #event(space: UserSpace, { id, kind, title, state, text, conversationId }: AwayNotice, show: "notice" | "toast"): PushedEvent {
    return { type: "notification", id, kind, show, title, body: (space.settings().noticeText && text) || state, ...(conversationId === undefined ? {} : { conversationId }) };
  }
  #toBrowsers(space: UserSpace, notice: AwayNotice): void {
    const event = this.#event(space, notice, "notice");
    for (const page of this.#bus.lastOfEachSession(space.id)) deliver(page, event);
  }
  #toAway(space: UserSpace, notice: AwayNotice): void {
    for (const handler of this.#handlers) void (async () => handler(space, { ...notice }))().catch((error: unknown) => { this.#log(error); });
  }

  /** A page of the person looks at it now, so there is nothing in it they have not seen. */
  looked(space: UserSpace, conversationId: string): void {
    this.#quietly((services) => { if (this.#isThere(services, space, conversationId)) this.#setUnread(services, space, conversationId, false); });
    this.seen(space, conversationId);
  }
  /** Somebody answered or looked. Every page takes back what it shows of that conversation. */
  seen(space: UserSpace, conversationId: string): void {
    this.#quietly(() => {
      const about = this.#about(space, conversationId);
      for (const [id, entry] of this.#told) {
        if (entry.about !== about) continue;
        entry.gone = true;
        clearTimeout(this.#shown.get(id));
        this.#shown.delete(id);
      }
      if (space.has(conversationId)) this.#bus.toUser(space.id, { type: "notification.gone", conversationId });
    });
  }
  /** Called for what nobody at a page has seen, whatever the person's settings for browsers are. Returns what ends it. */
  onAway(handler: AwayHandler): () => void { this.#handlers.add(handler); return () => { this.#handlers.delete(handler); }; }
  /** Whether it was looked at or answered since. Known for the newest thousand. */
  isGone(id: string): boolean { return this.#told.get(id)?.gone === true; }

  /** Ends the timers. */
  close(): void {
    this.#closed = true;
    for (const timers of [this.#ending, this.#shown]) { for (const timer of timers.values()) clearTimeout(timer); timers.clear(); }
  }
}

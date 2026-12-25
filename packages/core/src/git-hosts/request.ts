import { hostMatches, type Purpose } from "@newharness/nethelper";
import { setTimeout as wait } from "node:timers/promises";
import { Turns } from "../archive/turns.ts";
import { portOf } from "../connectors/config.ts";
import { UserError } from "../errors.ts";
import { secondsToWait, within } from "../online/fetch-page.ts";
import type { Services } from "../server/services.ts";
import { today } from "../storage/settings.ts";
import type { UserSpace } from "../users/space.ts";
import type { HostAdapter, HostReply, HostRequest, SignIn } from "./types.ts";

export type HostPurpose = Extract<Purpose, "git" | "plugin">;
/** Whom a request is for, where it goes and what may be sent along. */
export type Way = { space: UserSpace; address: URL; adapter: Pick<HostAdapter, "name" | "base" | "headers">; signIn: SignIn | undefined; purpose: HostPurpose; signal: AbortSignal };
type Sent = Parameters<HostRequest>[1] & {
  mostBytes: number;
  /** The first answer comes back as it is, also a refusal or one that leads on. For finding out what kind of host it is. */
  asIs?: boolean;
};
/** `end` lets go of an answer that is not read to its end. */
export type Reply = { status: number; headers: Headers; body: AsyncIterable<Uint8Array>; end: () => Promise<void> };
type Needs = Pick<Services, "fetchFor" | "mayReach" | "network" | "settings" | "config">;
export type Waits = { withoutProgressMs: number; betweenChangesMs: number };

const mostRedirects = 3, longestWaitMs = 86_400_000, waitWithoutWordMs = 60_000, largestRefusal = 100_000;
/** For every answer that has no limit of its own. */
export const largestAnswer = 5_000_000;

/** The host asks to be left alone for a while. */
export class WaitError extends UserError {
  readonly waitMs: number;
  constructor(message: string, waitMs: number) { super("unavailable", message); this.waitMs = waitMs; }
}
export const refusedToken = "The git host refused the token. It may have ended. Enter a new one.";
export const unknownRepository = () => new UserError("not-found", "The git host does not know this repository, or the token may not see it.");

/** The least time to the next request that an answer asks for, or 0. */
export function waitOf(headers: Headers): number {
  const poll = Number(headers.get("x-poll-interval") ?? 0), after = secondsToWait({ headers }) ?? 0;
  // GitLab leaves out the "x-".
  const until = ["x-ratelimit", "ratelimit"].map((name) => (headers.get(`${name}-remaining`) === "0" ? Number(headers.get(`${name}-reset`)) * 1000 - Date.now() : 0));
  return Math.min(longestWaitMs, Math.max(0, ...[poll * 1000, after * 1000, ...until].filter(Number.isFinite)));
}

/** The host with its port, as the network helper names it. */
const placeOf = (url: URL) => `${url.hostname.replace(/\.$/, "")}:${portOf(url)}`;
const sizeOf = (bytes: number) => (bytes < 1_000_000 ? `${bytes.toLocaleString("en-US")} bytes` : `${Math.floor(bytes / 1_000_000)} MB`);

/** GitHub names what is missing as `pull_requests=write,contents=read; issues=write`: any one of the groups is enough. */
function missingRight(headers: Headers): string {
  const wanted = headers.get("x-accepted-github-permissions")?.split(";")[0] ?? "";
  const rights = wanted.split(",").flatMap((each) => { const [, name, level] = /^\s*([a-z_]{1,50})=(read|write|admin)\s*$/.exec(each) ?? []; return name ? [`${name.charAt(0).toUpperCase()}${name.slice(1).replaceAll("_", " ")}, ${level}`] : []; });
  return `The token may not do this.${rights.length ? ` It needs: ${rights.join("; ")}.` : ""}`;
}

/** What a request that failed on its way means. The network helper gives its reason as the cause. */
export function problemOf(error: unknown, host: string): Error {
  if (error instanceof UserError) return error;
  for (let cause = error, depth = 0; cause instanceof Error && depth < 5; cause = cause.cause, depth++) {
    if (cause.message.includes(" private address")) return new UserError("refused", `${host} is a private address the administrator has not listed.`);
    if (cause.message.includes(" offline switch ")) return new UserError("unavailable", "The server's offline mode is on.");
    if (/CERT|SELF_SIGNED|UNABLE_TO_VERIFY/.test(String((cause as NodeJS.ErrnoException).code ?? ""))) return new UserError("unavailable", `${host} has no valid certificate.`);
  }
  return new UserError("unavailable", `${host} does not answer.`);
}

/**
 * The only way to a git host's interface. For each person and host one request runs at a time, and the network helper lets the host through only
 * while it runs. An answer counts as running until it is read, let go of, or 30 seconds have passed without a further piece.
 */
export class HostRequests {
  readonly #services: Needs;
  readonly #waits: Waits;
  readonly #open = new Set<{ purpose: HostPurpose; host: string }>();
  readonly #turns = new Turns(Number.POSITIVE_INFINITY);
  /** By person, host and account: when it may be asked again. */
  readonly #paused = new Map<string, number>();
  /** By person and host: when the last change was sent. */
  readonly #changed = new Map<string, number>();
  readonly #closing = new AbortController();
  /** Told when a host refuses the token of a sign-in. */
  refused: (space: UserSpace, signIn: SignIn) => void = () => {};
  constructor(services: Needs, waits: Partial<Waits> = {}) {
    this.#services = services;
    this.#waits = { withoutProgressMs: 30_000, betweenChangesMs: 1000, ...waits };
  }

  hosts(purpose: HostPurpose): string[] { return [...new Set([...this.#open].filter((each) => each.purpose === purpose).map(({ host }) => host))]; }
  /** Forgets what hosts asked of a person. */
  forget(userId: string): void { for (const kept of [this.#paused, this.#changed]) for (const key of kept.keys()) if (key.startsWith(`${userId} `)) kept.delete(key); }
  close(): void { this.#closing.abort(); }

  ask(way: Way): (path: string, init?: Partial<Sent>) => Promise<HostReply> {
    return async (path, init = {}) => {
      const most = init.mostBytes ?? largestAnswer, { fromEnd = false } = init;
      const { status, headers, body } = await this.send(way, path, { ...init, mostBytes: fromEnd ? most * 10 : most });
      const pieces: Uint8Array[] = [];
      let size = 0;
      for await (const piece of body) {
        pieces.push(piece);
        size += piece.length;
        // Only the end is kept: what stands before the last `most` bytes is let go of while the rest still comes.
        while (fromEnd && pieces.length > 1 && size - (pieces[0]?.length ?? 0) >= most) size -= pieces.shift()?.length ?? 0;
      }
      const all = Buffer.concat(pieces);
      return { status, headers, body: fromEnd && all.length > most ? all.subarray(all.length - most) : all };
    };
  }

  async send(way: Way, path: string, { method = "GET", body, accept, tag, mostBytes, anywhere = false, asIs = false }: Sent): Promise<Reply> {
    const { space, address, adapter, signIn, purpose } = way, base = adapter.base(address.origin), first = new URL(base + path);
    // Dots in a name would lead to another place of the interface than the one that was meant.
    if (/\/(?:\.|%2e){1,2}(?=[/?#]|$)|\\/i.test(path) || !first.href.startsWith(`${base}/`)) throw new UserError("invalid", "That is not a name a git host knows.");
    if (signIn && new URL(signIn.address).origin !== address.origin) throw new UserError("refused", "This sign-in belongs to another git host.");
    if (!this.#services.mayReach(space.id, address.hostname, portOf(address))) throw new UserError("refused", `${address.hostname} is not on the administrator's list of hosts. Ask them to add it.`);

    const place = `${space.id} ${first.origin}`, account = `${place} ${signIn?.id ?? ""}`;
    const over = new AbortController(), signal = AbortSignal.any([way.signal, over.signal, this.#closing.signal]);
    const endTurn = await this.#turns.take(place, signal, () => signal.reason as Error);
    const opened = { purpose, host: "" };
    let at = first, ended: Promise<void> | undefined;
    const end = () => (ended ??= (async () => {
      clearTimeout(timer);
      this.#open.delete(opened);
      over.abort();
      try { await this.#services.network.apply(); } catch (error) { this.#services.config.log(`Git hosts: ${String(error)}`); } finally { endTurn(); }
    })());
    const timer = setTimeout(() => void end(), this.#waits.withoutProgressMs);
    // Also when nobody reads the answer any more.
    signal.addEventListener("abort", () => void end(), { once: true });
    const failure = (error: unknown) => (way.signal.aborted ? (way.signal.reason as Error) : problemOf(error, at.hostname));

    try {
      this.#checkPause(account, way);
      if (method !== "GET") {
        const early = (this.#changed.get(place) ?? Number.NEGATIVE_INFINITY) + this.#waits.betweenChangesMs - performance.now();
        if (early > 0) await wait(early, undefined, { signal });
        this.#changed.set(place, performance.now());
      }
      const fetch = this.#services.fetchFor(purpose, space.id), userAgent = `NewHarness/${this.#services.config.version}`;
      const text = body === undefined ? undefined : JSON.stringify(body);
      const own = { ...adapter.headers(signIn?.token), ...(accept ? { accept } : {}), ...(tag ? { "if-none-match": tag } : {}), ...(text === undefined ? {} : { "content-type": "application/json" }) };
      /** Once it has led away from the host, nothing of the sign-in is sent any more, also when it leads back. */
      let isHome = true;
      for (let redirects = 0; ; redirects++) {
        // Nothing is opened for a request that is over.
        signal.throwIfAborted();
        opened.host = placeOf(at);
        this.#open.add(opened);
        await this.#services.network.apply();
        const response = await within(() => fetch(at.href, {
          method, signal,
          // A connection that is kept would stay open after the host is closed again.
          headers: { "user-agent": userAgent, connection: "close", ...(isHome ? own : {}) }, ...(text === undefined ? {} : { body: text }),
        }), signal);
        timer.refresh();
        if (isHome) this.#notePause(account, response.headers);
        const next = asIs ? undefined : this.#nextOf(response, at, { redirects, method, anywhere, first, userId: space.id });
        if (next) {
          response.body?.cancel().catch(() => { /* It had ended already. */ });
          isHome &&= next.origin === first.origin;
          at = next;
          continue;
        }
        const refused = await this.#refusal(response, way, account, { isHome, asIs, at, signal });
        if (refused) throw refused;
        return { status: response.status, headers: response.headers, body: this.#pieces(response, mostBytes, signal, () => timer.refresh(), failure, end, at), end };
      }
    } catch (error) {
      const problem = failure(error);
      await end();
      throw problem;
    }
  }

  async *#pieces(response: Response, most: number, signal: AbortSignal, progress: () => void, failure: (error: unknown) => Error, end: () => Promise<void>, at: URL): AsyncGenerator<Uint8Array> {
    const reader = response.body?.getReader();
    // Counted after unpacking. What an answer says about its own length is not believed.
    let size = 0;
    try {
      while (reader) {
        const { done, value } = await within(() => reader.read(), signal);
        if (done) return;
        size += value.length;
        if (size > most) throw new UserError("unavailable", `The answer of ${at.hostname} is larger than ${sizeOf(most)}.`);
        progress();
        yield value;
      }
    } catch (error) { throw failure(error); } finally { await end(); }
  }

  /** Where an answer leads on to, or nothing when it does not. */
  #nextOf(response: Response, at: URL, { redirects, method, anywhere, first, userId }: { redirects: number; method: string; anywhere: boolean; first: URL; userId: string }): URL | undefined {
    const location = response.headers.get("location");
    if (location === null || ![301, 302, 303, 307, 308].includes(response.status)) return undefined;
    const next = URL.parse(location, at), leaves = next?.origin !== first.origin;
    const isAllowed = next && redirects < mostRedirects && /^https?:$/.test(next.protocol) && !next.username && !next.password && !(at.protocol === "https:" && next.protocol === "http:")
      && (!leaves || anywhere) && (method === "GET" || (!leaves && [307, 308].includes(response.status)));
    if (!isAllowed) throw new UserError("unavailable", `${at.hostname} leads on in a way that is not followed.`);
    // The network helper refuses private addresses that are not listed. A listed one is somebody's own service, which a host on the internet must not lead to.
    if (leaves && this.#isListedPrivate(next) && !(this.#isListedPrivate(first) && this.#services.mayReach(userId, next.hostname, portOf(next)))) {
      throw new UserError("refused", `${at.hostname} leads on to ${next.hostname}, which is not allowed.`);
    }
    return next;
  }
  #isListedPrivate(url: URL): boolean { const host = url.hostname.replace(/^\[|\]$/g, ""); return this.#services.settings().allowedPrivate.some((entry) => hostMatches(entry, host, portOf(url))); }

  /** What a status means that no caller has a use for. */
  async #refusal(response: Response, way: Way, account: string, { isHome, asIs, at, signal }: { isHome: boolean; asIs: boolean; at: URL; signal: AbortSignal }): Promise<UserError | undefined> {
    const { status, headers } = response;
    if ((status >= 200 && status < 300) || [304, 404, 405, 409, 410, 422].includes(status)) return undefined;
    if (isHome && (status === 403 || status === 429)) {
      const asked = waitOf(headers), isLimit = asked > 0 || status === 429 || (!asIs && /rate limit/i.test(await beginningOf(response, signal)));
      if (isLimit) {
        const ms = asked || waitWithoutWordMs;
        this.#paused.set(account, Date.now() + ms);
        return this.#waiting(way, ms);
      }
      if (asIs) return undefined;
      return way.signIn ? new UserError("refused", missingRight(headers)) : unknownRepository();
    }
    if (asIs && status < 500) return undefined;
    if (isHome && status === 401) {
      if (!way.signIn) return unknownRepository();
      this.refused(way.space, way.signIn);
      return new UserError("refused", refusedToken);
    }
    return new UserError("unavailable", `${at.hostname} answered with an error (${status}).`);
  }

  #notePause(account: string, headers: Headers): void {
    // The time between two looks is for whoever looks, and holds up nothing else.
    const asked = new Headers(headers);
    asked.delete("x-poll-interval");
    const ms = waitOf(asked);
    if (ms > 0) this.#paused.set(account, Date.now() + ms);
  }
  #checkPause(account: string, way: Way): void {
    const ms = (this.#paused.get(account) ?? 0) - Date.now();
    if (ms > 0) throw this.#waiting(way, ms);
    this.#paused.delete(account);
  }
  #waiting({ space, adapter }: Way, ms: number): WaitError {
    const until = new Intl.DateTimeFormat("en-GB", { timeZone: today(space).timeZone, hour: "2-digit", minute: "2-digit" }).format(new Date(Date.now() + ms));
    return new WaitError(`${adapter.name} asks us to wait until ${until}.`, ms);
  }
}

/** Enough of a refusal to tell what it is about. It is shown to nobody. */
async function beginningOf(response: Response, signal: AbortSignal): Promise<string> {
  const reader = response.body?.getReader(), pieces: Uint8Array[] = [];
  let size = 0;
  while (reader && size < largestRefusal) {
    const { done, value } = await within(() => reader.read(), signal);
    if (done) break;
    pieces.push(value);
    size += value.length;
  }
  return Buffer.concat(pieces).toString("utf8");
}

import type { SearchProvider, WebSettings, WebStatus } from "@newharness/protocol";
import { UserError } from "../errors.ts";
import type { Services } from "../server/services.ts";
import type { UserSpace, UserSpaces } from "../users/space.ts";
import { withoutHidden } from "./characters.ts";
import { within } from "./fetch-page.ts";
import type { Guard } from "./guard.ts";
import { WebPages } from "./pages.ts";
import { rootOf } from "./root.ts";
import { type FoundPage, limitedFetch, type SearchAdapter, unusable, usable } from "./search/adapter.ts";
import { adapters } from "./search/index.ts";
import { readSearchKey, readWebSettings, saveWebSettings, serviceNames, type StoredWebSettings, type WebSettingsChange } from "./settings.ts";
import { WebUse } from "./use.ts";

export type SearchAnswer = { /** A name for people. */ service: string; /** Its results may be stored. */ keeps: boolean; results: FoundPage[] };

const msForSearch = 10_000, msRemembered = 600_000, longestQuery = 300, resultsWanted = 10;
const offline = "The server's offline mode is on.";
const notYet = "This version cannot use this service yet.";

/** The words of a search as they are sent, on one line. */
export const searchWords = (words: string): string => withoutHidden(words).replace(/[\s\p{Cc}]+/gu, " ").trim();

function serviceTitle({ provider, address }: Pick<StoredWebSettings, "provider" | "address">): string {
  if (provider === "none") return "";
  return provider === "brave" ? "Brave Search" : provider === "searxng" ? `SearXNG at ${new URL(address).hostname}` : serviceNames[provider];
}

/** What a search that failed means. The text of the error itself is not passed on, because it could hold the key. */
function problemOf(error: unknown, provider: Exclude<SearchProvider, "none">, hostPort: string): UserError {
  if (error instanceof UserError) return error;
  const host = hostPort.replace(/:(?:80|443)$/, "");
  const say = (words: string) => new UserError("unavailable", words);
  for (let cause = error, depth = 0; cause instanceof Error && depth < 5; cause = cause.cause, depth++) {
    if (cause instanceof UserError) return cause;
    const code = String((cause as NodeJS.ErrnoException).code ?? "");
    // The first two are sentences of the network helper.
    if (cause.message.includes(" private address")) return say(`${host} is a private address that the administrator has not allowed.`);
    if (cause.message.includes(" offline switch ")) return say(offline);
    if (cause.name === "TimeoutError" || code === "ETIMEDOUT" || cause.message.includes("connection timed out")) return say(`No answer from ${host} within 10 seconds.`);
    if (/CERT|SELF_SIGNED|UNABLE_TO_VERIFY/.test(code)) return say(`${host} has no valid certificate.`);
  }
  // This is how `fetch` says that there was no connection. Everything else is about what was answered.
  return error instanceof TypeError && error.message === "fetch failed" ? say(`${host} cannot be reached.`) : unusable(serviceNames[provider]);
}

/** The web for one server: what is allowed, searching, and the pages of conversations. Made once, and found again with `webOf`. */
export class Web {
  readonly #services: Services;
  readonly #use: WebUse;
  /** Answers by person, conversation and words. One still on its way is there too, so the same words asked twice at once are sent once. */
  readonly #answers = new Map<string, { userId: string; at: number; answer: Promise<SearchAnswer> }>();
  readonly pages: WebPages;
  /** The services this version can use. */
  adapters: readonly SearchAdapter[] = adapters;
  /** What asks the person before words leave or a page is opened. It sets itself here while the server is built. Without one the web is offered to nobody. */
  guard: Guard | undefined;

  constructor(services: Services) { this.#services = services; this.#use = new WebUse(services.db); this.pages = new WebPages(services, () => this.settings()); }

  settings(): StoredWebSettings { return readWebSettings(this.#services); }
  /** The settings as an administrator sees them. */
  described(): WebSettings { return { ...this.settings(), hasKey: readSearchKey(this.#services) !== "", usedThisMonth: this.#use.thisMonth() }; }
  async save(username: string, change: WebSettingsChange): Promise<void> {
    saveWebSettings(this.#services, username, change);
    // Another service, language or country finds something else.
    this.#answers.clear();
    await this.#services.network.apply();
  }

  /** Whether the web can be offered: opening pages, or searching as well. */
  ready(level: "pages" | "search"): boolean {
    const settings = this.settings();
    return this.guard !== undefined && settings.pages && (level === "pages" || this.#adapter(settings) !== undefined);
  }
  status(userId: string): WebStatus {
    const nothing: WebStatus = { pages: false, provider: "none", service: "", searchesLeftToday: 0, problem: "" };
    if (!this.guard) return { ...nothing, problem: "This version cannot protect web pages yet." };
    const settings = this.settings();
    if (!settings.pages) return nothing;
    const searches = this.#adapter(settings) !== undefined;
    const left = () => Math.max(0, Math.min(settings.searchesPerPersonPerDay - this.#use.today(userId), settings.searchesPerMonth - this.#use.thisMonth()));
    return {
      pages: true, provider: searches ? settings.provider : "none", service: searches ? serviceTitle(settings) : "", searchesLeftToday: searches ? left() : 0,
      problem: this.#services.settings().offline ? offline : settings.provider !== "none" && !searches ? notYet : "",
    };
  }
  /** The hosts the network helper opens for one of the two purposes. */
  hosts(purpose: "search" | "web"): string[] {
    const settings = this.settings();
    if (purpose === "web") return settings.pages ? ["*"] : [];
    const adapter = this.#adapter(settings);
    return adapter ? [adapter.host(settings)] : [];
  }

  /** Searches with the chosen service. Asks nobody whether the words may leave: that comes before. */
  async search(space: UserSpace, conversationId: string, words: string, signal: AbortSignal): Promise<SearchAnswer> {
    signal.throwIfAborted();
    const query = searchWords(words), key = JSON.stringify([space.id, rootOf(space, conversationId), query.toLowerCase()]);
    const now = Date.now();
    for (const [old, { at }] of this.#answers) if (now - at > msRemembered) this.#answers.delete(old);
    let answer = this.#answers.get(key)?.answer;
    if (!answer) {
      const asked = this.#ask(space.id, query);
      this.#answers.set(key, { userId: space.id, at: now, answer: asked });
      asked.catch(() => { if (this.#answers.get(key)?.answer === asked) this.#answers.delete(key); });
      answer = asked;
    }
    const wanted = answer;
    // It goes on when one who asked gives up, because it was sent and counted, and somebody else may wait for the same.
    return within(() => wanted, signal);
  }
  /** Makes one search, to see whether the service answers. */
  async test(userId: string): Promise<{ ok: boolean; results: number; ms: number; problem: string }> {
    const began = performance.now();
    const ms = () => Math.round(performance.now() - began);
    try {
      const { results } = await this.#ask(userId, "open source");
      return { ok: true, results: results.length, ms: ms(), problem: "" };
    } catch (error) {
      if (!(error instanceof UserError)) throw error;
      return { ok: false, results: 0, ms: ms(), problem: error.message };
    }
  }

  upkeep(): void { this.#use.forgetOld(); }
  /** Forgets a person who deletes everything. */
  remove(userId: string): void {
    for (const [key, answer] of this.#answers) if (answer.userId === userId) this.#answers.delete(key);
    this.#use.remove(userId);
  }

  #adapter({ provider }: Pick<StoredWebSettings, "provider">): SearchAdapter | undefined { return this.adapters.find((adapter) => adapter.id === provider); }

  /** Sends one search. Until it is counted and sent nothing waits, so the key and the service belong together. */
  async #ask(userId: string, query: string): Promise<SearchAnswer> {
    if (!query) throw new UserError("invalid", "There are no words to search for.");
    if (query.length > longestQuery) throw new UserError("invalid", `Use at most ${longestQuery} characters.`);
    const settings = this.settings(), { provider, address, country, language } = settings;
    if (provider === "none") throw new UserError("unavailable", "No search service is chosen.");
    const adapter = this.#adapter(settings);
    if (!adapter) throw new UserError("unavailable", notYet);
    if (this.#services.settings().offline) throw new UserError("unavailable", offline);
    const input = { query, count: resultsWanted, country, language, key: readSearchKey(this.#services), address, version: this.#services.config.version };
    this.#use.take(userId, settings);
    const signal = AbortSignal.timeout(msForSearch), fetch = limitedFetch(this.#services.fetchFor("search", userId), serviceNames[provider]);
    try {
      const found = await within(() => adapter.search(input, fetch, signal), signal);
      return { service: serviceTitle(settings), keeps: adapter.keeps, results: usable(found, settings.blockedSites, resultsWanted) };
    } catch (error) { throw problemOf(error, provider, adapter.host(settings)); }
  }
}

/** Kept for each server, because several can run in one process. */
const known = new WeakMap<UserSpaces, Web>();
export function provideWeb(services: Services): Web {
  const web = new Web(services);
  known.set(services.spaces, web);
  return web;
}
/** The web of this server. */
export function webOf({ spaces }: Pick<Services, "spaces">): Web {
  const web = known.get(spaces);
  if (!web) throw new Error("This server was built without the web.");
  return web;
}

import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { comparable, type WebPage } from "@newharness/protocol";
import type { Fetch } from "@newharness/runtime";
import type { ConversationStore } from "../conversation/store.ts";
import { notFound, UserError } from "../errors.ts";
import { readFile } from "../knowledge/read-file.ts";
import type { Services } from "../server/services.ts";
import type { Row } from "../storage/database.ts";
import { now, sha256 } from "../storage/ids.ts";
import type { UserSpace } from "../users/space.ts";
import { readAddress } from "./address.ts";
import { firstOf, readable } from "./characters.ts";
import { type Cleaned, cleanPage } from "./clean-page.ts";
import { type Fetched, fetchPage, within } from "./fetch-page.ts";
import { Places } from "./places.ts";
import { Robots } from "./robots.ts";
import { rootOf } from "./root.ts";
import type { FoundPage } from "./search/adapter.ts";
import type { StoredWebSettings } from "./settings.ts";

export type PageTarget = { number: number } | { address: string; from: WebPage["from"] };
export type OpenOptions = {
  /** For everything until the page has arrived, waiting for others included. */
  ms: number; signal: AbortSignal;
  /** The person wrote the address, so `robots.txt` is not asked. */
  typed: boolean;
  /** With "same-host", a redirect to another host is not requested but reported. */
  redirects: "all" | "same-host";
};
/** What is known of a result that may not be stored. */
type Unstored = { address: string; title: string; date: string | null; at: number };

const hour = 3_600_000, day = 24 * hour;
const mostPages = 500, atOnce = { person: 4, server: 12, host: 2 };
/** Longer than anything that is kept, also after hidden characters are gone from it. */
const mostOfDocument = 5_000_000;
const forgotten = "This result is no longer known. Search again.";
const unreadable = "This page could not be read.";
/** All but the links, which can be long. */
const columns = "number, address, final_address, origin, state, title, date, problem, characters, at";

const siteOf = (address: string): string => (URL.canParse(address) ? new URL(address).hostname.replace(/^www\./, "") : "");
const oneLine = (text: string, length: number): string => firstOf(readable(text).replace(/\s+/g, " ").trim(), length);
const late = (site: string) => `${site} did not answer in time.`;

/** The pages of the web in each conversation, by number. A helper's belong to the conversation it works for. Every method looks that up in the caller's own space first. */
export class WebPages {
  readonly #services: Services;
  readonly #settings: () => StoredWebSettings;
  readonly #robots = new Robots();
  readonly #places = new Places();
  /** By conversation and number. An incognito chat has a store of its own, so what is kept here goes with it. */
  readonly #unstored = new WeakMap<ConversationStore, Map<string, Map<number, Unstored>>>();
  /** Pages on their way, so that one asked for twice at once is read once. */
  readonly #opening = new Map<string, Promise<void>>();
  constructor(services: Services, settings: () => StoredWebSettings) { this.#services = services; this.#settings = settings; }

  list(space: UserSpace, conversationId: string): WebPage[] { return this.#all(space, rootOf(space, conversationId)); }

  /** The same as they may be written down for good: of a result that may not be stored only its number and its site. */
  lasting(space: UserSpace, conversationId: string): WebPage[] {
    const root = rootOf(space, conversationId), store = space.storeFor(root);
    return store.db.all(`SELECT ${columns} FROM web_pages WHERE conversation_id = ? ORDER BY number`, root)
      .map((row) => (String(row.address) ? this.#page(store, root, row) : { ...this.#page(store, root, row), address: "", title: "", date: null }));
  }

  /** The saved text of a page that was read. */
  text(space: UserSpace, conversationId: string, number: number): { page: WebPage; text: string } {
    const root = rootOf(space, conversationId), page = this.#known(space, root, number);
    if (page.state !== "read") throw new UserError("unavailable", page.problem || "This page was only found, not read.");
    const file = this.#file(space, root, number);
    if (!existsSync(file)) throw notFound("web page");
    return { page, text: readFileSync(file, "utf8") };
  }

  /** The address behind a link of a page. */
  link(space: UserSpace, conversationId: string, number: number, link: number): string | undefined {
    const root = rootOf(space, conversationId);
    const row = space.storeFor(root).db.get("SELECT links FROM web_pages WHERE conversation_id = ? AND number = ?", root, number);
    return row && (JSON.parse(String(row.links)) as string[])[link - 1];
  }

  /** The newest page that was read and has a link to this address. */
  linkedFrom(space: UserSpace, conversationId: string, address: string): WebPage | undefined {
    const root = rootOf(space, conversationId), wanted = comparable(address);
    const row = space.storeFor(root).db.all("SELECT number, links FROM web_pages WHERE conversation_id = ? AND state = 'read' ORDER BY number DESC", root)
      .find(({ links }) => (JSON.parse(String(links)) as string[]).some((link) => comparable(link) === wanted));
    return row && this.#known(space, root, Number(row.number));
  }

  /**
   * Gives each result a number, in their order. One with the address of a known page less than an hour old keeps that page's.
   * Without `keeps` the service does not allow its results to be stored: they stay in memory for a day. Where the conversation is full, the rest is left out.
   */
  found(space: UserSpace, conversationId: string, results: readonly FoundPage[], keeps: boolean, from: "search" | "research"): WebPage[] {
    const root = rootOf(space, conversationId), store = space.storeFor(root);
    this.#forgetOld(store);
    return store.db.transaction(() => {
      const known = this.#recent(space, root);
      let next = this.#next(store, root);
      const pages: WebPage[] = [];
      for (const { address, title, snippet, date } of results) {
        let page = known.get(comparable(address));
        if (!page) {
          if (next > mostPages) break;
          const number = next++, shown = oneLine(title, 200);
          this.#insert(store, root, number, from, keeps ? { address, title: shown, snippet: oneLine(snippet, 500), date } : undefined);
          if (!keeps) this.#remember(store, root, number, { address, title: shown, date, at: Date.now() });
          page = this.#known(space, root, number);
          known.set(comparable(address), page);
        } else if (page.from === "link" || page.from === "person" || (page.from === "search" && from === "research")) {
          // From now on it is a result too, which may be opened where the link or the message is not enough. One that research chose is shown with its pages.
          store.db.run("UPDATE web_pages SET origin = ? WHERE conversation_id = ? AND number = ?", from, root, page.number);
          page = this.#known(space, root, page.number);
          known.set(comparable(address), page);
        }
        pages.push(page);
      }
      if (results.length && !pages.length) throw this.#full();
      return pages;
    });
  }

  /**
   * Reads a page over the network and saves it, or gives the saved one. Asks nobody whether it may be opened: that comes before.
   * A page that cannot be read is an answer with its problem. When a redirect is not followed, nothing is saved and no number is used.
   */
  async open(space: UserSpace, conversationId: string, target: PageTarget, options: OpenOptions): Promise<WebPage | { leadsTo: string }> {
    options.signal.throwIfAborted();
    const root = rootOf(space, conversationId);
    let address: string;
    if ("number" in target) {
      const page = this.#known(space, root, target.number);
      if (page.state === "read") return page;
      if (!page.address) throw new UserError("not-found", forgotten);
      address = page.address;
    } else {
      const read = readAddress(target.address);
      if (!read.ok) throw new UserError("invalid", read.problem);
      address = read.url.href;
    }

    const until = AbortSignal.any([options.signal, AbortSignal.timeout(options.ms)]), began = performance.now();
    const key = `${root} ${comparable(address)}`;
    try {
      for (let before = this.#opening.get(key); before; before = this.#opening.get(key)) { const other = before; await within(() => other, until); }
    } catch (error) {
      this.#throwIfStopped(options.signal);
      // The one who is reading it writes down what comes of it.
      if (until.aborted) throw new UserError("unavailable", late(siteOf(address)));
      throw error;
    }
    const { promise, resolve } = Promise.withResolvers<void>();
    this.#opening.set(key, promise);
    try { return await this.#read(space, root, target, address, options, until, began); }
    finally { this.#opening.delete(key); resolve(); }
  }

  async #read(space: UserSpace, root: string, target: PageTarget, address: string, options: OpenOptions, until: AbortSignal, began: number): Promise<WebPage | { leadsTo: string }> {
    const { signal } = options, store = space.storeFor(root);
    // Somebody may have read it while this one waited.
    const known = "number" in target ? this.#known(space, root, target.number) : this.#recent(space, root).get(comparable(address));
    if (known?.state === "read") return known;
    if (!known && this.#next(store, root) > mostPages) throw this.#full();

    let number = known?.number, release = () => { /* No place was taken yet. */ };
    try {
      let fetched: Fetched;
      try {
        // Kept until the text is saved, because the pages in memory are what must not become many.
        release = await this.#places.take({ server: atOnce.server, [`person ${space.id}`]: atOnce.person }, until);
        fetched = await this.#fetch(space, address, options, options.ms - (performance.now() - began));
      } catch (error) {
        if (!until.aborted) throw error;
        fetched = { ok: false, problem: late(siteOf(address)) };
      }
      this.#throwIfStopped(signal);
      if (!fetched.ok && fetched.leadsTo !== undefined) return { leadsTo: fetched.leadsTo };
      if (!space.has(root)) throw notFound("conversation");
      if (number === undefined) {
        // Another page may have taken the last number meanwhile.
        number = this.#next(store, root);
        if (number > mostPages) throw this.#full();
        // A result that may not be stored does not get into the table by its address either.
        const unstored = this.#unstoredWith(store, root, address);
        const from = "from" in target ? target.from : "link";
        if (unstored && from !== "person") { this.#insert(store, root, number, from, undefined); this.#remember(store, root, number, { ...unstored, address }); }
        else this.#insert(store, root, number, from, { address, title: "", snippet: "", date: null });
      }
      const place = number;
      const text = fetched.ok ? await within(() => this.#text(fetched, place), signal).catch((error: unknown): Cleaned => {
        this.#throwIfStopped(signal);
        if (signal.aborted) return { ok: false, problem: late(siteOf(address)) };
        throw error;
      }) : fetched;
      const problem = text.ok && fetched.ok ? await this.#save(space, root, number, address, fetched.finalAddress, text) : text.ok ? unreadable : text.problem;
      if (problem) {
        if (!space.has(root)) throw notFound("conversation");
        store.db.run("UPDATE web_pages SET state = 'failed', problem = ?, at = ? WHERE conversation_id = ? AND number = ?", problem, now(), root, number);
      }
      return this.#known(space, root, number);
    } finally { release(); }
  }

  /** Fetches with at most two requests under way at one host. The place moves along with redirects, so nobody who waits for one keeps another. */
  async #fetch(space: UserSpace, address: string, { typed, redirects, signal }: OpenOptions, ms: number): Promise<Fetched> {
    const { config, fetchFor } = this.#services, { language, blockedSites } = this.#settings(), way = fetchFor("web", space.id);
    let host = "", release = () => { /* No place was taken yet. */ }, over = false;
    const fetch: Fetch = async (url, init) => {
      const next = new URL(url).host;
      if (next !== host) {
        release();
        host = "";
        const free = await this.#places.take({ [`host ${next}`]: atOnce.host }, init?.signal ?? signal);
        // It was given up in the moment its turn came.
        if (over) { free(); throw new DOMException("Too late", "AbortError"); }
        release = free;
        host = next;
      }
      return way(url, init);
    };
    try {
      return await fetchPage(address, { fetch, version: config.version, language, blockedSites, ms, signal, robots: typed ? null : this.#robots, ...(redirects === "same-host" ? { mayLeadTo: () => false } : {}) });
    } finally { over = true; release(); }
  }

  /** The text of what arrived. Every kind ends in the process for pages, which takes out hidden characters and keeps to the limits. */
  async #text({ kind, bytes, charset, fileName, finalAddress }: Extract<Fetched, { ok: true }>, number: number): Promise<Cleaned> {
    if (kind !== "file") return cleanPage({ bytes, kind, charset, address: finalAddress, number });
    const read = await readFile(bytes, fileName);
    if (read.kind === "scan") return { ok: false, problem: "This is a scan without text, which cannot be read." };
    if (read.kind !== "text") return { ok: false, problem: unreadable };
    return cleanPage({ bytes: Buffer.from(firstOf(read.text, mostOfDocument)), kind: "text", charset: "utf-8", address: finalAddress, number });
  }

  /** Saves what was read, or says why not. */
  async #save(space: UserSpace, root: string, number: number, address: string, finalAddress: string, { title, date, text, links }: Extract<Cleaned, { ok: true }>): Promise<string> {
    let release: () => void;
    try { release = await this.#services.disk.ensureRoom(space.id, Buffer.byteLength(text)); } catch (error) { if (error instanceof UserError) return error.message; throw error; }
    try {
      // Nothing waits from here on, so the folder of a conversation that was deleted is not made again.
      if (!space.has(root)) throw notFound("conversation");
      const store = space.storeFor(root), file = this.#file(space, root, number);
      mkdirSync(join(file, ".."), { recursive: true, mode: 0o700 });
      writeFileSync(file, text, { mode: 0o600 });
      store.db.run(
        "UPDATE web_pages SET address = ?, final_address = ?, state = 'read', title = ?, date = coalesce(?, date), problem = '', characters = ?, hash = ?, links = ?, at = ? WHERE conversation_id = ? AND number = ?",
        address, finalAddress, title, date, text.length, sha256(text), JSON.stringify(links), now(), root, number);
      this.#unstored.get(store)?.get(root)?.delete(number);
      return "";
    } finally { release(); }
  }

  #file(space: UserSpace, root: string, number: number): string { return join(space.conversationFolder(root), "web", `${number}.md`); }
  #full(): UserError { return new UserError("refused", `This conversation has reached ${mostPages} web pages. Start a new one to go on.`); }
  /** A reply that was stopped is told apart from one whose time is over. */
  #throwIfStopped(signal: AbortSignal): void { if (signal.aborted && (signal.reason as Error | undefined)?.name !== "TimeoutError") signal.throwIfAborted(); }

  #next(store: ConversationStore, root: string): number { return Number(store.db.get("SELECT coalesce(max(number), 0) + 1 AS next FROM web_pages WHERE conversation_id = ?", root)?.next); }
  #insert(store: ConversationStore, root: string, number: number, from: WebPage["from"], stored: FoundPage | undefined): void {
    const { address, title, snippet, date } = stored ?? { address: "", title: "", snippet: "", date: null };
    store.db.run(
      "INSERT INTO web_pages (conversation_id, number, address, final_address, origin, state, title, snippet, date, problem, characters, hash, links, at) VALUES (?, ?, ?, ?, ?, 'found', ?, ?, ?, '', 0, '', '[]', ?)",
      root, number, address, address, from, title, snippet, date, now());
  }

  #all(space: UserSpace, root: string): WebPage[] {
    const store = space.storeFor(root);
    return store.db.all(`SELECT ${columns} FROM web_pages WHERE conversation_id = ? ORDER BY number`, root).map((row) => this.#page(store, root, row));
  }
  #known(space: UserSpace, root: string, number: number): WebPage {
    const store = space.storeFor(root);
    const row = store.db.get(`SELECT ${columns} FROM web_pages WHERE conversation_id = ? AND number = ?`, root, number);
    if (!row) throw notFound("web page");
    return this.#page(store, root, row);
  }
  #page(store: ConversationStore, root: string, row: Row): WebPage {
    const number = Number(row.number), kept = this.#unstored.get(store)?.get(root)?.get(number);
    const unstored = kept && Date.now() - kept.at <= day ? kept : undefined;
    const address = String(row.address) || (unstored?.address ?? "");
    return {
      number, address, site: siteOf(String(row.final_address) || address), title: String(row.title) || (unstored?.title ?? ""), date: row.date === null ? (unstored?.date ?? null) : String(row.date),
      from: row.origin as WebPage["from"], state: row.state as WebPage["state"], problem: String(row.problem) || (address ? "" : forgotten), at: String(row.at), characters: Number(row.characters),
    };
  }
  /** The pages of the last hour by address. One that was read goes before the others, then the newest. */
  #recent(space: UserSpace, root: string): Map<string, WebPage> {
    const recent = this.#all(space, root).filter((page) => page.address && Date.now() - Date.parse(page.at) <= hour);
    return new Map([...recent.filter(({ state }) => state !== "read"), ...recent.filter(({ state }) => state === "read")].map((page) => [comparable(page.address), page]));
  }

  #remember(store: ConversationStore, root: string, number: number, result: Unstored): void {
    let conversations = this.#unstored.get(store);
    if (!conversations) this.#unstored.set(store, (conversations = new Map()));
    let pages = conversations.get(root);
    if (!pages) conversations.set(root, (pages = new Map()));
    pages.set(number, result);
  }
  #unstoredWith(store: ConversationStore, root: string, address: string): Unstored | undefined {
    return [...(this.#unstored.get(store)?.get(root)?.values() ?? [])].find((result) => Date.now() - result.at <= day && comparable(result.address) === comparable(address));
  }
  #forgetOld(store: ConversationStore): void {
    const conversations = this.#unstored.get(store);
    for (const [root, pages] of conversations ?? []) {
      for (const [number, { at }] of pages) if (Date.now() - at > day) pages.delete(number);
      if (!pages.size || !store.has(root)) conversations?.delete(root);
    }
  }
}

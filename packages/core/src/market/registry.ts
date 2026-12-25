import { type MarketEntry, type Result, ServerSettings } from "@newharness/protocol";
import { z } from "zod";
import { UserError } from "../errors.ts";
import { hostPort } from "../models/connections.ts";
import { within } from "../online/fetch-page.ts";
import { answerOf, limitedFetch } from "../online/search/adapter.ts";
import { searchWords } from "../online/web.ts";
import { looksPrivate } from "../server/model-handlers.ts";
import type { Services } from "../server/services.ts";
import { readServerValue, writeServerSettings, writeServerValue } from "../storage/settings.ts";
import { line, publisherOf, readEntry, RegistryServer } from "./entry.ts";

const row = "mcp-registry", msForSearch = 10_000, entriesWanted = 30, searchesPerMinute = 30;
const Answer = z.object({
  // Each is read on its own, so that a wrong one does not hide the others.
  servers: z.array(z.object({ server: z.unknown(), _meta: z.record(z.string(), z.unknown()).nullish() })).nullable(),
  metadata: z.object({ nextCursor: z.string().max(500).nullish() }).nullish(),
});
const Status = z.object({ status: z.string() });

export const registryAddress = ({ db }: Pick<Services, "db">): string => readServerValue(db, row, { address: "" }).address;

/** The address as it is stored: the start of what `/v0.1/servers` is added to. */
function readAddress(typed: string): URL {
  const text = /^[a-z][a-z0-9+.-]*:\/\//i.test(typed) ? typed : `https://${typed}`;
  if (!URL.canParse(text)) throw new UserError("invalid", "That address is not valid. Use something like https://registry.example.org.");
  const url = new URL(text);
  if (url.username || url.password || url.search || url.hash) throw new UserError("invalid", "Enter only the address of the registry, without a key or a question mark.");
  if (url.protocol !== "https:" && !(url.protocol === "http:" && looksPrivate(url.hostname))) throw new UserError("invalid", "The address of a registry starts with https://.");
  url.pathname = url.pathname.replace(/\/+$/, "").replace(/\/v0(?:\.1)?(?:\/servers)?$/, "");
  return url;
}

/** Looks for MCP servers in the one registry that the administrator entered. The way there is open only while somebody searches. */
export class Registry {
  readonly #s: Services;
  readonly #asked = new Map<string, number[]>();
  #searching = 0;
  constructor(services: Services) { this.#s = services; }

  hosts(): string[] {
    const address = this.#searching > 0 ? registryAddress(this.#s) : "";
    return address ? [hostPort(new URL(address))] : [];
  }

  async save(username: string, typed: string, allowPrivate: boolean): Promise<{ address: string }> {
    const { db, accounts, settings, network } = this.#s;
    if (!typed.trim()) {
      writeServerValue(db, row, { address: "" });
      accounts.audit(username, "changed the registry of MCP servers", "None");
    } else {
      const url = readAddress(typed.trim()), address = url.href.replace(/\/$/, "");
      const { allowedPrivate } = settings();
      const opens = looksPrivate(url.hostname) && ![url.hostname, hostPort(url)].some((entry) => allowedPrivate.includes(entry)) ? hostPort(url) : undefined;
      if (opens) {
        if (!allowPrivate) throw new UserError("refused", `${url.hostname} is a private address. Tick "allow this private address" to let the server reach it.`);
        if (!ServerSettings.shape.allowedPrivate.safeParse([...allowedPrivate, opens]).success) throw new UserError("invalid", "The list of allowed private addresses is full, or this address is too long for it. Remove one you no longer need first.");
        writeServerSettings(db, { allowedPrivate: [...allowedPrivate, opens] });
        accounts.audit(username, "allowed a private address", opens);
      }
      writeServerValue(db, row, { address });
      accounts.audit(username, "changed the registry of MCP servers", address);
    }
    await network.apply();
    return { address: registryAddress(this.#s) };
  }

  async search(userId: string, typed: string, cursor: string | undefined): Promise<Result<"market.search">> {
    const address = registryAddress(this.#s), query = searchWords(typed);
    if (!address) throw new UserError("unavailable", "The administrator has not entered a registry.");
    if (query.length < 2) throw new UserError("invalid", "Enter at least two letters.");
    if (this.#s.settings().offline) throw new UserError("unavailable", "The server's offline mode is on.");
    this.#count(userId);
    const { host } = new URL(address), url = new URL(`${address}/v0.1/servers`);
    for (const [name, value] of Object.entries({ search: query, version: "latest", limit: String(entriesWanted), ...(cursor !== undefined && { cursor }) })) url.searchParams.set(name, value);
    const signal = AbortSignal.timeout(msForSearch);
    this.#searching++;
    try {
      await this.#s.network.apply();
      const fetch = limitedFetch(this.#s.fetchFor("registry", userId), host);
      const answer = await within(async () => answerOf(host, await fetch(url.href, { headers: { accept: "application/json" }, signal }), Answer), signal);
      return { entries: entriesOf(answer, query), next: answer.metadata?.nextCursor || null };
    } catch (error) { throw problemOf(error, host); } finally {
      this.#searching--;
      await this.#s.network.apply();
    }
  }
  remove(userId: string): void { this.#asked.delete(userId); }

  #count(userId: string): void {
    const since = Date.now() - 60_000, times = (this.#asked.get(userId) ?? []).filter((at) => at > since);
    if (times.length >= searchesPerMinute) throw new UserError("unavailable", "That was many searches in a short time. Try again in a minute.");
    this.#asked.set(userId, [...times, Date.now()]);
  }
}

function entriesOf({ servers }: z.infer<typeof Answer>, query: string): MarketEntry[] {
  const found = (servers ?? []).slice(0, 2 * entriesWanted).flatMap(({ server, _meta }): MarketEntry[] => {
    const read = RegistryServer.safeParse(server);
    // Of several things a registry can say about an entry, one is whether its publisher still stands by it.
    const states = Object.values(_meta ?? {}).flatMap((each) => { const said = Status.safeParse(each); return said.success ? [said.data.status] : []; });
    return !read.success || states.includes("deleted") ? [] : [readEntry(read.data, states.includes("deprecated"))];
  });
  // A name can be chosen freely, but not whose it is. So the publisher that was looked for comes before those who only use its name.
  const words = query.toLowerCase(), isTheirs = ({ id }: MarketEntry): boolean => { const publisher = publisherOf(id).toLowerCase(); return publisher === words || publisher.split(/[./]/).at(publisher.startsWith("github.com/") ? -1 : -2) === words; };
  return found.toSorted((a, b) => Number(isTheirs(b)) - Number(isTheirs(a)));
}

/** What a search that failed means, in words for people. */
function problemOf(error: unknown, host: string): UserError {
  const say = (words: string) => new UserError("unavailable", words);
  for (let cause = error, depth = 0; cause instanceof Error && depth < 5; cause = cause.cause, depth++) {
    if (cause instanceof UserError) return cause;
    if (cause.message.includes(" private address")) return say(`${host} is a private address that the administrator has not allowed.`);
    if (cause.name === "TimeoutError" || cause.message.includes("connection timed out")) return say(`No answer from ${host} within 10 seconds.`);
  }
  return say(error instanceof TypeError && error.message === "fetch failed" ? `${host} cannot be reached.` : `${line(host, 200)} gave an answer that cannot be used.`);
}

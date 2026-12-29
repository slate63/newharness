import { join } from "node:path";
import { hostMatches, isPrivateAddress } from "@newharness/nethelper";
import type { Start } from "@newharness/protocol";
import { isPrivateHost } from "../address/reach.ts";
import { apart } from "../apart.ts";
import { portOf } from "../connectors/config.ts";
import { UserError } from "../errors.ts";
import { waitOf } from "../git-hosts/request.ts";
import { firstOf, readable } from "../online/characters.ts";
import { within } from "../online/fetch-page.ts";
import type { Services } from "../server/services.ts";
import type { UserSpace } from "../users/space.ts";
import type { Looked, WatchSource } from "./watcher.ts";

/** `known`: the ids that were there before, or null at the first look, which reads no entry. */
export type FeedInput = { bytes: Uint8Array; charset: string | null; address: string; known: readonly string[] | null };
export type FeedEntry = { id: string; title: string; author: string; address: string; text: string };
/** `ids`: all that are in the feed now. `entries`: the new ones, the oldest first, at most 20. `more`: there are others for the next time. */
export type ReadFeed = { ok: true; ids: string[]; entries: FeedEntry[]; more: boolean } | { ok: false; problem: string };

const read = apart<FeedInput, ReadFeed>(join(import.meta.dirname, "feed-worker.ts"), { megabytes: 256, longestMs: 5000 });
/** What is new in a feed. It is hostile until shown otherwise, so it is read in a process of its own. */
export async function readFeed(input: FeedInput): Promise<ReadFeed> {
  const outcome = await read(input);
  // The reason is not passed on: it can hold words of the feed.
  return outcome.ended === "answered" ? outcome.result : { ok: false, problem: "This feed could not be read." };
}

type State = { ids: string[]; tag?: string; modified?: string };
type Needs = Pick<Services, "accounts" | "config" | "fetchFor" | "mayReach" | "network" | "settings" | "spaces">;

/** Ids are kept beyond those that the feed has now, because an entry can leave it and come back. */
const mostIds = 500;
const largestFeed = 2 * 1024 * 1024, longestMs = 30_000, mostRedirects = 5;
const isPrivate = "This address is in a private network. The administrator can allow it.";

const urlOf = ({ when }: Pick<Start, "when">): URL => { if (when.kind !== "feed") throw new Error("Not a feed."); return new URL(when.url); };
const hostOf = (url: URL) => url.hostname.replace(/^\[|\]$/g, "").replace(/\.$/, "");
const unlisted = (url: URL) => new UserError("refused", `${url.hostname} is not on the administrator's list of hosts. Ask them to add it.`);

/** What a request that failed on its way means. The network helper gives its reason as the cause. */
function problemOf(error: unknown, host: string): UserError {
  if (error instanceof UserError) return error;
  for (let cause = error, depth = 0; cause instanceof Error && depth < 5; cause = cause.cause, depth++) {
    if (cause.message.includes(" private address")) return new UserError("refused", isPrivate);
    if (cause.name === "TimeoutError") return new UserError("unavailable", `${host} did not answer in time.`);
    if (/CERT|SELF_SIGNED|UNABLE_TO_VERIFY/.test(String((cause as NodeJS.ErrnoException).code ?? ""))) return new UserError("unavailable", `${host} has no valid certificate.`);
  }
  return new UserError("unavailable", `${host} cannot be reached.`);
}

async function bytesOf(response: Response, signal: AbortSignal): Promise<Buffer> {
  const reader = response.body?.getReader(), pieces: Uint8Array[] = [];
  // Counted after unpacking. What an answer says about its own length is not believed.
  let size = 0;
  try {
    while (reader) {
      const { done, value } = await within(() => reader.read(), signal);
      if (done) break;
      size += value.length;
      if (size > largestFeed) throw new UserError("unavailable", "This feed is larger than 2 MB.");
      pieces.push(value);
    }
  } finally { reader?.cancel().catch(() => { /* It had ended already. */ }); }
  return Buffer.concat(pieces);
}

/** Asks a feed whether it has something new. `closing` ends what runs when the server stops. */
export function feedSource(services: Needs, closing: AbortSignal): WatchSource {
  /** Follows an answer only to another address of the same site, because the network helper opens no other. */
  const ask = async (space: UserSpace, first: URL, state: State | null, signal: AbortSignal): Promise<Response> => {
    const { config, fetchFor } = services;
    const headers = {
      "user-agent": `NewHarness/${config.version} (+https://github.com/slate63/newharness)`, accept: "application/atom+xml, application/rss+xml, application/feed+json, application/xml;q=0.9, application/json;q=0.8, */*;q=0.1",
      // One that is kept would stay open after the host is closed again.
      connection: "close",
      ...(state?.tag ? { "if-none-match": state.tag } : {}), ...(state?.modified ? { "if-modified-since": state.modified } : {}),
    };
    for (let at = first, redirects = 0; ; redirects++) {
      const response = await within(() => fetchFor("feed", space.id)(at.href.split("#", 1)[0] ?? "", { headers, signal }), signal);
      const location = response.headers.get("location");
      if (location === null || ![301, 302, 303, 307, 308].includes(response.status)) return response;
      response.body?.cancel().catch(() => { /* It had ended already. */ });
      const next = URL.parse(location, at);
      if (!next || next.username || next.password || redirects >= mostRedirects) throw new UserError("unavailable", "This feed leads on in a way that is not followed.");
      if (next.origin !== first.origin) throw new UserError("unavailable", `This feed has moved to ${firstOf(readable(next.href), 300)}. Enter that address if you trust it.`);
      at = next;
    }
  };
  return {
    host: (start) => urlOf(start).host,
    async refuse(space, { when }) {
      if (when.kind !== "feed") return;
      const url = URL.parse(when.url);
      if (!url || !/^https?:$/.test(url.protocol)) throw new UserError("invalid", "This is not an address of a feed.");
      if (url.username || url.password) throw new UserError("invalid", "An address with a user name or password in it is not used.");
      if (!services.mayReach(space.id, url.hostname, portOf(url))) throw unlisted(url);
      const host = hostOf(url);
      if (services.settings().allowedPrivate.some((entry) => hostMatches(entry, host, portOf(url)))) return;
      if (isPrivateHost(url.hostname) || (await services.network.lookup(host)).some(isPrivateAddress)) throw new UserError("refused", isPrivate);
    },
    async look(space, start, kept): Promise<Looked> {
      const state = kept as State | null, url = urlOf(start), same = { state, private: false, news: [] };
      if (services.settings().offline) return { ...same, held: "The server's offline mode is on." };
      if (!services.mayReach(space.id, url.hostname, portOf(url))) return { ...same, held: unlisted(url).message };
      const signal = AbortSignal.any([closing, AbortSignal.timeout(longestMs)]);
      try {
        const response = await ask(space, url, state, signal), { status, headers } = response, waitMs = waitOf(headers);
        if (status < 200 || status >= 300) response.body?.cancel().catch(() => { /* It had ended already. */ });
        if (status === 304) return { ...same, waitMs };
        if (status === 410) return { ...same, gone: "This feed is gone." };
        if ((status === 429 || status === 503) && waitMs > 0) return { ...same, waitMs, held: `${url.hostname} asks to wait.` };
        if (status < 200 || status >= 300) throw new UserError("unavailable", status === 404 ? "There is no feed at this address." : `${url.hostname} answered with an error (${status}).`);
        const charset = /;\s*charset\s*=\s*"?([\w:.-]+)/i.exec(headers.get("content-type") ?? "")?.[1] ?? null;
        const found = await readFeed({ bytes: await bytesOf(response, signal), charset, address: url.href, known: state?.ids ?? null });
        if (!found.ok) throw new UserError("unavailable", found.problem);
        const { entries, more } = found, before = new Set(state?.ids);
        const given = new Set(entries.map(({ id }) => id));
        const seen = state ? found.ids.filter((id) => before.has(id) || given.has(id)) : found.ids;
        const ids = [...new Set([...seen, ...before])].slice(0, Math.max(mostIds, seen.length));
        const tag = headers.get("etag"), modified = headers.get("last-modified");
        // With a mark the host would say that nothing is new, and those that wait would never come.
        const marks = more ? {} : { ...(tag ? { tag } : {}), ...(modified ? { modified } : {}) };
        return { state: { ids, ...marks } satisfies State, private: false, waitMs, news: entries.map(({ id, ...entry }) => ({ key: `${url.href} ${id}`, event: "New entry in a feed", ...entry })) };
      } catch (error) { throw problemOf(error, url.hostname); }
    },
  };
}

/** The hosts of the feeds that are switched on and that their people may reach, for the network helper. */
export function feedHosts({ accounts, mayReach, spaces }: Pick<Needs, "accounts" | "mayReach" | "spaces">): string[] {
  return [...new Set(accounts.users().filter((user) => !user.disabled).flatMap(({ id }) => spaces.get(id).db
    .all("SELECT body FROM schedules").map((row) => JSON.parse(String(row.body)) as { enabled: boolean; when?: Start["when"] })
    .flatMap(({ enabled, when }) => { const url = enabled && when?.kind === "feed" ? URL.parse(when.url) : null; return url && mayReach(id, url.hostname, portOf(url)) ? [`${url.hostname.replace(/\.$/, "")}:${portOf(url)}`] : []; })))];
}

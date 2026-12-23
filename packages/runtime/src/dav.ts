import { fetchHomeUrl, fetchPrincipalUrl, propfind } from "tsdav";
import { AccountError, accountError, noLineBreak, said } from "./account-error.ts";
import type { Fetch } from "./types.ts";

export type DavPlace = {
  /** Where the account begins. Whether it is https or http here is what every other address has to be too. */
  url: string; user: string; password: string;
  /** Whether the person agreed to this host and port for this account. */
  agreed: (host: string, port: number) => boolean;
};
export type DavAnswer = { status: number; headers: Headers; body: Buffer };

/** A calendar, address book or file server with the sign-in of one person. */
export interface Dav {
  /**
   * `path` is written as in an address, with `%20` for a space where it matters. It is below the address of the account, or starts with `/` at the same server, or is a full address that the server named, such as a calendar on another host.
   * The sign-in goes only to a host and port that was agreed to, with the scheme of the account's address. Any other address is refused and gets no request.
   */
  request(method: string, path: string, options?: { headers?: Record<string, string>; body?: string | Uint8Array<ArrayBuffer>; /** 10 MB when left out. */ limitBytes?: number }): Promise<DavAnswer>;
  collections(kind: "calendar" | "contacts"): Promise<{ url: string; name: string }[]>;
  /** Ends what is under way too. */
  close(): Promise<void>;
}

const megabyte = 1024 * 1024;
const most = { bytes: 10 * megabyte, /** Lists are read by a parser that holds everything up meanwhile. */ listBytes: 2 * megabyte, redirects: 5, collections: 500, ms: 120_000, linkMs: 30_000 };
/** What may be asked a second time at another place. */
const onlyReads = new Set(["GET", "HEAD", "OPTIONS", "PROPFIND", "REPORT"]);
const properties = { "d:displayname": {}, "d:resourcetype": {}, "c:supported-calendar-component-set": {} };
const kinds = { calendar: { type: "caldav", is: "calendar" }, contacts: { type: "carddav", is: "addressbook" } } as const;

/** `fetch` opens the connections, see `fetchThrough`. It belongs to this account from now on and is closed with it. */
export function openDav(fetch: Fetch & { close?: () => Promise<void> }, place: DavPlace): Dav {
  const home = new URL(place.url);
  // Without the line at the end the last folder of the address would be replaced instead of entered.
  if (!home.pathname.endsWith("/")) home.pathname += "/";
  const signIn = `Basic ${Buffer.from(`${place.user}:${place.password}`).toString("base64")}`;
  const closed = new AbortController();

  const mayAsk = (url: URL) => url.protocol === home.protocol && !url.username && !url.password && place.agreed(url.hostname.replace(/^\[|\]$/g, ""), Number(url.port) || (url.protocol === "https:" ? 443 : 80));
  const check = (url: URL): URL => {
    if (!mayAsk(url)) throw new AccountError("refused", `The server named ${said(`${url.protocol}//${url.host}`)}, which was not agreed to. Nothing was sent there.`);
    return url;
  };
  const locate = (path: string): URL => {
    const url = URL.parse(path, home);
    if (!url) throw new AccountError("invalid", "That is not an address.");
    const isBelow = !path.startsWith("/") && !URL.canParse(path);
    if (isBelow && !(url.origin === home.origin && url.pathname.startsWith(home.pathname))) throw new AccountError("refused", "That lies outside the address of this account.");
    return check(url);
  };

  const ask: Dav["request"] = async (method, path, { headers = {}, body, limitBytes = most.bytes } = {}) => {
    noLineBreak("A header field", ...Object.entries(headers).flat());
    let url = locate(path);
    // Written in small letters, so that ours replace those of the caller.
    const sent = { ...Object.fromEntries(Object.entries(headers).map(([name, value]) => [name.toLowerCase(), value])), "accept-encoding": "identity", authorization: signIn };
    const signal = AbortSignal.any([closed.signal, AbortSignal.timeout(most.ms)]);
    try {
      for (let redirects = 0; ; redirects++) {
        const response = await fetch(url.href, { method, headers: sent, signal, ...(body !== undefined && { body }) });
        const target = response.status >= 300 && response.status < 400 ? response.headers.get("location") : null;
        if (target === null || !onlyReads.has(method)) return { status: response.status, headers: response.headers, body: await readUpTo(response, limitBytes, url.hostname) };
        await response.body?.cancel();
        const next = URL.parse(target, url);
        // Also not to a host that was agreed to: a server does not decide where else the password goes.
        if (!next || next.origin !== url.origin || next.username || next.password || redirects >= most.redirects) throw new AccountError("refused", `${url.hostname} sent the request on to another place. The password was not sent there.`);
        url = next;
      }
    } catch (error) {
      if (closed.signal.aborted) throw new AccountError("unreachable", "The connection to this account is closed.");
      if (signal.aborted) throw new AccountError("unreachable", `${url.hostname} did not answer in time.`);
      throw accountError(error, url.hostname);
    }
  };

  const collections: Dav["collections"] = async (kind) => {
    const { type, is } = kinds[kind];
    let status = 0;
    // The library words its own errors, so the reason is kept here.
    let failed: unknown;
    const through = { fetch: (async (url: string, init: { method: string; headers: Record<string, string>; body?: string }) => {
      try {
        const answer = await ask(init.method, url, { headers: init.headers, limitBytes: most.listBytes, ...(init.body !== undefined && { body: init.body }) });
        status = answer.status;
        return new Response(new Uint8Array(answer.body), { status: answer.status, headers: { "content-type": answer.headers.get("content-type") ?? "" } });
      } catch (error) { failed = error; throw error; }
    }) as unknown as typeof globalThis.fetch };
    const find = async (rootUrl: string) => {
      const account = { accountType: type, serverUrl: rootUrl, rootUrl };
      const principalUrl = await fetchPrincipalUrl({ account, ...through });
      const homeUrl = await fetchHomeUrl({ account: { ...account, principalUrl }, ...through });
      return { homeUrl, answers: await propfind({ url: homeUrl, depth: "1", props: properties, ...through }) };
    };
    const explain = (error: unknown): never => {
      if (failed) throw failed;
      if (status === 401) throw new AccountError("password", "The password was refused. Use an app password, not your usual one.");
      throw new AccountError("refused", `${home.hostname} does not say where the ${kind === "calendar" ? "calendars" : "contacts"} are: ${said(error instanceof Error ? error.message : String(error))}`);
    };
    // The address may lead to the server as a whole. The well-known place then says where to begin.
    const { homeUrl, answers } = await find(home.href).catch((error: unknown) => (failed || status === 401 ? explain(error) : find(new URL(`/.well-known/${type}`, home).href).catch(explain)));
    if (status !== 207) return explain(new Error(`it answered ${status}`));
    return answers.flatMap(({ href, props }) => {
      const url = URL.parse(href ?? "", homeUrl);
      if (!url || !href || !props || !Object.hasOwn(asObject(props.resourcetype), is) || !mayAsk(url) || !holdsEvents(props.supportedCalendarComponentSet)) return [];
      const name = typeof props.displayname === "string" || typeof props.displayname === "number" ? said(String(props.displayname)) : "";
      return [{ url: url.href, name: name || said(lastFolder(url)) }];
    }).slice(0, most.collections);
  };

  let ending: Promise<void> | undefined;
  return { request: ask, collections, close: () => { closed.abort(); return ending ??= fetch.close?.() ?? Promise.resolve(); } };
}

export type DavEntry = { /** As the server wrote it: a path or a whole address, percent-encoded. */ href: string; isFolder: boolean; bytes: number | null; changed: Date | null };
/** What to ask a file server for, so that `readEntries` understands the answer. */
export const entriesBody = '<?xml version="1.0" encoding="utf-8"?><d:propfind xmlns:d="DAV:"><d:prop><d:resourcetype/><d:getcontentlength/><d:getlastmodified/></d:prop></d:propfind>';
/** The parser holds everything up meanwhile, so a longer list is not to be read. */
export const longestList = most.listBytes;
/** Reads the answer to a PROPFIND for files. It opens no connection: the library is given what has arrived already. */
export async function readEntries({ status, headers, body }: DavAnswer): Promise<DavEntry[]> {
  const arrived = (async () => new Response(new Uint8Array(body), { status, headers: { "content-type": headers.get("content-type") ?? "" } })) as unknown as typeof globalThis.fetch;
  const answers = await propfind({ url: "", props: {}, fetch: arrived });
  // An answer that is no list comes back as a single entry without properties.
  return answers.flatMap(({ href, props, ok }) => {
    if (!ok || !href || !props) return [];
    const { getcontentlength: bytes, getlastmodified: changed } = props as Record<string, unknown>;
    const [size, time] = [typeof bytes === "number" || (typeof bytes === "string" && bytes) ? Number(bytes) : NaN, new Date(typeof changed === "string" ? changed : NaN)];
    return [{ href, isFolder: Object.hasOwn(asObject(props.resourcetype), "collection"), bytes: Number.isSafeInteger(size) && size >= 0 ? size : null, changed: Number.isNaN(time.getTime()) ? null : time }];
  });
}

/**
 * Reads a calendar that is only a link. Whoever knows such an address can read it, so it stands in no error here, and no sign-in goes with it.
 * `fetch` belongs to the caller.
 */
export async function readLink(fetch: Fetch, address: string, limitBytes = most.bytes): Promise<string> {
  let url = URL.parse(address);
  if (url?.protocol !== "https:") throw new AccountError("invalid", "The address of the calendar has to start with https://.");
  const { hostname, origin } = url;
  const signal = AbortSignal.timeout(most.linkMs);
  try {
    for (let redirects = 0; ; redirects++) {
      const response = await fetch(url.href, { method: "GET", headers: { accept: "text/calendar", "accept-encoding": "identity" }, signal });
      const target = response.status >= 300 && response.status < 400 ? response.headers.get("location") : null;
      if (target === null) {
        if (response.ok) return (await readUpTo(response, limitBytes, hostname)).toString();
        await response.body?.cancel();
        throw new AccountError(response.status === 404 || response.status === 410 ? "gone" : "refused", `${hostname} did not give the calendar: it answered ${response.status}. Its address may have been changed there.`);
      }
      await response.body?.cancel();
      const next: URL | null = URL.parse(target, url);
      // Another server would learn the address.
      if (next?.origin !== origin || redirects >= most.redirects) throw new AccountError("refused", `${hostname} sent the request on to another place. The address of the calendar was not sent there.`);
      url = next;
    }
  } catch (error) {
    if (signal.aborted) throw new AccountError("unreachable", `${hostname} did not answer in time.`);
    throw accountError(error, hostname);
  }
}

async function readUpTo(response: Response, limit: number, host: string): Promise<Buffer> {
  const pieces: Uint8Array[] = [];
  let bytes = 0;
  // Leaving the loop early ends the connection.
  for await (const piece of response.body ?? []) {
    bytes += piece.length;
    if (bytes > limit) throw new AccountError("limit", `${host} sent more than is allowed.`);
    pieces.push(piece);
  }
  return Buffer.concat(pieces);
}

const asObject = (value: unknown): object => (typeof value === "object" && value !== null ? value : {});
/** A list of tasks is a calendar too for these servers. One that does not say what it holds counts as one for events. */
function holdsEvents(set: unknown): boolean {
  const parts = [(asObject(set) as { comp?: unknown }).comp ?? []].flat();
  return !parts.length || parts.some((part) => (asObject((asObject(part) as { _attributes?: unknown })._attributes) as { name?: unknown }).name === "VEVENT");
}
function lastFolder({ pathname }: URL): string {
  const last = pathname.split("/").findLast(Boolean) ?? "";
  try { return decodeURIComponent(last); } catch { return last; }
}

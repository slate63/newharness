import type { Fetch } from "@newharness/runtime";
import { setTimeout as wait } from "node:timers/promises";
import { isPrivateHost } from "../address/reach.ts";
import { blocks, readAddress } from "./address.ts";
import { firstOf, readable } from "./characters.ts";
import type { Robots } from "./robots.ts";

export type Fetched =
  | { ok: true; finalAddress: string; kind: "html" | "markdown" | "text" | "file"; bytes: Uint8Array; charset: string | null; /** With the ending of its kind. Empty for a page. */ fileName: string }
  | { ok: false; problem: string; /** The address it would have led on to, when `mayLeadTo` said no. */ leadsTo?: string };
export type FetchPageOptions = {
  fetch: Fetch; version: string; language: string; blockedSites: readonly string[]; ms: number; signal: AbortSignal;
  /** Null for an address the person typed. */
  robots: Robots | null;
  /** Asked before each redirect to another host is requested. Without it all are followed. */
  mayLeadTo?: (url: URL) => boolean;
};

const mostRedirects = 5, longestWait = 5, msForPdf = 60_000, msForRobots = 5000;
const megabyte = 1024 * 1024, largestPage = 5 * megabyte, largestFile = 20 * megabyte, largestRobots = 500_000;
const leadsOn = "This address leads on in a way that is not followed.";
const tooLarge = "This page is too large to read.";
const unknownType = "This is a file of an unknown type, which cannot be read.";

/** A sentence for the model and the person, in place of what was thrown. */
class Problem extends Error {}

const files: Record<string, string> = {
  "application/pdf": ".pdf", "application/vnd.openxmlformats-officedocument.wordprocessingml.document": ".docx",
  "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet": ".xlsx", "application/vnd.openxmlformats-officedocument.presentationml.presentation": ".pptx",
};
const others: Record<string, string> = { image: "a picture", video: "a video", audio: "a sound recording" };

const siteOf = (url: URL) => url.hostname.replace(/^www\./, "");

/** Ends when the signal does, also when the work itself does not listen to it. */
export function within<T>(work: () => Promise<T>, signal: AbortSignal): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const stop = () => reject(signal.reason as Error);
    if (signal.aborted) return stop();
    signal.addEventListener("abort", stop, { once: true });
    void work().then(resolve, reject).finally(() => signal.removeEventListener("abort", stop));
  });
}

/** Lets go of an answer nobody reads, which closes its connection. */
const discard = (response: Response) => { response.body?.cancel().catch(() => { /* It had ended already. */ }); };

/** The first bytes of an answer, after unpacking. What it says about its own length is not believed. */
async function read(response: Response, most: number, signal: AbortSignal): Promise<{ bytes: Buffer; whole: boolean }> {
  const reader = response.body?.getReader(), pieces: Uint8Array[] = [];
  if (!reader) return { bytes: Buffer.alloc(0), whole: true };
  let size = 0;
  try {
    while (size <= most) {
      const { done, value } = await within(() => reader.read(), signal);
      if (done) return { bytes: Buffer.concat(pieces), whole: true };
      pieces.push(value);
      size += value.length;
    }
    return { bytes: Buffer.concat(pieces).subarray(0, most), whole: false };
  } finally { reader.cancel().catch(() => { /* It had ended already. */ }); }
}

/** Refuses a site before anything looks its name up. The network helper checks the addresses behind the name. */
function checkSite(url: URL, blockedSites: readonly string[]): void {
  if (isPrivateHost(url.hostname)) throw new Problem("This address is inside a private network and is never opened.");
  if (blocks(blockedSites, url.hostname)) throw new Problem("The administrator does not allow this site.");
}

/** Where an answer leads on to, or nothing when it does not. */
function nextOf(response: Response, from: URL, redirects: number, blockedSites: readonly string[]): URL | undefined {
  const location = response.headers.get("location");
  if (location === null || ![301, 302, 303, 307, 308].includes(response.status)) return undefined;
  // A header arrives with one character for each byte.
  const target = /[\x80-\xff]/.test(location) && !/[^\0-\xff]/.test(location) ? Buffer.from(location, "latin1").toString() : location;
  const next = URL.canParse(target, from) ? readAddress(new URL(target, from).href) : undefined;
  if (redirects >= mostRedirects || !next?.ok || (from.protocol === "https:" && next.url.protocol === "http:")) throw new Problem(leadsOn);
  checkSite(next.url, blockedSites);
  return next.url;
}

/** Seconds a busy site asks to wait, by number or by date. */
export function secondsToWait(response: Pick<Response, "headers">): number | undefined {
  const text = response.headers.get("retry-after")?.trim() ?? "";
  if (/^\d+$/.test(text)) return Number(text);
  const at = /[a-z]/i.test(text) ? Date.parse(text) : Number.NaN;
  return Number.isNaN(at) ? undefined : Math.max(0, (at - Date.now()) / 1000);
}

function problemOf(status: number, site: string): string | undefined {
  if (status >= 200 && status < 300) return undefined;
  if ([401, 402, 403, 451].includes(status)) return `${site} refused to be read (${status}).`;
  if (status === 404 || status === 410) return "There is no page at this address.";
  return status === 429 || status === 503 ? `${site} asks to wait.` : `${site} answered with an error (${status}).`;
}

/** What a failed request means. The network helper gives its reason as the cause. */
function wordsFor(error: unknown, site: string): string {
  if (error instanceof Problem) return error.message;
  for (let cause = error, depth = 0; cause instanceof Error && depth < 5; cause = cause.cause, depth++) {
    const code = String((cause as NodeJS.ErrnoException).code ?? "");
    // Names of hosts stand in these sentences too, but have no spaces.
    if (cause.message.includes(" private address")) return "This address is inside a private network and is never opened.";
    if (cause.message.includes(" offline switch ")) return "The server's offline mode is on.";
    if (/CERT|SELF_SIGNED|UNABLE_TO_VERIFY/.test(code)) return `${site} has no valid certificate.`;
    if (cause.name === "AbortError" || cause.name === "TimeoutError" || code === "ETIMEDOUT" || cause.message.includes("connection timed out")) return `${site} did not answer in time.`;
    if (code.startsWith("Z_") || code.startsWith("ERR__ERROR_")) return "This page could not be read.";
  }
  return `${site} cannot be reached.`;
}

type Kind = { kind: "html" | "markdown" | "text" | "unknown" } | { kind: "file"; ending: string };
/** By the type the site gives. Without one, the beginning of the text decides later. */
function kindOf(type: string, url: URL): Kind {
  const ending = files[type] ?? (type === "" || type === "application/octet-stream" ? Object.values(files).find((each) => url.pathname.toLowerCase().endsWith(each)) : undefined);
  if (ending) return { kind: "file", ending };
  if (type === "") return { kind: "unknown" };
  if (type === "text/html" || type === "application/xhtml+xml") return { kind: "html" };
  if (type === "text/markdown" || type === "text/x-markdown") return { kind: "markdown" };
  const other = others[type.split("/", 1)[0] ?? ""];
  if (!other && /^text\/|^application\/(?:[\w.-]+\+)?(?:json|xml)$/.test(type)) return { kind: "text" };
  if (other) throw new Problem(`This is ${other}, which cannot be read.`);
  throw new Problem(type.length <= 100 && /^[\w.+-]+\/[\w.+-]+$/.test(type) ? `This is a file of the type ${type}, which cannot be read.` : unknownType);
}

function nameOf(url: URL, ending: string): string {
  const last = url.pathname.split("/").at(-1) ?? "";
  let name = last;
  try { name = decodeURIComponent(last); } catch { /* It stays as it stands in the address. */ }
  name = readable(name).replace(/[/\\\s]+/g, (signs) => (/[/\\]/.test(signs) ? "_" : " ")).trim();
  const base = name.toLowerCase().endsWith(ending) ? name.slice(0, -ending.length) : name;
  return `${firstOf(base, 100) || "file"}${ending}`;
}

/** Fetches one page and follows where it leads, within its time and size. Asks nobody whether the page may be opened: that comes before. */
export async function fetchPage(address: string, options: FetchPageOptions): Promise<Fetched> {
  const { fetch, blockedSites, robots } = options;
  const headers = {
    "user-agent": `NewHarness/${options.version} (+https://github.com/slate63/newharness)`,
    accept: "text/markdown, text/html;q=0.9, application/pdf;q=0.8, text/plain;q=0.8, */*;q=0.1",
    "accept-language": options.language,
  };
  const start = readAddress(address);
  if (!start.ok) return start;
  let url = start.url, triedAgain = false;

  const began = performance.now(), over = new AbortController(), signal = AbortSignal.any([options.signal, over.signal]);
  const late = () => over.abort(new DOMException("Too late", "TimeoutError"));
  let timer = setTimeout(late, options.ms);
  const ask = (target: URL, until: AbortSignal) => within(() => fetch(target.href.split("#", 1)[0] ?? "", { headers: { ...headers }, signal: until }), until);

  /** Whether the site's `robots.txt` allows the page. A site that cannot be reached is told apart from one that refuses. */
  const checkRobots = async (page: URL): Promise<void> => {
    if (!robots) return;
    let failure: unknown;
    const get = async (first: string) => {
      const until = AbortSignal.any([signal, AbortSignal.timeout(msForRobots)]);
      let at = new URL(first);
      for (let redirects = 0; ; redirects++) {
        const response = await ask(at, until).catch((error: unknown) => { if (redirects === 0) failure = error; throw error; });
        const next = nextOf(response, at, redirects, blockedSites);
        if (next) { discard(response); at = next; continue; }
        if (!response.ok) { discard(response); return { status: response.status, text: "" }; }
        const { bytes, whole } = await read(response, largestRobots, until);
        const text = new TextDecoder().decode(bytes);
        // A rule that was cut in the middle would say something else.
        return { status: response.status, text: whole ? text : text.slice(0, Math.max(text.lastIndexOf("\n"), text.lastIndexOf("\r"), 0)) };
      }
    };
    const allowed = await within(() => robots.allows(page.href, get), signal);
    if (!allowed) throw failure ?? new Problem(`${siteOf(page)} does not want to be read by programs.`);
  };

  try {
    checkSite(url, blockedSites);
    for (let redirects = 0; ; redirects++) {
      await checkRobots(url);
      let response = await ask(url, signal);
      if ((response.status === 429 || response.status === 503) && !triedAgain) {
        const seconds = secondsToWait(response);
        if (seconds !== undefined && seconds <= longestWait) {
          discard(response);
          triedAgain = true;
          await wait(seconds * 1000, undefined, { signal });
          response = await ask(url, signal);
        }
      }
      const next = nextOf(response, url, redirects, blockedSites);
      if (next) {
        discard(response);
        if (siteOf(next) !== siteOf(url) && options.mayLeadTo && !options.mayLeadTo(next)) return { ok: false, problem: leadsOn, leadsTo: next.href };
        url = next;
        continue;
      }
      const problem = problemOf(response.status, siteOf(url));
      if (problem) throw new Problem(problem);

      const header = response.headers.get("content-type") ?? "", type = (header.split(";", 1)[0] ?? "").trim().toLowerCase();
      const found = kindOf(type, url);
      if (found.kind === "file" && found.ending === ".pdf") { clearTimeout(timer); timer = setTimeout(late, Math.max(options.ms, msForPdf) - (performance.now() - began)); }
      const { bytes, whole } = await read(response, found.kind === "file" ? largestFile : largestPage, signal);
      if (!whole) throw new Problem(tooLarge);
      const charset = /;\s*charset\s*=\s*["']?([^\s"';]+)/i.exec(header)?.[1] ?? null;
      const kind = found.kind === "unknown" ? (/^[\s\ufeff]*</.test(bytes.subarray(0, 1024).toString()) ? "html" : "text") : found.kind;
      return { ok: true, finalAddress: url.href, kind, bytes, charset, fileName: found.kind === "file" ? nameOf(url, found.ending) : "" };
    }
  } catch (error) {
    return { ok: false, problem: wordsFor(error, siteOf(url)) };
  } finally {
    clearTimeout(timer);
    // Whatever is still open is not needed any more.
    over.abort();
  }
}

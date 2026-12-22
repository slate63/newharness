import type { SearchProvider } from "@newharness/protocol";
import type { Fetch } from "@newharness/runtime";
import type { z } from "zod";
import { isPrivateHost } from "../../address/reach.ts";
import { UserError } from "../../errors.ts";
import { blocks, readAddress } from "../address.ts";
import { firstOf, readable } from "../characters.ts";
import { secondsToWait } from "../fetch-page.ts";

export type FoundPage = { address: string; title: string; snippet: string; date: string | null };
export type SearchInput = { query: string; count: number; country: string; language: string; key: string; address: string; /** Of this server, for a service that wants to know who asks. */ version: string };
/** One search service. */
export type SearchAdapter = {
  id: Exclude<SearchProvider, "none">;
  /** The service allows its results to be stored. */
  keeps: boolean;
  /** The one host it is reached at, with its port. */
  host: (settings: { address: string; language: string }) => string;
  search: (input: SearchInput, fetch: Fetch, signal: AbortSignal) => Promise<FoundPage[]>;
};

const largestAnswer = 2 * 1024 * 1024, longestTitle = 200, longestSnippet = 500, longestWait = 86_400;

export const unusable = (service: string): UserError => new UserError("unavailable", `${service} gave an answer that cannot be used.`);

/** Answers are read only up to a size, counted after unpacking. What they say about their own length is not believed. */
export const limitedFetch = (fetch: Fetch, service: string): Fetch => async (url, init) => {
  const response = await fetch(url, init);
  let size = 0;
  const body = response.body?.pipeThrough(new TransformStream<Uint8Array, Uint8Array>({
    transform: (piece, out) => { size += piece.length; if (size > largestAnswer) out.error(unusable(service)); else out.enqueue(piece); },
  }));
  return new Response(body ?? null, { status: response.status, statusText: response.statusText, headers: response.headers });
};

/**
 * What a service means by refusing. Nothing of its answer is repeated, because it could hold the key.
 * `key` is left out for a service that takes none.
 */
export function refusal(service: string, response: Response, key?: string): UserError {
  const { status } = response, say = (words: string) => new UserError("unavailable", words);
  if (status === 401 || status === 403) return say(key ? `${service} refused the key.` : `${service} refused the request. Try again later${key === undefined ? "" : ", or enter a key"}.`);
  if (status === 402 || status === 432 || status === 433) return say(`The allowance at ${service} is used up.`);
  if (status !== 429) return unusable(service);
  const seconds = Math.ceil(secondsToWait(response) ?? 0);
  return say(`The limit at ${service} is reached. Try again ${seconds > 0 && seconds <= longestWait ? `in ${seconds.toLocaleString("en-US")} second${seconds === 1 ? "" : "s"}` : "later"}.`);
}

/** The answer of a service in the form it should have. */
export async function answerOf<Shape extends z.ZodType>(service: string, response: Response, shape: Shape, key?: string): Promise<z.infer<Shape>> {
  if (!response.ok) {
    response.body?.cancel().catch(() => { /* It had ended already. */ });
    throw refusal(service, response, key);
  }
  const text = await response.text();
  let answer: unknown;
  try { answer = JSON.parse(text); } catch { throw unusable(service); }
  const read = shape.safeParse(answer);
  if (!read.success) throw unusable(service);
  return read.data;
}

/** A text without its tags, also without those that only come together when another is taken out of them. */
function withoutTags(text: string): string {
  let kept = "";
  let signs: number[] = [];
  for (const part of text.split(/(?=<)|(?<=>)|(?=>)/)) {
    if (part.startsWith("<")) signs.push(kept.length);
    if (part !== ">") { kept += part; continue; }
    const start = signs.pop();
    if (start !== undefined && /^<[!/]?[a-z-]/i.test(kept.slice(start, start + 3))) kept = kept.slice(0, start);
    else { kept += part; signs = []; }
  }
  return kept;
}

const named: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " " };
/** Words of a service on one line, without tags and without what nobody can see. That goes first too, because it can hide a tag. */
function plain(text: string, most: number): string {
  const words = withoutTags(readable(firstOf(text, 20 * most))).replace(/&(?:#(\d{1,7})|#x([\da-f]{1,6})|(amp|lt|gt|quot|apos|nbsp));/gi, (whole, decimal?: string, hex?: string, name?: string) => {
    if (name) return named[name.toLowerCase()] ?? whole;
    const code = decimal ? Number(decimal) : Number.parseInt(hex ?? "", 16);
    return code <= 0x10ffff ? String.fromCodePoint(code) : "";
  });
  return firstOf(readable(words).toWellFormed().replace(/\s+/g, " ").trim(), most).trimEnd();
}

/** The results that may be shown and opened, at most so many. A service could name any address, also one at home. */
export function usable(found: readonly FoundPage[], blockedSites: readonly string[], most: number): FoundPage[] {
  const pages: FoundPage[] = [];
  // Far more than were asked for are not even looked at.
  for (const { address, title, snippet, date } of found.slice(0, 10 * most)) {
    const read = readAddress(address);
    if (!read.ok || isPrivateHost(read.url.hostname) || blocks(blockedSites, read.url.hostname)) continue;
    pages.push({ address: read.url.href, title: plain(title, longestTitle), snippet: plain(snippet, longestSnippet), date });
    if (pages.length === most) break;
  }
  return pages;
}

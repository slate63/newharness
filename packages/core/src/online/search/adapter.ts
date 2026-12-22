import type { SearchProvider } from "@newharness/protocol";
import type { Fetch } from "@newharness/runtime";
import { UserError } from "../../errors.ts";

export type FoundPage = { address: string; title: string; snippet: string; date: string | null };
export type SearchInput = { query: string; count: number; country: string; language: string; key: string; address: string };
/** One search service. */
export type SearchAdapter = {
  id: Exclude<SearchProvider, "none">;
  /** The service allows its results to be stored. */
  keeps: boolean;
  /** The one host it is reached at, with its port. */
  host: (settings: { address: string; language: string }) => string;
  search: (input: SearchInput, fetch: Fetch, signal: AbortSignal) => Promise<FoundPage[]>;
};

const largestAnswer = 2 * 1024 * 1024;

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

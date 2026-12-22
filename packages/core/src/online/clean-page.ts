import { join } from "node:path";
import { apart } from "../apart.ts";

export type PageInput = { bytes: Uint8Array; kind: "html" | "markdown" | "text"; charset: string | null; address: string; number: number };
export type Cleaned = { ok: true; title: string; date: string | null; text: string; links: string[] } | { ok: false; problem: string };

const read = apart<PageInput, Cleaned>(join(import.meta.dirname, "page-worker.ts"), { megabytes: 256, longestMs: 10_000 });

/** The text of a page as Markdown, with hidden parts taken out and numbers in the place of addresses. A page is hostile until shown otherwise. */
export async function cleanPage(input: PageInput): Promise<Cleaned> {
  const outcome = await read(input);
  // The reason is not passed on: it can hold words of the page.
  return outcome.ended === "answered" ? outcome.result : { ok: false, problem: "This page could not be read." };
}

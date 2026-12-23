import type { WebSource } from "@newharness/protocol";
import { strings } from "../strings.ts";
import { mathBlockClass, mathClass } from "./parse.ts";

/** The numbers of web pages in a reply, such as [3]. Which of them count is decided as the server does it when it checks a reply. */

const rows = /(?:\[[1-9]\d{0,2}\])+/g;
const nameBefore = /[\p{L}_]$/u;
/** Written without spaces, so a letter before a number says nothing. */
const withoutSpaces = /[\p{scx=Han}\p{scx=Hiragana}\p{scx=Katakana}\p{scx=Thai}\p{scx=Lao}\p{scx=Khmer}\p{scx=Myanmar}]$/u;
const longestFigure = 20;

/** Whether what ends here goes on with the bracket: `items[3]` is a place in a list, and `\[3]` was not meant as a number. */
function belongsToName(text: string, end: number): boolean {
  if (/[\]\\]/.test(text.charAt(end - 1))) return true;
  let at = end;
  while (at > 0 && end - at < longestFigure && /\p{N}/u.test(text.charAt(at - 1))) at--;
  // Two, because a letter can take two.
  const before = text.slice(Math.max(0, at - 2), at);
  return nameBefore.test(before) && !withoutSpaces.test(before);
}

/** The text in pieces: what stays, and the numbers that become buttons. */
export function splitPageNumbers(text: string, known: ReadonlySet<number>): (string | number)[] {
  const parts: (string | number)[] = [];
  let from = 0;
  for (const { 0: row, index } of text.matchAll(rows)) {
    if (belongsToName(text, index)) continue;
    const end = index + row.length;
    for (const { 0: written, index: at } of row.matchAll(/\[\d+\]/g)) {
      const start = index + at, number = Number(written.slice(1, -1));
      // What follows in brackets makes it the text of a link.
      if (!known.has(number) || (start + written.length === end && text.charAt(end) === "(")) continue;
      if (start > from) parts.push(text.slice(from, start));
      parts.push(number);
      from = start + written.length;
    }
  }
  if (from < text.length || parts.length === 0) parts.push(text.slice(from));
  return parts;
}

export type PagePlace = { holder: HTMLElement; source: WebSource };
const leftAlone = `a, code, pre, .${mathClass}, .${mathBlockClass}`;

/** Puts an empty element in the place of each number whose page the reply names. Called on text that was sanitised; it adds nothing of the text's own. */
export function placePageNumbers(content: DocumentFragment, sources: readonly WebSource[]): PagePlace[] {
  const byNumber = new Map(sources.map((source) => [source.number, source])), known = new Set(byNumber.keys());
  const places: PagePlace[] = [], texts: Text[] = [];
  const walker = document.createTreeWalker(content, NodeFilter.SHOW_TEXT);
  while (walker.nextNode()) texts.push(walker.currentNode as Text);
  for (const text of texts) {
    if (!text.data.includes("[") || text.parentElement?.closest(leftAlone)) continue;
    const parts = splitPageNumbers(text.data, known);
    if (parts.every((part) => typeof part === "string")) continue;
    text.replaceWith(...parts.map((part) => {
      const source = typeof part === "number" ? byNumber.get(part) : undefined;
      if (!source) return String(part);
      const holder = document.createElement("span");
      places.push({ holder, source });
      return holder;
    }));
  }
  return places;
}

/**
 * What each number of a page shows, given all numbers of a reply in their order: only what is missing from its own sentence.
 * When the reply was drawn with more or fewer numbers of a page than the server counted, nobody can say which is which, and each shows all that is missing.
 */
export function sourcesInOrder(numbers: readonly number[], sources: readonly WebSource[]): WebSource[] {
  const drawn = new Map<number, number>(), doubted = new Map<number, Map<number, string[]>>();
  for (const number of numbers) drawn.set(number, (drawn.get(number) ?? 0) + 1);
  for (const { number, places } of sources) if (places && places.count === drawn.get(number)) doubted.set(number, new Map(places.doubts.flatMap(({ at, missing }) => at.map((place) => [place, missing]))));
  const byNumber = new Map(sources.map((source) => [source.number, source])), passed = new Map<number, number>();
  return numbers.flatMap((number) => {
    const source = byNumber.get(number), doubts = doubted.get(number), place = passed.get(number) ?? 0;
    passed.set(number, place + 1);
    if (!source) return [];
    if (!doubts) return [source];
    const missing = doubts.get(place) ?? [];
    return [{ ...source, check: missing.length ? "missing" : "ok", missing }];
  });
}

/** Words of a site on one line, without what would make them more than words in a document. The same as in an exported conversation. */
const plain = (text: string): string => text.replace(/\s+/g, " ").replace(/[\\`*_~<>[\]]/g, "\\$&");

/** A reply for the clipboard, with the pages it names that were read. */
export function withSources(text: string, sources: readonly WebSource[]): string {
  const read = new Map(sources.filter(({ address, readAt }) => address && readAt).map((source) => [source.number, source]));
  if (read.size === 0) return text;
  const lines = [...read.values()].sort((a, b) => a.number - b.number).map(({ number, title, site, address, readAt }) => strings.web.copiedSource(number, plain(title || site), address, readAt.slice(0, 10)));
  return `${text}\n\n${strings.chat.sources}:\n\n${lines.join("\n")}`;
}

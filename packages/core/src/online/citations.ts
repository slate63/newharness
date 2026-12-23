import type { WebPage, WebSource } from "@newharness/protocol";
import { visible } from "../built-in/words.ts";
import type { PrefixPart } from "../conversation/prefix.ts";
import { asSource } from "../conversation/source.ts";
import { estimateTokens } from "../conversation/tokens.ts";
import { UserError } from "../errors.ts";
import type { UserSpace } from "../users/space.ts";
import { firstOf } from "./characters.ts";
import { addresses, closest, type Comparable, missingFrom, pageNumbers, prepared, quotations, sentences } from "./compare-text.ts";
import { webOn } from "./switch.ts";
import type { Web } from "./web.ts";

type Span = { start: number; end: number };

/** What stands in the place of code and addresses: a sign that is no letter and ends no sentence. */
const covered = "-";
/** Belongs to the word or sentence before it, whatever that is. */
const joined = "\u2060";
const coverAll = (text: string, pattern: RegExp, sign: string) => text.replace(pattern, (whole) => sign.repeat(whole.length));

const beginsBlock = /^[ \t>]*(?:[-*+][ \t]+|\d{1,9}[.)][ \t]+|#{1,6}[ \t]+|\|)/;

/** The text in the same length, line for line, with spaces for blocks of code, definitions of links and the marks of lists and headings. `joins`: a line that goes on the paragraph before it. */
function linesOf(text: string): { text: string; joins: boolean }[] {
  const lines: { text: string; joins: boolean }[] = [];
  let fence = "", inList = false, afterBlank = true, open = false;
  for (const line of text.replaceAll("\r", " ").split("\n")) {
    const blank = { text: " ".repeat(line.length), joins: false };
    const mark = /^[ \t>]*(?:(?:[-*+]|\d{1,9}[.)])[ \t]+)?(`{3,}|~{3,})(.*)$/.exec(line);
    if (fence) {
      if (mark?.[1]?.startsWith(fence) && !mark[2]?.trim()) fence = "";
      lines.push(blank);
      continue;
    }
    if (mark && !(mark[1]?.startsWith("`") && mark[2]?.includes("`"))) { fence = mark[1] ?? ""; lines.push(blank); open = false; afterBlank = true; continue; }
    if (!line.trim()) { lines.push(blank); open = false; afterBlank = true; continue; }
    const begins = beginsBlock.exec(line)?.[0], indented = /^(?: {4}|\t)/.test(line);
    // Four spaces make code, but not in the middle of a paragraph or of a list.
    if ((afterBlank && indented && !inList) || /^ {0,3}\[[^\]]+\]:[ \t]*<?(?:https?:|\/)/i.test(line)) { lines.push(blank); open = false; continue; }
    if (begins && !/[#|]/.test(begins)) inList = true;
    else if (afterBlank && !/^\s/.test(line)) inList = false;
    lines.push({ text: begins && !begins.endsWith("|") ? " ".repeat(begins.length) + line.slice(begins.length) : line, joins: open && !begins });
    // A heading and a row of a table end with their line.
    open = !(begins && /[#|]$/.test(begins.trim()));
    afterBlank = false;
  }
  return lines;
}

/** Covers code inside a paragraph: from some backticks to the next that are as many. */
function withoutInlineCode(text: string): string {
  const ticks = [...text.matchAll(/`+/g)], later = new Map(ticks.map((match, place) => [match[0].length, place]));
  let kept = "", from = 0;
  for (let place = 0; place < ticks.length; place++) {
    const opening = ticks[place] as RegExpExecArray, { length } = opening[0];
    if ((later.get(length) ?? 0) <= place) continue;
    let end = place + 1;
    while (ticks[end]?.[0].length !== length) end++;
    const until = (ticks[end]?.index ?? 0) + length;
    kept += text.slice(from, opening.index) + covered.repeat(until - opening.index);
    from = until;
    place = end;
  }
  return kept + text.slice(from);
}

/** Covers what stands in quotation marks but for its end, because only the last sentence of a quotation can end the one it stands in. */
function withoutQuoted(text: string): string {
  const signs = text.split("");
  for (const { text: quoted, at } of quotations(text)) signs.fill(covered, at, at + quoted.length - 1);
  return signs.join("");
}

/** Where the sentences of a text stand, and the numbers of pages in them. A number behind the end of a sentence belongs to it. */
function parsed(text: string): { spans: Span[]; numbers: { number: number; at: number }[] } {
  // Paragraph by paragraph, because no code and no quotation goes beyond one.
  const paragraphs: string[] = [];
  for (const line of linesOf(text)) {
    if (line.joins) paragraphs.push(`${paragraphs.pop() ?? ""} ${line.text}`);
    else paragraphs.push(line.text);
  }
  const spans: Span[] = [], numbers: { number: number; at: number }[] = [];
  let begin = 0;
  for (const paragraph of paragraphs) {
    const words = withoutInlineCode(paragraph);
    for (const row of words.matchAll(pageNumbers)) for (const one of row[0].matchAll(/\d+/g)) numbers.push({ number: Number(one[0]), at: begin + row.index + one.index });
    const plain = withoutQuoted(coverAll(coverAll(words, pageNumbers, joined), addresses, covered));
    for (const { segment, index } of sentences.segment(coverAll(plain, /[*_~]/g, joined))) {
      if (!segment.trim()) continue;
      const start = begin + index + segment.search(/\S/), end = begin + index + segment.trimEnd().length;
      const empty = !segment.replaceAll(joined, "").trim(), last = spans.at(-1);
      // Numbers alone go with what was said before them.
      if (empty && last) last.end = end; else spans.push({ start, end });
    }
    begin += paragraph.length + 1;
  }
  return { spans, numbers };
}

/** The sentences of a text in Markdown as they are written, without blocks of code and the marks of lists and headings. */
export const sentencesOf = (text: string): string[] => parsed(text).spans.map(({ start, end }) => text.slice(start, end));

/** Each number of a page that a text names, such as [3], with the sentence it belongs to. None are found in code and links. */
export function citedPages(text: string): { sentence: string; number: number }[] {
  const { spans, numbers } = parsed(text);
  let place = 0;
  return numbers.map(({ number, at }) => {
    while ((spans[place]?.end ?? Number.POSITIVE_INFINITY) <= at) place++;
    const { start, end } = spans[place] ?? { start: at, end: at };
    return { sentence: text.slice(start, end), number };
  });
}

const mostNumbers = 50, mostMissing = 10, longestMissing = 200;
/**
 * What a finished reply says of web pages, for the person to look at: whether each page it names exists and was read, and which figures and quotations
 * of its sentences are not there. That something stands on the page does not make the sentence true. Nothing in a conversation that has to do with no web.
 */
export function webSources(web: Web, space: UserSpace, conversationId: string, text: string): WebSource[] | undefined {
  const pages = new Map(web.pages.lasting(space, conversationId).map((page) => [page.number, page]));
  if (!pages.size && !(web.ready("pages") && webOn(space, conversationId))) return undefined;
  const said = new Map<number, string[]>(), cited = citedPages(text);
  for (const { number, sentence } of cited.slice(0, mostNumbers)) said.set(number, [...(said.get(number) ?? []), sentence]);
  if (!said.size) return undefined;
  return [...said].map(([number, given]) => sourceOf(web, space, conversationId, number, pages.get(number), given, cited.filter((each) => each.number === number).length));
}

/** The sentences with something that a page does not hold, each once, with their places among those given. */
export function doubtsIn(said: readonly string[], page: string | Comparable): { sentence: string; at: number[]; missing: string[] }[] {
  const places = new Map<string, number[]>();
  for (const [place, sentence] of said.entries()) places.set(sentence, [...(places.get(sentence) ?? []), place]);
  return [...places].map(([sentence, at]) => ({ sentence, at, missing: missingFrom(sentence, page) })).filter(({ missing }) => missing.length);
}

/** `said`: the sentences that name the page, of those that are looked at. `count`: how often the whole reply names it. */
function sourceOf(web: Web, space: UserSpace, conversationId: string, number: number, page: WebPage | undefined, said: string[], count: number): WebSource {
  const { address, site, title, date } = page ?? { address: "", site: "", title: "", date: null };
  const source = { number, address, site, title, date, readAt: "", missing: [], quote: "" };
  if (!page) return { ...source, check: "no-page" };
  const saved = page.state === "read" ? savedText(web, space, conversationId, number) : undefined;
  if (saved === undefined) return { ...source, check: "not-read" };
  const doubts = doubtsIn(said, prepared(saved)), shown = (missing: string[]) => [...new Set(missing)].slice(0, mostMissing).map((each) => firstOf(each, longestMissing));
  const missing = shown(doubts.flatMap((each) => each.missing));
  const first = said[0] ?? "", doubtful = doubts[0]?.sentence ?? first;
  const atAll = doubts.length === 0 || doubts[0]?.at.length === count;
  return {
    ...source, readAt: page.at, check: missing.length ? "missing" : "ok", missing, quote: closest(doubtful, saved) || (doubtful === first ? "" : closest(first, saved)),
    ...(atAll ? {} : { places: { count, doubts: doubts.map((each) => ({ at: each.at, missing: shown(each.missing) })) } }),
  };
}
/** Nothing when its file is gone, so that the other pages are still looked at. */
function savedText(web: Web, space: UserSpace, conversationId: string, number: number): string | undefined {
  try { return web.pages.text(space, conversationId, number).text; } catch (error) { if (error instanceof UserError) return undefined; throw error; }
}

const roomForPages = 300;
/** The pages that were read, for the model that has only a summary of what came before. */
export function pagesRead(web: Web, space: UserSpace, conversationId: string, compacting: boolean): PrefixPart[] {
  if (!compacting && !space.storeFor(conversationId).path(conversationId).some((event) => event.kind === "prefix" && event.body.reason === "compaction")) return [];
  const { model } = space.conversation(conversationId).model;
  const pages = web.pages.lasting(space, conversationId).filter(({ state }) => state === "read").sort((a, b) => b.at.localeCompare(a.at) || b.number - a.number);
  const part = (lines: string[]) => asSource("Web pages read here, newest first", lines.join("\n"));
  const lines: string[] = [];
  for (const { number, site, title } of pages) {
    const line = `[${number}] ${site}: ${visible(title).replace(/\s+/g, " ").trim()}`;
    if (estimateTokens(part([...lines, line]), model) > roomForPages) break;
    lines.push(line);
  }
  return lines.length ? [{ name: "Web pages", text: part(lines), outside: true }] : [];
}

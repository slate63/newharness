import { splitPassages } from "../projects/projects.ts";
import { lexicalScores, rankByScore } from "../search/rank.ts";
import { firstOf, withoutHidden } from "./characters.ts";

const marksOf = (name: string): RegExp => new RegExp(String.raw`(?<!(?:(?![\p{scx=Han}\p{scx=Hiragana}\p{scx=Katakana}\p{scx=Thai}\p{scx=Lao}\p{scx=Khmer}\p{scx=Myanmar}])\p{L}|_)\p{N}{0,20}|[\]\\])(?:\[${name}\])+(?!\()`, "gu");
/** Numbers of pages, one or several in a row. A name before them makes them code, but not a word of a language that writes without spaces. A bracket behind them makes them a link. */
export const pageNumbers = marksOf(String.raw`[1-9]\d{0,2}`);
/** The same, and the letters of files between them or alone, such as [3][A]. */
export const sourceMarks = marksOf(String.raw`(?:[1-9]\d{0,2}|[A-Z])`);
/** Addresses, and what links lead to. */
export const addresses = /\]\((?:[^()\s]|\([^()\s]*\))*\)|\b(?:https?:\/\/|www\.)\S*[^\s.,;:!?)\]]/gi;
const inQuotes = {
  double: /(?<![\p{L}\p{N}.,;:!?…)\]])["“”„‟«»＂]([^"“”„‟«»＂]{1,2000})["“”„‟«»＂](?![\p{L}\p{N}])/gu,
  // Between letters it is an apostrophe.
  single: /(?<![\p{L}\p{N}.,;:!?…)\]])['‘’‚‛‹›]((?:[^'‘’‚‛‹›]|(?<=\p{L})['’](?=\p{L})){1,2000})['‘’‚‛‹›](?![\p{L}\p{N}])/gu,
};
/** The passages in quotation marks, with where each begins behind its mark. */
export const quotations = (text: string): { text: string; at: number }[] =>
  Object.values(inQuotes).flatMap((marks) => [...text.matchAll(marks)].map((match) => ({ text: match[1] ?? "", at: match.index + 1 })));

const thousands = /(?<!\d|\d[.,'])([1-9]\d{0,2})([.,' ])(\d{3}(?:\2\d{3})*)(?!\d)/g;

/** One kind of white space, quotation marks and dashes, no marks for thousands and a point for decimals. */
function uniform(text: string, spaceJoins: boolean): string {
  return text.normalize("NFC").replace(/\s+/g, " ").replace(/["“”„‟«»＂]/g, "\"").replace(/['‘’‚‛‹›]/g, "'").replace(/[\u2010-\u2015\u2212\ufe58\ufe63\uff0d]/g, "-")
    .replace(thousands, (whole, first: string, mark: string, rest: string) => (mark === " " && !spaceJoins ? whole : first + rest.replaceAll(mark, "")))
    .replace(/(?<=\d),(?=\d)/g, ".").trim();
}
/** The text in one way of writing, for comparing it with another: white space, quotation marks, dashes, and marks for thousands and decimals. */
export const alike = (text: string): string => uniform(text, true);

/** Only its words and signs, without quotation marks and those of Markdown, so that a passage is found across a link or bold type. */
const bare = (text: string): string => alike(text.replace(addresses, "]")).replace(/["'*_`~[\]\\]/g, "").replace(/ +/g, " ").toLowerCase();

const withoutZeros = (figure: string) => figure.replace(/^0+(?=\d)/, "");
/** A page made ready for being compared with several sentences. */
export type Comparable = { figures: ReadonlySet<string>; words: string };
export function prepared(page: string): Comparable {
  const figures = new Set<string>(), text = page.replace(addresses, "]");
  // "12 240" can be one figure or two.
  for (const written of [uniform(text, true), uniform(text, false)]) {
    for (const [figure] of written.matchAll(/\d+(?:\.\d+)*/g)) {
      figures.add(withoutZeros(figure));
      const parts = figure.split(".");
      // Such as a date.
      if (parts.length > 2) for (const part of parts) figures.add(withoutZeros(part));
    }
  }
  return { figures, words: bare(page) };
}

/** What a passage says, in the way of writing of `Comparable.words`. What was left out of it is not on the page as such, so it is in pieces there. */
export const piecesOf = (text: string): string[] => bare(text).split(/\.{3,}|…/).map((part) => part.replace(/^[\s.,;:!?-]+/, "").replace(/(?<![\s.,;:!?-])[\s.,;:!?-]+$/, "")).filter(Boolean);

const writtenFigure = /(?<!\d|\d[.,'’])[1-9]\d{0,2}(?:\s\d{3})+(?!\d)(?:[.,]\d+)?|\d+(?:[.,'’]\d+)*/g;
const parted = (text: string, by: RegExp) => text.split(by).map((part) => withoutZeros(alike(part)));

/** The figures with two or more digits, and the passages of three or more words in quotation marks, that a sentence has and a page does not, as they are written. */
export function missingFrom(sentence: string, page: string | Comparable): string[] {
  const { figures, words } = typeof page === "string" ? prepared(page) : page;
  const said = withoutHidden(sentence).replace(pageNumbers, " ").replace(addresses, "]").replace(/^\s*\d{1,9}[.)]\s/, "");
  const missing = new Set<string>();
  for (const [written] of said.matchAll(writtenFigure)) {
    if (written.replace(/\D/g, "").length < 2 || figures.has(withoutZeros(alike(written)))) continue;
    const pieces = /\s/.test(written) ? parted(written, /\s/) : parted(written, /[.,'’]/);
    if ((/\s/.test(written) || pieces.length > 2) && pieces.every((piece) => figures.has(piece))) continue;
    missing.add(written.replace(/\s/g, " "));
  }
  for (const { text } of quotations(said)) {
    const parts = piecesOf(text);
    if (parts.join(" ").split(" ").length >= 3 && !parts.every((part) => words.includes(part))) missing.add(text.replace(/\s+/g, " ").trim());
  }
  return [...missing];
}

export const sentences = new Intl.Segmenter("en", { granularity: "sentence" });
const longestQuote = 300;
/** The passage of a page closest to a sentence, by words. Empty when they share none. */
export function closest(sentence: string, page: string): string {
  const best = (texts: string[]) => rankByScore(lexicalScores(alike(sentence.replace(pageNumbers, " ").replace(addresses, "]")), texts.map(alike)))[0];
  const passages = splitPassages(page).map(({ text }) => text), passage = passages[best(passages) ?? -1];
  if (passage === undefined) return "";
  const lines = passage.replace(addresses, "]").replace(/^#+ |[*`[\]\\]/gm, "").split("\n").flatMap((line) => [...sentences.segment(line)].map(({ segment }) => segment.trim())).filter(Boolean);
  return firstOf(lines[best(lines) ?? 0] ?? "", longestQuote);
}

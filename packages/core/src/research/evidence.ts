import { withoutHidden } from "../online/characters.ts";
import { sentencesOf } from "../online/citations.ts";
import { type Comparable, piecesOf, prepared, sourceMarks } from "../online/compare-text.ts";

/** One thing that a page or a file says. `part`: the number of the part of the question, from 1. `copied`: the words that prove it. A fact from a file has `file`, the page 0 and no site. */
export type Fact = { number: number; part: number; fact: string; copied: string; page: number; site: string; file?: string };

const fewestWords = 5;
const words = new Intl.Segmenter("en", { granularity: "word" });
/** Not counted by spaces, which some languages do not write. */
function enoughWords(text: string): boolean {
  let count = 0;
  for (const { isWordLike } of words.segment(text)) if (isWordLike && ++count === fewestWords) return true;
  return false;
}

/** The facts whose copied words stand in the saved text of their page. Those from a file stay, because code copied them. */
export function keepProven(facts: Fact[], pageText: (number: number) => string): Fact[] {
  const pages = new Map<number, Comparable>();
  return facts.filter(({ file, page, copied }) => {
    if (file !== undefined) return true;
    const pieces = piecesOf(withoutHidden(copied));
    if (!pieces.some(enoughWords)) return false;
    const text = pages.get(page) ?? prepared(pageText(page));
    pages.set(page, text);
    return pieces.every((piece) => text.words.includes(piece));
  });
}

const originOf = ({ file, site }: Fact): string => (file === undefined ? `site ${site}` : `file ${file}`);

/** The numbers of the parts, from 1, without two facts from two different sites. A file counts as a site. */
export function thinParts(facts: Fact[], parts: number): number[] {
  return Array.from({ length: parts }, (_, index) => index + 1).filter((part) => new Set(facts.filter((fact) => fact.part === part).map(originOf)).size < 2);
}

/** The letter of each file, in the order in which the files first come up. */
export function fileLetters(facts: Fact[]): Map<string, string> {
  const files = [...new Set(facts.flatMap(({ file }) => (file === undefined ? [] : [file])))];
  return new Map(files.slice(0, 26).map((file, index) => [file, String.fromCharCode(65 + index)]));
}

/** The numbers and letters in a row such as [3][A]. */
export const namesIn = (row: string): string[] => row.slice(1, -1).split("][");
const withoutCode = (text: string): string => text.replace(/(?<!`)(`+)[^`]*\1(?!`)/g, (code) => " ".repeat(code.length));
/** The numbers of pages and letters of files that a text names, each once. None are found in code. */
export const namesOf = (text: string): string[] => [...new Set([...withoutCode(text).matchAll(sourceMarks)].flatMap(([row]) => namesIn(row)))];

/** Where the sentences of a text stand, each with the numbers and letters behind it. */
export function spansOf(text: string): { start: number; end: number }[] {
  // Sentences are found by the numbers behind them, so letters have to look like numbers there.
  const numbered = text.replace(sourceMarks, (row) => row.replace(/[A-Z]/g, "1"));
  let sought = 0;
  return sentencesOf(numbered).map((sentence) => {
    const start = numbered.indexOf(sentence, sought);
    sought = start + sentence.length;
    return { start, end: sought };
  });
}

const oneSource = " (one source)";
/** Puts "(one source)" behind the numbers of each sentence that rests on one site or one file alone, and takes it away where a model wrote it. */
export function markSingleSource(text: string, facts: Fact[]): string {
  const letters = fileLetters(facts), origins = new Map(facts.map((fact) => [fact.file === undefined ? String(fact.page) : letters.get(fact.file), originOf(fact)]));
  const said = text.replace(/\] ?\(one source\)/gi, "]");
  let marked = "", from = 0;
  for (const { start, end: until } of spansOf(said)) {
    const known = [...withoutCode(said.slice(start, until)).matchAll(sourceMarks)].filter(([row]) => namesIn(row).some((name) => origins.has(name)));
    const last = known.at(-1);
    if (!last || new Set(known.flatMap(([row]) => namesIn(row)).map((name) => origins.get(name)).filter(Boolean)).size !== 1) continue;
    const end = start + last.index + last[0].length;
    marked += said.slice(from, end) + oneSource;
    from = end;
  }
  return marked + said.slice(from);
}

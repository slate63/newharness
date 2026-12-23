import type { Token, Tokens } from "marked";
import { type Block, readBlocks } from "./blocks.ts";
import { Work } from "./careful-lexer.ts";

/**
 * `text.slice(from, to)` is the source of the slide with its notes, and `text.slice(from, end)` without them. The places in `blocks` count in the whole text, too.
 * `blocks` holds everything but the notes, also the heading that gives the title. A column begins with its own heading, and
 * what stands before the first one is only in `blocks`.
 */
export type Slide = { from: number; end: number; to: number; title: string; blocks: Block[]; columns: [Block[], Block[]] | null; notes: string };

type Line = { from: number; /** Without the blanks at its end. */ to: number; text: string };

function* linesOf(text: string, start: number): Generator<Line> {
  for (let from = start; from < text.length; ) {
    const end = text.indexOf("\n", from), next = end < 0 ? text.length : end + 1, line = text.slice(from, next).trimEnd();
    yield { from, to: from + line.length, text: line };
    from = next;
  }
}

/** Where the text begins behind lines such as `title: x` between two lines of dashes at its very start. */
function behindFrontMatter(text: string): number {
  let first = true;
  for (const { to, text: line } of linesOf(text, 0)) {
    if (first && line !== "---") return 0;
    if (!first && line === "---") {
      const end = text.indexOf("\n", to);
      return end < 0 ? text.length : end + 1;
    }
    if (!first && line !== "" && !/^[\w-]+:(?:\s|$)/.test(line)) return 0;
    first = false;
  }
  return 0;
}

/** A slide by its places in the text. `end` is where its blocks end, and `notes` where its notes begin. */
type Piece = { from: number; end: number; notes: number; to: number };

/**
 * The lines are looked at before the Markdown is read, because there three dashes right below a text make it a heading, and
 * "Notes:" right below a list belongs to its last entry.
 */
function piecesOf(text: string): Piece[] {
  const pieces: Piece[] = [];
  let piece: Piece | null = null, fence = "", noted = false;
  for (const { from, to, text: line } of linesOf(text, behindFrontMatter(text))) {
    if (!fence && line === "---") {
      if (piece) pieces.push(piece);
      piece = null;
      noted = false;
      continue;
    }
    if (line === "") continue;
    piece ??= { from, end: from, notes: -1, to };
    piece.to = to;
    if (!fence && !noted && line === "Notes:") {
      noted = true;
      piece.notes = to;
    }
    if (!noted) piece.end = to;
    // Behind an opening row of backticks no other may stand in its line, or it is code in a line.
    const marks = /^ {0,3}(`{3,}(?=[^`]*$)|~{3,})/.exec(line)?.[1] ?? "";
    if (!fence) fence = marks;
    else if (marks.startsWith(fence) && line.trimStart() === marks) fence = "";
  }
  if (piece) pieces.push(piece);
  return pieces;
}

const blockTypes = new Set(["list", "list_item", "blockquote"]);
/** The words that are read in what the library found: without marks, addresses, pictures, tables and blocks of code. */
function wordsOf(token: Token): string {
  if (token.type === "inlineMath") return String((token as Tokens.Generic)["tex"]);
  if (["table", "code", "blockMath", "image", "html", "br", "checkbox", "space", "def", "hr"].includes(token.type)) return " ";
  const inside = token.type === "list" ? (token as Tokens.List).items : "tokens" in token ? token.tokens : undefined;
  if (inside) return inside.map(wordsOf).join(blockTypes.has(token.type) ? " " : "");
  return "text" in token && typeof token.text === "string" ? token.text : "";
}

/** `tokens` holds what the library read for each of the slide's `blocks`. */
export type ReadSlide = { slide: Slide; tokens: Token[] };

/** The slides one after the other, for whoever needs more than their places. */
export function* readSlides(text: string): Generator<ReadSlide> {
  const work = new Work();
  for (const { from, end, notes: notesFrom, to } of piecesOf(text)) {
    const read = readBlocks(text.slice(from, end), work);
    const blocks = read.map(({ block }) => ({ ...block, from: from + block.from, to: from + block.to }));
    const notes = notesFrom < 0 ? "" : text.slice(notesFrom, to).trim();
    if (blocks.length === 0 && notes === "") continue;
    const heading = read.find(({ block }) => block.kind === "heading");
    const [left = 0, right = 0, ...more] = blocks.flatMap(({ kind, level }, index) => (kind === "heading" && level === 3 ? [index] : []));
    yield {
      slide: {
        from, end, to, blocks, notes,
        title: heading ? wordsOf(heading.token).replace(/\s+/g, " ").trim() : "",
        columns: right > 0 && more.length === 0 ? [blocks.slice(left, right), blocks.slice(right)] : null,
      },
      tokens: read.map(({ token }) => token),
    };
  }
}

/** The slides in order. What holds neither blocks nor notes is no slide. */
export const splitSlides = (text: string): Slide[] => Array.from(readSlides(text), ({ slide }) => slide);

function bulletsIn(token: Token): number {
  const inside: Token[] = token.type === "list" ? (token as Tokens.List).items : blockTypes.has(token.type) ? (token as Tokens.Generic).tokens ?? [] : [];
  return inside.reduce((sum, each) => sum + bulletsIn(each), token.type === "list" ? inside.length : 0);
}

const most = { bullets: 7, words: 70, rows: 8, lines: 5 };

/** One sentence for each thing of which a slide has too much, at most five. */
export function checkSlides(text: string): string[] {
  const lines: string[] = [];
  let number = 0;
  for (const { tokens } of readSlides(text)) {
    number++;
    const sum = (count: (token: Token) => number): number => tokens.reduce((all, token) => all + count(token), 0);
    const check = (count: number, limit: number, what: string): void => {
      if (count > limit) lines.push(`Slide ${number} has ${count} ${what}. Split it: more than ${limit} are hard to read.`);
    };
    check(sum(bulletsIn), most.bullets, "bullets");
    check(sum((token) => wordsOf(token).split(/\s+/).filter((word) => /[\p{L}\p{N}]/u.test(word)).length), most.words, "words");
    check(sum((token) => (token.type === "table" ? (token as Tokens.Table).rows.length : 0)), most.rows, "table rows");
    if (lines.length >= most.lines) return lines.slice(0, most.lines);
  }
  return lines;
}

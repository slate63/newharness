import type { WebPage } from "@newharness/protocol";
import { visible } from "../built-in/words.ts";
import { readable } from "../online/characters.ts";
import { sourceMarks } from "../online/compare-text.ts";
import { type Fact, fileLetters, markSingleSource, namesIn } from "./evidence.ts";

/**
 * Puts a report together. It is also exported, copied and shared, where nothing asks before a link is opened. So the only links in it are those made
 * here from the numbers of pages: what a model or a page wrote is taken apart, and every sign that could begin a link, a picture, HTML or a heading
 * is written so that each reader of Markdown shows it as a sign. Finding links serves only to leave their words behind in a readable way.
 */

/** Pages with `at`, the time they were read. `notFound`: the parts of the question without an answer. `notes`: sentences of the app about the work. `removed`: statements that were taken out. */
export type ReportInput = {
  title: string; summary: string; sections: { heading: string; text: string }[]; notFound: string[]; notes: string[];
  facts: Fact[]; pages: Pick<WebPage, "number" | "address" | "site" | "title" | "at">[]; model: string; date: string; removed: number;
};

/** While a text is worked on, a private character stands for each sign that is only a sign, and one for each piece that is finished. `readable` and `visible` leave none in a text from outside. */
const hold = (sign: string): string => String.fromCharCode(0xe000 + sign.charCodeAt(0));
const free = (text: string): string => text.replace(/[\ue000-\ue07f]/g, (held) => String.fromCharCode(held.charCodeAt(0) - 0xe000));
const firstFinished = 0xe100, mostFinished = 5000;
class Finished {
  readonly pieces: string[] = [];
  /** What stands for the piece, or nothing when there are too many. */
  add(piece: string): string | undefined { return this.pieces.length < mostFinished ? String.fromCharCode(firstFinished + this.pieces.push(piece) - 1) : undefined; }
}

/** As entities, because the app reads a backslash before a bracket as the beginning of a formula. */
const entities: Record<string, string> = { "[": "&#91;", "]": "&#93;", "`": "&#96;", "\\": "&#92;", "<": "&lt;", ">": "&gt;", "&": "&amp;" };
const signs = (text: string): string => text
  .replace(/[\ue000-\ue07f`[\]<~$_]|&(?=#?\w+;)|(?<=^|\s)#/g, (found) => { const sign = free(found); return entities[sign] ?? `\\${sign}`; });

/** White space, brackets, quotation marks and finished pieces end an address, held or not. */
const between = /([\s`|<>()[\]{}"“”„*\ue02a\ue03c\ue03e\ue05b\ue05d\ue060\ue07c\ue100-\uf8ff])/;
/** What some reader makes a link of without being asked to. */
const address = /:\/\/|www\.|mailto:|xmpp:|\S@[\p{L}\p{N}_-]|\.[a-z]{2,}\//iu;

/** The parts of a run of signs before, in and behind the address it holds. */
function partsOf(run: string): [string, string, string] {
  let start = 0, end = run.length;
  while (start < end && "_'‘’~".includes(free(run.charAt(start)))) start++;
  while (end > start && ".,;:!?_'’…~".includes(free(run.charAt(end - 1)))) end--;
  return address.test(free(run.slice(start, end))) ? [run.slice(0, start), run.slice(start, end), run.slice(end)] : ["", run, ""];
}

/** The text as it stands in the report: finished pieces in their places, addresses as code, and signs that are only signs. */
function written(text: string, finished: Finished): string {
  let last = "";
  const all: string[] = [];
  const add = (piece: string) => {
    if (!piece) return;
    // Two pieces of code would become one, and a letter of a file with what follows it a link.
    if ((last.endsWith("`") && piece.startsWith("`")) || (last.endsWith("]") && /^[([:]/.test(piece))) all.push(" ");
    // It would make a picture of a link.
    else if (last.endsWith("!") && piece.startsWith("[")) all.push(`${(all.pop() ?? "").slice(0, -1)}\\!`);
    all.push(piece);
    last = piece;
  };
  for (const run of text.split(between)) {
    const piece = finished.pieces[run.charCodeAt(0) - firstFinished];
    if (piece !== undefined) add(piece);
    else if (address.test(free(run))) {
      const [before, inside, behind] = partsOf(run);
      add(signs(before));
      add(`\`${free(inside)}\``);
      add(signs(behind));
    } else add(signs(run));
  }
  return all.join("");
}

/** Text that is no Markdown, on one line, so that it is shown as it is. */
export function escapeMarkdown(text: string): string {
  const line = visible(text).replace(/\s+/g, " ").trim().replace(/[\\`*_~$|[\]<>#]/g, hold);
  return written(line.replace(/^[-+=]/, hold).replace(/^(\d{1,9})([.)])(?=\s|$)/, (_whole, number: string, sign: string) => number + hold(sign)), new Finished());
}

/** Where each bracket is closed. */
function closedAt(text: string, opening: string, closing: string): Map<number, number> {
  const open: number[] = [], ends = new Map<number, number>();
  for (let at = 0; at < text.length; at++) {
    if (text[at] === opening) open.push(at);
    else if (text[at] === closing) { const start = open.pop(); if (start !== undefined) ends.set(start, at); }
  }
  return ends;
}

const longestTarget = 2500;
const target = /^(?:<[^<>]*>|[^\s<>]*)(?:\s+(?:"[^"]*"|'[^']*'|\([^()]*\)))?$/;
const named = (label: string): string => label.trim().toLowerCase();

/** A link becomes its words and a picture its description. `defined`: the names of addresses that the text gives elsewhere. */
function withoutLinks(line: string, defined: ReadonlySet<string>): string {
  const text = line.replace(/<((?:https?:\/\/|mailto:)[^\s<>]*)>/gi, "$1");
  if (!text.includes("[")) return text;
  const squares = closedAt(text, "[", "]"), rounds = closedAt(text, "(", ")"), gone = new Uint8Array(text.length);
  for (const [start, end] of [...squares].sort(([one], [other]) => one - other)) {
    if (gone[start]) continue;
    const round = rounds.get(end + 1), square = squares.get(end + 1);
    let until: number | undefined;
    if (round !== undefined && round - end < longestTarget && target.test(text.slice(end + 2, round).trim())) until = round;
    else if (square !== undefined && (square === end + 2 || (square - end < longestTarget && defined.has(named(text.slice(end + 2, square)))))) until = square;
    else if (end - start < longestTarget && defined.has(named(text.slice(start + 1, end)))) until = end;
    if (until === undefined) continue;
    gone[start] = 1;
    gone.fill(1, end, until + 1);
    if (text[start - 1] === "!") gone[start - 1] = 1;
  }
  let kept = "", from = 0;
  for (let at = 0; at < text.length; at++) if (gone[at]) { kept += text.slice(from, at); from = at + 1; }
  return kept + text.slice(from);
}

const definition = /^(?:[\s>]|[-*+]\s|\d{1,9}[.)]\s)*\[([^[\]]{1,999})\]:\s*<?([^\s<>]+)>?(?:\s+(?:"[^"]*"|'[^']*'|\([^()]*\)))?$/;
/** A line that begins or ends a block of code. */
const fence = /^(?:`{3,}|~{3,})[^`]*$/;
/** The line below the head of a table. */
const tableLine = /^\|?\s*:?-+:?\s*(?:\|\s*:?-+:?\s*)*\|?$/;
/** Emphasis is written with stars, because a reader may pair a line below with one inside the address of a link. */
const underlined = /(?<=^|[\s(*])(__?)(?=[^\s_])([^_]*)(?<=\S)\1(?=$|[\s).,;:!?*])/g;
const starred = (line: string): string => line.replace(underlined, (_whole, lines: string, inside: string) => { const stars = "*".repeat(lines.length); return stars + inside + stars; });
const marker = /^(?:[-*+]|\d{1,9}[.)])(?=\s|$)/;
/** Signs that would make a heading, a quote or one more list of what follows them. */
const beginnings = /^(?:(?:>|#{1,6}(?=\s|$)|[-*+](?=\s|$))\s*)+/;
/** Lines under a paragraph make a heading of it. */
const nothing = /^[-=*_\s]*$/;

/** What a line says without the signs at its beginning. A number there is one of a list only if `mayNumber`. `alone`: the line is all there is, so it stays when it looks like the beginning of a block of code. */
function wordsOf(line: string, mayNumber: boolean, alone: boolean): string {
  const words = line.replace(beginnings, "").replace(/[ \t]+/g, " ");
  if (nothing.test(words) || (!alone && fence.test(words))) return "";
  return mayNumber ? words : words.replace(/^(\d{1,9})([.)])(?=\s|$)/, (_whole, number: string, sign: string) => number + hold(sign));
}

/** Markdown of a model, line by line: lists, tables, emphasis and code in a line stay. `cite` gives what a number of a page or the letter of a file becomes. */
function fromModel(text: string, cite: (name: string) => string | undefined, alone = false): string {
  const finished = new Finished(), defined = new Set<string>();
  const lines = text.split("\n").map((line) => line.replace(/\\([!-/:-@[-`{-~])|(?<!`)(`+)([^`|]+)\2(?!`)|\\/g, (whole, sign: string | undefined, ticks: string | undefined, code: string | undefined) => {
    if (ticks) return code?.trim() ? (finished.add(`\`${code}\``) ?? whole) : "";
    return sign && !"\\`*_~$|[]<>#".includes(sign) ? sign : hold(sign ?? "\\");
  }).trimEnd()).map((line) => {
    const [, label, to = ""] = definition.exec(line) ?? [];
    if (label === undefined || !/[:/#]|\w\.\w/.test(free(to))) return line;
    defined.add(named(label));
    return "";
  });
  const shown: string[] = [];
  // Where the words of the list begin that a line may belong to.
  let inside = 0;
  for (const line of lines) {
    const cited = starred(line).replace(sourceMarks, (row) => namesIn(row).map((name) => { const made = cite(name); return (made && finished.add(made)) ?? `[${name}]`; }).join(""));
    const plain = withoutLinks(cited, defined), body = plain.trim().replace(/^(?:>\s*)+/, "");
    const indent = Math.min(inside, (/^\s*/.exec(plain)?.[0] ?? "").replaceAll("\t", "    ").length);
    if (body.includes("|") && tableLine.test(body)) { shown.push(" ".repeat(indent) + body); continue; }
    const mark = nothing.test(body) ? undefined : marker.exec(body)?.[0], words = wordsOf(body.slice(mark?.length ?? 0).trim(), !mark, alone);
    if (!words) { shown.push(""); continue; }
    inside = mark ? indent + mark.length + 1 : indent;
    const heading = !mark && body.startsWith("#") && beginnings.test(body);
    shown.push(...(heading ? [""] : []), " ".repeat(indent) + (mark ? `${mark} ` : "") + written(words, finished), ...(heading ? [""] : []));
  }
  return shown.join("\n").replace(/\n{3,}/g, "\n\n").replace(/^\n+/, "").trimEnd();
}

/** The same on one line that begins with no mark of a list. */
function lineFromModel(text: string): string {
  const line = fromModel(readable(text).split("\n").map((each) => each.trim()).filter((each) => !definition.test(each)).join(" ").replace(/\s+/g, " ").trim().replace(beginnings, ""), () => undefined, true);
  return line.replace(/^(\d{1,9})([.)])(?=\s|$)/, "$1\\$2");
}

/** Something to open, or nothing. Signs that Markdown reads inside an address are written in its own way. */
function linkTo(page: { address: string }): string | undefined {
  if (!URL.canParse(page.address)) return undefined;
  const url = new URL(page.address);
  if (!/^https?:$/.test(url.protocol) || url.username || url.password) return undefined;
  const encoded = (text: string, pattern: RegExp) => text.replace(pattern, (sign) => `%${sign.charCodeAt(0).toString(16).toUpperCase()}`);
  const href = encoded(url.href, /[\\`|*[\]<>"\s]/g).replace(/&(#?\w+);/g, "&$1%3B");
  return /^(?:[^()]|\([^()]*\))*$/.test(href) ? href : encoded(href, /[()]/g);
}

/** The finished report in Markdown. Its sources are the pages and files that its text names. */
export function writeReport(input: ReportInput): string {
  const links = new Map(input.pages.map((page) => [String(page.number), linkTo(page)])), files = new Map([...fileLetters(input.facts)].map(([file, letter]) => [letter, file]));
  const named = new Set<string>();
  const cite = (name: string): string | undefined => {
    if (!links.has(name) && !files.has(name)) return undefined;
    named.add(name);
    const link = links.get(name);
    return files.has(name) ? `[${name}]` : link && `[[${name}]](${link})`;
  };
  const text = (given: string) => fromModel(markSingleSource(readable(given), input.facts), cite);
  const list = (lines: string[]) => lines.map((line) => `- ${line}`).join("\n");
  const under = (heading: string, content: string) => (content ? [...(heading ? [`## ${heading}`] : []), content] : []);

  const title = lineFromModel(input.title), said = [text(input.summary), ...input.sections.flatMap(({ heading, text: given }) => under(lineFromModel(heading), text(given)))];
  const pages = input.pages.filter(({ number }) => named.has(String(number))).sort((one, other) => one.number - other.number).map((page) => {
    const mark = cite(String(page.number)) ?? escapeMarkdown(`[${page.number}]`), about = [page.site, page.title].map(escapeMarkdown).filter(Boolean).join(": ");
    return `${mark} ${about}, read on ${page.at.slice(0, 10)}`;
  });
  const sources = [...pages, ...[...files].filter(([letter]) => named.has(letter)).map(([letter, file]) => `[${letter}] ${escapeMarkdown(file)}`)];
  const count = input.pages.length, removed = input.removed;
  const taken = removed ? ` ${removed} ${removed === 1 ? "statement was" : "statements were"} taken out because no page supported ${removed === 1 ? "it" : "them"}.` : "";
  return `${[
    title && `# ${title}`, ...said, ...under("What could not be found", list(input.notFound.map(lineFromModel).filter(Boolean))), ...under("Sources", list(sources)),
    ...input.notes, `Written by ${escapeMarkdown(input.model)} on ${input.date} from ${count} ${count === 1 ? "page" : "pages"}.${taken}`,
  ].filter(Boolean).join("\n\n")}\n`;
}

import { Marked, type Token, type Tokens } from "marked";
import { strings } from "../strings.ts";
import { CarefulLexer, CarefulTokenizer, plainToken, type PlainToken } from "./careful-lexer.ts";

/** Turns Markdown into tokens and HTML text. No page is needed here; the result must still go through sanitize.ts. */

export const mathClass = "nh-math";
export const mathBlockClass = "nh-math-block";
/** Text that is shown as it was written, with its line ends. */
export const plainClass = "nh-plain";

const escapes: Record<string, string> = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" };
export const escapeHtml = (text: string): string => text.replace(/[&<>"']/g, (character) => escapes[character] ?? character);

/** Only addresses that open somewhere else. A relative link from a model would lead into this server. */
export function safeLink(address: string): string | null {
  if (!URL.canParse(address)) return null;
  const url = new URL(address);
  return ["http:", "https:", "mailto:"].includes(url.protocol) ? url.href : null;
}

/** What could be the path or the name of a file of the conversation. It never becomes an address. */
const namesFile = (href: string): boolean => href !== "" && !/^(#|\/\/)/.test(href) && !URL.canParse(href);

/** A remote picture is never loaded: that would tell its host who is reading. The link is shown in its place. */
export function imageAsLink(address: string, description: string): string {
  const link = safeLink(address);
  const label = escapeHtml(strings.markdown.image(description.trim() || link || strings.markdown.unnamedImage));
  return link ? `<a href="${escapeHtml(link)}">${label}</a>` : label;
}

type MathToken = Tokens.Generic & { tex: string; block: boolean };
const math = (tex: string, block: boolean): string =>
  block ? `<div class="${mathBlockClass}">${escapeHtml(tex)}</div>` : `<span class="${mathClass}">${escapeHtml(tex)}</span>`;

/** The token of a formula, or of its source when it is too long to be drawn. */
const formula = (lexer: CarefulLexer, token: MathToken): MathToken | PlainToken => (lexer.drawsFormula(token.tex.length) ? token : { ...plainToken(token.raw.trimEnd()), raw: token.raw });

const blockMathStart = /^ {0,3}(?:\$\$|\\\[)/;
const blockMathLine = /\n {0,3}(?:\$\$|\\\[)/g;
const blockMathEnds = { "$$": /\$\$[ \t]*(?:\n|$)/g, "\\[": /\\\][ \t]*(?:\n|$)/g };
/** Maths that begins the text, which ends at the first closing mark with nothing behind it in its line. */
function readBlockMath(lexer: CarefulLexer, source: string): MathToken | PlainToken | undefined {
  const opening = blockMathStart.exec(source)?.[0];
  if (opening === undefined) return undefined;
  const ends = blockMathEnds[opening.endsWith("$") ? "$$" : "\\["];
  const end = lexer.next(ends, source, opening.length + 1);
  const tex = source.slice(opening.length, Math.max(end, 0)).trim();
  if (!tex) return undefined;
  ends.lastIndex = end;
  return formula(lexer, { type: "blockMath", raw: source.slice(0, end) + (ends.exec(source)?.[0] ?? ""), tex, block: true });
}

const inlineMathStart = /\$|\\\(|\\\[/g;
const lineEnd = /[\n\r\u2028\u2029]/g;
const roundEnd = /\\\)/g, squareEnd = /\\\]/g;
// A dollar sign is usually money, so $...$ counts as maths only when it hugs its content and no digit follows.
const dollarMath = /^(?:\$\$([^$\n]+?)\$\$|\$(?![\s$])((?:\\.|[^$\\\n])*?(?:\\.|[^\s$\\]))\$(?![\d$]))/;
function readInlineMath(lexer: CarefulLexer, source: string): MathToken | PlainToken | undefined {
  if (source.startsWith("$")) {
    const match = dollarMath.exec(source), tex = (match?.[1] ?? match?.[2])?.trim();
    return match && tex ? formula(lexer, { type: "inlineMath", raw: match[0], tex, block: match[1] !== undefined }) : undefined;
  }
  const square = source.startsWith("\\[");
  if (!square && !source.startsWith("\\(")) return undefined;
  const end = lexer.next(square ? squareEnd : roundEnd, source, 3), line = lexer.next(lineEnd, source, 2);
  if (end < 0 || (line >= 0 && line < end)) return undefined;
  const tex = source.slice(2, end).trim();
  return tex ? formula(lexer, { type: "inlineMath", raw: source.slice(0, end + 2), tex, block: square }) : undefined;
}

const reader = (lexer: unknown): CarefulLexer => lexer as CarefulLexer;
const markdown = new Marked({ gfm: true, breaks: false, async: false }, {
  extensions: [
    {
      name: "blockMath", level: "block",
      start(source) {
        if (blockMathStart.test(source)) return 0;
        const at = reader(this.lexer).next(blockMathLine, source, 0);
        return at < 0 ? undefined : at;
      },
      tokenizer(source, tokens) {
        reader(this.lexer).atBlock(source, tokens.at(-1));
        return readBlockMath(reader(this.lexer), source);
      },
      renderer: (token) => math((token as MathToken).tex, true),
    },
    {
      name: "inlineMath", level: "inline",
      start(source) {
        const at = reader(this.lexer).next(inlineMathStart, source, 0);
        return at < 0 ? undefined : at;
      },
      tokenizer(source) { return readInlineMath(reader(this.lexer), source); },
      renderer: (token) => math((token as MathToken).tex, false),
    },
    { name: "plain", renderer: (token) => `<span class="${plainClass}">${escapeHtml((token as PlainToken).text)}</span>` },
  ],
  renderer: {
    link({ href, title, tokens }) {
      const text = this.parser.parseInline(tokens);
      const link = safeLink(href);
      if (link) return `<a href="${escapeHtml(link)}" title="${escapeHtml(title || link)}">${text}</a>`;
      return namesFile(href) ? `<a title="${escapeHtml(href)}">${text}</a>` : text;
    },
    image: ({ href, text }) => imageAsLink(href, text),
    checkbox: ({ checked }) => (checked ? "\u2611 " : "\u2610 "),
    // Wide tables scroll inside their own box instead of stretching the page.
    table(token) {
      const row = (cells: Tokens.TableCell[], tag: "th" | "td"): string =>
        `<tr>${cells.map((cell) => `<${tag}${cell.align ? ` align="${cell.align}"` : ""}>${this.parser.parseInline(cell.tokens)}</${tag}>`).join("")}</tr>`;
      return `<table><thead>${row(token.header, "th")}</thead><tbody>${token.rows.map((cells) => row(cells, "td")).join("")}</tbody></table>`;
    },
  },
});

export type Block = { key: string } & ({ type: "html"; html: string } | { type: "code"; text: string; language: string; complete: boolean });

/** Whether a fenced block has its closing fence; an unfinished one is still being written. */
export function fenceClosed(raw: string): boolean {
  const opening = /^ {0,3}(`{3,}|~{3,})/.exec(raw)?.[1];
  if (!opening) return true;
  const last = raw.trimEnd().split("\n").slice(1).at(-1)?.trim() ?? "";
  return last.length >= opening.length && last === opening.charAt(0).repeat(last.length);
}

/** The tokens of a text that are drawn, one for each block that `parseBlocks` gives. */
export const tokensOf = (text: string): Token[] => new CarefulLexer({ ...markdown.defaults, tokenizer: new CarefulTokenizer() }).read(text).filter(({ type }) => type !== "space" && type !== "def");

/**
 * Splits a reply into blocks that can be drawn on their own, so a streaming reply redraws only its last one.
 * `streaming` says that text may still be added at the end.
 */
export function parseBlocks(text: string, streaming: boolean): Block[] {
  const blocks: Block[] = [];
  for (const token of tokensOf(text)) {
    const key = String(blocks.length);
    if (isCode(token)) {
      const language = (token.lang ?? "").trim().split(/\s+/)[0]?.toLowerCase() ?? "";
      blocks.push({ key, type: "code", text: token.text, language, complete: !streaming || fenceClosed(token.raw) });
    } else blocks.push({ key, type: "html", html: String(markdown.parser([token])) });
  }
  return blocks;
}
const isCode = (token: Token): token is Tokens.Code => token.type === "code";

import { Marked, type Token, type Tokens } from "marked";
import { CarefulLexer, CarefulTokenizer, plainToken, type PlainToken, type Work } from "./careful-lexer.ts";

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

/** Raw HTML that stands where text was expected counts as text already. Without a sanitiser it must not. */
const escapeOnce = (text: string): string => text.replace(/&(?!(?:#\d{1,7}|#[xX][\da-fA-F]{1,6}|\w+);)|[<>"']/g, escapeHtml);

const simpleTag = /^\s*<\/?(?:br|b|strong|i|em|u|s|del|sub|sup|mark|kbd)\s*\/?>\s*$/i;
/** For `html` where no sanitiser follows. One tag that only changes how words look stays when it has no attributes; everything else is escaped, so it is read as text. */
export const simpleTagsOnly = (source: string): string => (simpleTag.test(source) ? source : escapeHtml(source));

/** `work` is shared by texts that are read one after the other and belong together. */
export type MarkdownReader = { lexer: (text: string, work?: Work) => Token[]; parser: (tokens: Token[]) => string };

/**
 * The one Markdown reader with this app's rules for formulas and links. `image` gives the HTML that stands in place of a picture.
 * `html` gets each piece of raw HTML and says what stands in its place. Without it raw HTML is passed on as it is, and the result
 * must go through the browser's sanitiser.
 */
export function markdownReader({ image, html }: { image: (address: string, description: string) => string; html?: (source: string) => string }): MarkdownReader {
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
      image: ({ href, text }) => image(href, text),
      checkbox: ({ checked }) => (checked ? "\u2611 " : "\u2610 "),
      // Wide tables scroll inside their own box instead of stretching the page.
      table(token) {
        const row = (cells: Tokens.TableCell[], tag: "th" | "td"): string =>
          `<tr>${cells.map((cell) => `<${tag}${cell.align ? ` align="${cell.align}"` : ""}>${this.parser.parseInline(cell.tokens)}</${tag}>`).join("")}</tr>`;
        return `<table><thead>${row(token.header, "th")}</thead><tbody>${token.rows.map((cells) => row(cells, "td")).join("")}</tbody></table>`;
      },
    },
  });
  if (html) {
    markdown.use({
      renderer: {
        html: ({ text }) => html(text),
        // Between tags such as <kbd> the library passes text on unchanged, also the beginning of a tag that is never closed.
        text: (token) => ("escaped" in token && token.escaped ? escapeOnce(token.text) : false),
      },
    });
  }
  return {
    lexer: (text, work) => new CarefulLexer({ ...markdown.defaults, tokenizer: new CarefulTokenizer() }, work).read(text),
    parser: (tokens) => String(markdown.parser(tokens)),
  };
}

/** A block of a document. `text.slice(from, to)` is its source. `text` is what it says without its marks for a heading, code and a formula, and the source for all others. */
export type Block = { kind: "heading" | "paragraph" | "list" | "table" | "quote" | "code" | "maths" | "html" | "rule"; from: number; to: number; text: string; level?: number; language?: string };

const kinds: Record<string, Block["kind"]> = { heading: "heading", list: "list", table: "table", blockquote: "quote", code: "code", blockMath: "maths", html: "html", hr: "rule" };
const plainReader = markdownReader({ image: () => "" });

const blank = /\s/;
/**
 * Where the source of a token stands in the text, at or after `at`. The library adds a line end where it joins two pieces of a
 * paragraph, and leaves some blanks out, so only the other characters are sure to be the same.
 */
function placeOf(raw: string, text: string, at: number): { from: number; end: number } {
  if (text.startsWith(raw, at)) return { from: at, end: at + raw.length };
  let from = -1, end = at;
  for (let index = 0; index < raw.length && end < text.length; ) {
    if (raw.charAt(index) === text.charAt(end)) {
      if (from < 0) from = end;
      index++;
      end++;
    } else if (raw.charAt(index) === "\n" || !blank.test(text.charAt(end))) index++;
    else end++;
  }
  return { from: from < 0 ? end : from, end };
}

/**
 * The top-level blocks in order, one for each that is drawn. Offsets are UTF-16 positions.
 * The empty lines after a block do not belong to it, and definitions of links lie between blocks.
 */
export const blocksOf = (markdown: string): Block[] => readBlocks(markdown).map(({ block }) => block);

/** The same, each with what the library read. */
export function readBlocks(markdown: string, work?: Work): { block: Block; token: Token }[] {
  const blocks: { block: Block; token: Token }[] = [];
  let at = 0;
  for (const token of plainReader.lexer(markdown, work)) {
    const { from, end } = placeOf(token.raw, markdown, at);
    at = end;
    if (!isDrawn(token)) continue;
    // Blanks behind the last word belong to its line.
    let to = from + markdown.slice(from, end).trimEnd().length;
    while (to < end && !"\r\n".includes(markdown.charAt(to))) to++;
    const block: Block = { kind: kinds[token.type] ?? "paragraph", from, to, text: markdown.slice(from, to) };
    if (token.type === "heading") Object.assign(block, { text: token.text, level: token.depth });
    else if (token.type === "code") Object.assign(block, { text: token.text, language: languageOf(token.lang) });
    else if (token.type === "blockMath") block.text = (token as MathToken).tex;
    blocks.push({ block, token });
  }
  return blocks;
}

/** Whether a token of a text is drawn. Empty lines and definitions of links are not. */
export const isDrawn = ({ type }: Token): boolean => type !== "space" && type !== "def";

/** The language that a fence names, in small letters, or "". */
export const languageOf = (named: string | undefined): string => (named ?? "").trim().split(/\s+/)[0]?.toLowerCase() ?? "";

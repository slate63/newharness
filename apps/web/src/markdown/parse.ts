import { Marked, type Token, type Tokens } from "marked";
import { strings } from "../strings.ts";

/** Turns Markdown into tokens and HTML text. No page is needed here; the result must still go through sanitize.ts. */

export const mathClass = "nh-math";
export const mathBlockClass = "nh-math-block";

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

const blockMath = /^ {0,3}(?:\$\$([\s\S]+?)\$\$|\\\[([\s\S]+?)\\\])[ \t]*(?:\n|$)/;
// A dollar sign is usually money, so $...$ counts as maths only when it hugs its content and no digit follows.
const inlineMath = /^(?:\$\$([^$\n]+?)\$\$|\\\((.+?)\\\)|\\\[(.+?)\\\]|\$(?![\s$])((?:\\.|[^$\\\n])*?(?:\\.|[^\s$\\]))\$(?![\d$]))/;

const markdown = new Marked({ gfm: true, breaks: false, async: false }, {
  extensions: [
    {
      name: "blockMath", level: "block",
      start: (source) => /(^|\n) {0,3}(\$\$|\\\[)/.exec(source)?.index,
      tokenizer(source) {
        const match = blockMath.exec(source);
        const tex = match?.[1] ?? match?.[2];
        return match && tex?.trim() ? { type: "blockMath", raw: match[0], tex: tex.trim(), block: true } : undefined;
      },
      renderer: (token) => math((token as MathToken).tex, true),
    },
    {
      name: "inlineMath", level: "inline",
      start: (source) => /\$|\\\(|\\\[/.exec(source)?.index,
      tokenizer(source) {
        const match = inlineMath.exec(source);
        const tex = match?.[1] ?? match?.[2] ?? match?.[3] ?? match?.[4];
        return match && tex?.trim() ? { type: "inlineMath", raw: match[0], tex: tex.trim(), block: match[1] !== undefined || match[3] !== undefined } : undefined;
      },
      renderer: (token) => math((token as MathToken).tex, false),
    },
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
export const tokensOf = (text: string): Token[] => markdown.lexer(text).filter(({ type }) => type !== "space" && type !== "def");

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

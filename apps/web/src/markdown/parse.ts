import { escapeHtml, isDrawn, languageOf, markdownReader, safeLink, type Token, type Tokens, type Work } from "@newharness/documents";
import { strings } from "../strings.ts";

export { escapeHtml, mathBlockClass, mathClass, plainClass, safeLink } from "@newharness/documents";

/** Turns Markdown into tokens and HTML text. No page is needed here; the result must still go through sanitize.ts. */

/** A remote picture is never loaded: that would tell its host who is reading. The link is shown in its place. */
export function imageAsLink(address: string, description: string): string {
  const link = safeLink(address);
  const label = escapeHtml(strings.markdown.image(description.trim() || link || strings.markdown.unnamedImage));
  return link ? `<a href="${escapeHtml(link)}">${label}</a>` : label;
}

const markdown = markdownReader({ image: imageAsLink });

export type Block = { key: string } & ({ type: "html"; html: string } | { type: "code"; text: string; language: string; complete: boolean });

/** Whether a fenced block has its closing fence; an unfinished one is still being written. */
export function fenceClosed(raw: string): boolean {
  const opening = /^ {0,3}(`{3,}|~{3,})/.exec(raw)?.[1];
  if (!opening) return true;
  const last = raw.trimEnd().split("\n").slice(1).at(-1)?.trim() ?? "";
  return last.length >= opening.length && last === opening.charAt(0).repeat(last.length);
}

/** The tokens of a text that are drawn, one for each block that `parseBlocks` gives. Texts that belong together share one `work`. */
export const tokensOf = (text: string, work?: Work): Token[] => markdown.lexer(text, work).filter(isDrawn);

/**
 * Splits a reply into blocks that can be drawn on their own, so a streaming reply redraws only its last one.
 * `streaming` says that text may still be added at the end.
 */
export function parseBlocks(text: string, streaming: boolean, work?: Work): Block[] {
  const blocks: Block[] = [];
  for (const token of tokensOf(text, work)) {
    const key = String(blocks.length);
    if (isCode(token)) {
      blocks.push({ key, type: "code", text: token.text, language: languageOf(token.lang), complete: !streaming || fenceClosed(token.raw) });
    } else blocks.push({ key, type: "html", html: markdown.parser([token]) });
  }
  return blocks;
}
const isCode = (token: Token): token is Tokens.Code => token.type === "code";

import { readable } from "../online/characters.ts";
import { sourceMarks } from "../online/compare-text.ts";
import { namesIn, namesOf, spansOf } from "./evidence.ts";

/** One sentence of a section, or one row of a table. `before`: the white space and the marks of lists and headings in front of it. `framing`: a heading, the head of a table, or the words that lead to a list, which state nothing. */
export type Statement = { before: string; text: string; names: string[]; row: boolean; framing: boolean };

const onlyMarks = /^[ \t>]*(?:(?:[-*+]|\d{1,3}[.)])[ \t]+)*(?:#{1,6}[ \t]+)?$/;
const tableLine = /^\|?[ \t]*:?-+:?[ \t]*(?:\|[ \t]*:?-+:?[ \t]*)*\|?$/;
const fence = /^[ \t>]*(?:`{3,}|~{3,}).*$/gm;
/** Signs that may follow the end of a sentence. */
const ended = /[.!?…。！？:|][*_"'”’»)\]]*$/;

/**
 * What a model wrote, statement by statement. Whatever is no statement, such as a block of code, is left out, so that nothing gets past the checks.
 * Marks of pages and files that are not `known` are taken away, because they would pass for a proof.
 */
export function statementsOf(given: string, known: ReadonlySet<string>): Statement[] {
  const text = readable(given).replace(fence, "").replace(sourceMarks, (row) => namesIn(row).filter((name) => known.has(name)).map((name) => `[${name}]`).join("") || "\0").replace(/ ?\0/g, "");
  const spans: { start: number; end: number; row: boolean }[] = [];
  for (const { start, end } of spansOf(text)) {
    if (start < (spans.at(-1)?.end ?? 0)) continue;
    const lineStart = text.lastIndexOf("\n", start - 1) + 1, row = /^[ \t>]*\|/.test(text.slice(lineStart, start + 1));
    // A row of a table is one statement, however many sentences stand in it.
    const lineEnd = text.indexOf("\n", start);
    spans.push({ start, end: row ? (lineEnd < 0 ? text.length : lineEnd) : end, row });
  }
  let from = 0;
  const statements = spans.map(({ start, end, row }): Statement => {
    const before = text.slice(from, start).split("\n").map((line) => (onlyMarks.test(line) ? line : "")).join("\n"), said = text.slice(start, end).trimEnd(), names = namesOf(said);
    from = end;
    return { before, text: said, names, row, framing: /#[ \t]*$/.test(before) || (!names.length && said.endsWith(":")) || !/[\p{L}\p{N}]/u.test(said.replace(sourceMarks, "")) };
  });
  return statements.map((statement, index) => (statement.row && tableLine.test(statements[index + 1]?.text ?? "") ? { ...statement, framing: true } : statement));
}

/** Without a last sentence that was cut off, which can be so where an answer is about as long as it may be. */
export function withoutCutEnd(statements: Statement[], maxTokens: number): Statement[] {
  const last = statements.at(-1), length = statements.reduce((sum, { text }) => sum + text.length, 0);
  return last && statements.length > 1 && length > maxTokens * 2 && !last.names.length && !ended.test(last.text) ? statements.slice(0, -1) : statements;
}

const blankLine = /\n[ \t>]*\n/;
/** The statements as a text again. Those that are empty now leave no hole: the next one in the same line gets the marks before them. */
export function joined(statements: readonly Pick<Statement, "before" | "text">[]): string {
  let text = "", left = "";
  for (const { before, text: said } of statements) {
    const begins = before.includes("\n") || !text;
    if (!said) { if (before.includes("\n") || !(text || left)) left = blankLine.test(left) && !blankLine.test(before) ? `\n${before}` : before; continue; }
    text += (!left || (begins && before.includes("\n")) ? (blankLine.test(left) && !blankLine.test(before) ? `\n${before}` : before) : left) + said;
    left = "";
  }
  return text.trim();
}

/** A sentence that a model wrote anew, in the place of another: on one line, with none but the marks of that one. */
export function inPlaceOf({ text: old, names, row }: Statement, written: string): Statement | undefined {
  const [first, ...more] = statementsOf(written.replace(/\s+/g, " ").trim(), new Set(names));
  if (!first || first.framing || (row && !first.row)) return undefined;
  const plain = joined([{ ...first, before: "" }, ...more]), end = /[.!?…。！？]$/.exec(old)?.[0];
  const marked = namesOf(plain).length || !names.length ? plain : `${plain.replace(/[.!?…。！？]$/, "")} ${names.map((name) => `[${name}]`).join("")}${/[.!?…。！？]$/.exec(plain)?.[0] ?? ""}`;
  const text = !row && end && !ended.test(marked.replace(/(?:\[[^[\]]*\])+$/, "")) ? marked + end : marked;
  return { before: "", text, names: namesOf(text), row, framing: false };
}

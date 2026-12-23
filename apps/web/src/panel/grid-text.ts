import { applyChanges, changeCell, type Column, parseSheet, type TextChange, type Value, valueText } from "@newharness/documents";
import { moved } from "../editor/rebase.ts";

/** A cell of a text with sheets. Rows count from 0 at the first line of data, and row -1 holds the names of the columns. */
export type CellPlace = { sheet: number; row: number; column: number };

/** The last row that begins at or before the end of this line, which is counted from 1. */
export function rowOfLine(text: string, line: number): { sheet: number; row: number } {
  const { sheets } = parseSheet(text.split("\n").slice(0, line).join("\n"));
  return { sheet: Math.max(0, sheets.length - 1), row: (sheets.at(-1)?.rows.length ?? 0) - 1 };
}

/** Where a cell is after changes from elsewhere: it goes with its row and with the name of its column. Null when its row is gone. */
export function placeAfter(text: string, changes: TextChange[], place: CellPlace): CellPlace | null {
  const before = parseSheet(text).sheets[place.sheet];
  if (!before || place.row >= before.rows.length) return null;
  const [start, end] = place.row < 0 ? [before.from, before.from]
    : [changeCell(text, { ...place, column: 0 }, "")[0], changeCell(text, { ...place, column: before.columns.length - 1 }, "")[1]];
  if (changes.some(([from, to]) => from <= start && to >= end && to - from > end - start)) return null;
  const after = applyChanges(text, changes);
  const from = moved(start, changes);
  const { sheets } = parseSheet(after);
  const at = rowOfLine(after, after.slice(0, from).split("\n").length);
  const found = sheets[at.sheet];
  if (!found) return null;
  const name = before.columns[place.column]?.name;
  const same = found.columns[place.column]?.name === name ? place.column : found.columns.findIndex((column) => column.name === name);
  return { sheet: at.sheet, row: Math.min(place.row < 0 ? -1 : at.row, found.rows.length - 1), column: Math.max(0, same < 0 ? Math.min(place.column, found.columns.length - 1) : same) };
}

/** The changes that lead back. They fit the text as it is after `changes`. */
export function undoing(text: string, changes: TextChange[]): TextChange[] {
  let ahead = 0;
  return changes.map(([from, to, insert]): TextChange => {
    const start = from + ahead;
    ahead += insert.length - (to - from);
    return [start, start + insert.length, text.slice(from, to)];
  });
}

export type Sorting = { column: number; down: boolean };
const words = new Intl.Collator(undefined, { numeric: true });
const ranks: Record<Value["kind"], number> = { number: 0, date: 1, "yes-no": 2, text: 3, error: 4, empty: 5 };
function compare(a: Value, b: Value): number {
  if (a.kind === "number" && b.kind === "number") return a.number - b.number;
  return ranks[a.kind] - ranks[b.kind] || words.compare(valueText(a), valueText(b));
}
/** The rows in the order in which they are shown. What is empty comes last either way. */
export function inOrder(values: Value[][], sorting: Sorting | null): number[] {
  const rows = values.map((_, row) => row);
  if (!sorting) return rows;
  const valueOf = (row: number): Value => values[row]?.[sorting.column] ?? { kind: "empty" };
  return rows.sort((one, other) => {
    const [a, b] = [valueOf(one), valueOf(other)];
    return a.kind === "empty" || b.kind === "empty" || !sorting.down ? compare(a, b) : compare(b, a);
  });
}

export type FieldKind = "text" | "number" | "date" | "choice";
/** What a cell is written in. A formula, and what does not fit its column, can only be seen and corrected as text. */
export function fieldFor({ kind, choices }: Column, cell: string, value: Value): FieldKind {
  if (cell.startsWith("=")) return "text";
  if (kind === "choice" && choices.length) return "choice";
  if (kind === "date") return value.kind === "date" || value.kind === "empty" ? "date" : "text";
  return kind === "number" ? "number" : "text";
}

/** What stands between a whole number and its fraction where this person lives. */
export const decimalSign = (): string => new Intl.NumberFormat().formatToParts(1.5).find(({ type }) => type === "decimal")?.value ?? ".";
/** Sheets write numbers with a point. Some keyboards of phones only have a comma for it. */
export function numberTyped(typed: string, sign: string): string {
  const number = typed.trim();
  return sign === "," && /^[+-]?\d*,\d+$/.test(number) ? number.replace(",", ".") : number;
}

/** How a column is written into the first line. `choices` are separated by commas. */
export function headingOf(name: string, kind: Column["kind"], choices: string): string {
  const trimmed = name.trim();
  if (kind === "text") return trimmed.endsWith("]") ? `${trimmed} [text]` : trimmed;
  if (kind !== "choice") return `${trimmed} [${kind}]`;
  const each = choices.split(",").map((choice) => choice.replaceAll(/[[\]|]/g, " ").trim()).filter(Boolean);
  return `${trimmed} [${each.join("|")}${each.length < 2 ? "|" : ""}]`;
}

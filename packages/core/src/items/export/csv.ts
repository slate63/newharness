import { readFormula, type Value, valueText } from "@newharness/documents";
import { packContainer } from "./container.ts";
import { fileName } from "./file-name.ts";
import { counted, distinct, isFormula, type ReadSheet, readSheets } from "./read-sheets.ts";
import type { Writer } from "./run-export.ts";

/**
 * Where a program may begin to read a formula: at the start, and behind what some take for the end of a cell. Where a comma stands in numbers,
 * Excel parts cells at semicolons and does not see that the text is in quotes.
 */
const beginnings = /(^|[;\t\r\n])(?=(?:(?![;\t\r\n])[\s\p{Cc}\p{Cf}])*[=+\-@＝＋－＠])/gu;
const plainNumber = /^[+-]?[\d.]+(?:e[+-]?\d+)?$/i;

/** A text that no program takes for a formula. A sheet may hold text of strangers, and a formula can start a program. */
function harmless(text: string): string {
  if (plainNumber.test(text)) return text;
  const guarded = text.replace(beginnings, "$1'");
  return /^[\t\r]/.test(guarded) ? `'${guarded}` : guarded;
}
const quoted = (text: string): string => (/[",\r\n]/.test(text) ? `"${text.replaceAll('"', '""')}"` : text);

export const csv: Writer = async (input) => {
  const { names, sheets, lost } = readSheets(input);
  let guarded = 0, formulas = false;
  const written = (value: Value): string => {
    const text = valueText(value), safe = value.kind === "text" ? harmless(text) : text;
    if (safe !== text) guarded++;
    return quoted(safe);
  };
  const fileOf = ({ columns, rows, values }: ReadSheet): Uint8Array => {
    // What only looks like a formula has no result, so its text is what there is to keep.
    const results = values.map((line, row) => line.map((value, column): Value => {
      const source = rows[row]?.[column] ?? "";
      if (!isFormula(source)) return value;
      if (!readFormula(source)) return { kind: "text", text: source };
      formulas = true;
      return value;
    }));
    const lines = columns.length > 0 ? [columns.map(({ name }): Value => ({ kind: "text", text: name })), ...results] : [];
    // With the mark at its beginning Excel reads the letters of every language.
    return Buffer.from(`\uFEFF${lines.map((line) => `${line.map(written).join(",")}\r\n`).join("")}`);
  };
  const files = Array.from(sheets, fileOf);
  if (formulas) lost.push("The file holds the results of the formulas, not the formulas.");
  lost.push(...counted(guarded, "text got an apostrophe, because a program could take it for a formula.", "texts got an apostrophe, because a program could take them for formulas."));
  if (files.length < 2) return { name: fileName(input.title, "csv"), mediaType: "text/csv; charset=utf-8", bytes: files[0] ?? Buffer.from("\uFEFF"), lost };
  const paths = distinct(names, (name, addition) => fileName(name, "csv").replace(/\.csv$/i, `${addition}.csv`));
  return { name: fileName(input.title, "zip"), mediaType: "application/zip", bytes: await packContainer(files.map((bytes, index) => ({ name: paths[index] ?? "", bytes }))), lost };
};

import { type Column, evaluate, parseSheet, type Sheet, type Value, valueText } from "@newharness/documents";
import { strings } from "../strings.ts";
import { make } from "./draw.ts";

const words = strings.items.sheet;
/** A short text can hold very many cells, and each one is an element of the page. */
const mostCells = 100_000;
const mostProblems = 3;

/** The day where the reader is, as formulas read it. */
function today(): string {
  const now = new Date();
  return [now.getFullYear(), now.getMonth() + 1, now.getDate()].map((part) => String(part).padStart(2, "0")).join("-");
}

const cellClass = (value: Value, { kind }: Column): string => (value.kind === "error" ? "sheet-error" : value.kind === "number" || kind === "number" ? "number" : "");

function table(sheet: Sheet, rows: number): HTMLElement {
  const { columns, name } = sheet;
  const headings = columns.map((column) => {
    const cell = make("th", column.kind === "number" ? "number" : "", column.name);
    cell.scope = "col";
    return cell;
  });
  const body = evaluate(sheet, { today: today() }).slice(0, rows).map((values) => make("tr", "", ...columns.map((column, index) => {
    const value = values[index] ?? { kind: "empty" };
    return make("td", cellClass(value, column), valueText(value));
  })));
  const drawn = make("table", "sheet-table", make("thead", "", make("tr", "", ...headings)), make("tbody", "", ...body));
  drawn.setAttribute("aria-label", name);
  return drawn;
}

/** Tables with the results of their formulas. Cells are only ever text. */
export function sheets(content: string): HTMLElement {
  const { sheets: all, problems } = parseSheet(content);
  const page = make("div", "sheets");
  if (problems.length > 0) page.append(make("ul", "sheet-problems", ...problems.slice(0, mostProblems).map((problem) => make("li", "", problem))));
  let room = mostCells;
  for (const sheet of all) {
    if (all.length > 1) page.append(make("h2", "", sheet.name));
    if (sheet.columns.length === 0) continue;
    const rows = Math.min(sheet.rows.length, Math.floor(room / sheet.columns.length));
    room -= rows * sheet.columns.length;
    page.append(table(sheet, rows));
    if (rows < sheet.rows.length) page.append(make("p", "sheet-more", words.more(rows, sheet.rows.length)));
  }
  return page;
}

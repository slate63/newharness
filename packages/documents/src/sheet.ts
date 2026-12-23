import type { TextChange } from "./changes.ts";
import { type Area, Calculator, dateOf, dayOf, errorValue, type Formula, formulaLimits, type Move, moveReferences, readFormula, readNumber, rounded, tooManyBrackets, type Value } from "./formula.ts";

export { type Value, valueText } from "./formula.ts";

/**
 * A sheet is CSV text with a few additions: `# Name` begins a sheet, a kind may follow a column's name, and a cell that begins
 * with `=` is a formula. Lines of data count from 0 here; for a person, and in formulas, the header is row 1.
 */

export type Column = { name: string; kind: "text" | "number" | "date" | "yes/no" | "choice"; choices: string[] };
/** `rows` holds what is written in the cells, as many in each row as there are columns. `from` and `to` are its place in the text. */
export type Sheet = { name: string; columns: Column[]; rows: string[][]; from: number; to: number };

const limits = { sheets: 20, rows: 5_000, columns: 60, visits: 200_000 };
/** Rows with a wrong number of cells that are named one by one. */
const namedRows = 3;

/** `row` is -1 for the header. `starts` are the places where its cells begin. `open` when a double quote at its end is not closed. */
type Row = { sheet: number; name: null; row: number; from: number; to: number; starts: number[]; open: boolean };
type Line = Row | { sheet: number; name: string; from: number; to: number };

/** Behind the double quote that closes the cell which begins with one at `from`, or -1. */
function closing(text: string, from: number): number {
  let end = text.indexOf('"', from + 1);
  while (end >= 0 && text.charAt(end + 1) === '"') end = text.indexOf('"', end + 2);
  return end < 0 ? -1 : end + 1;
}

/** One by one, so that a long text needs little memory. */
function* linesOf(text: string): Generator<Line> {
  let sheet = -1, row = -1, at = text.startsWith("\uFEFF") ? 1 : 0;
  while (at < text.length) {
    const newline = text.indexOf("\n", at), end = newline < 0 ? text.length : newline, line = text.slice(at, end);
    if (line.trim() === "") {
      at = end + 1;
      continue;
    }
    if (line.startsWith("# ") && !line.includes(",")) {
      row = -1;
      yield { sheet: ++sheet, name: line.slice(2).trim(), from: at, to: at + line.trimEnd().length };
      at = end + 1;
      continue;
    }
    if (sheet < 0) sheet = 0;
    const starts = [at];
    let open = false, place = at;
    for (;;) {
      if (text.charAt(place) === '"') {
        place = closing(text, place);
        if (place < 0) [open, place] = [true, text.length];
      }
      while (place < text.length && text.charAt(place) !== "," && text.charAt(place) !== "\n") place++;
      if (text.charAt(place) !== ",") break;
      starts.push(++place);
    }
    const to = !open && place > (starts.at(-1) ?? 0) && text.charAt(place - 1) === "\r" ? place - 1 : place;
    yield { sheet, name: null, row: row++, from: at, to, starts, open };
    at = place + 1;
  }
}

/** Where a cell of a row begins and ends. */
const placeOf = ({ starts, to }: Row, column: number): [from: number, to: number] => [starts[column] ?? to, column + 1 < starts.length ? (starts[column + 1] ?? to) - 1 : to];

function cellOf(text: string, row: Row, column: number): string {
  const [from, to] = placeOf(row, column);
  if (text.charAt(from) !== '"' || from === to) return text.slice(from, to);
  const end = closing(text, from);
  return end < 0 ? text.slice(from + 1, to).replaceAll('""', '"') : text.slice(from + 1, end - 1).replaceAll('""', '"') + text.slice(end, to);
}

const kinds = new Map<string, Column["kind"]>([["text", "text"], ["number", "number"], ["date", "date"], ["yes/no", "yes/no"]]);

function columnOf(heading: string): Column {
  const whole = heading.trim(), open = whole.endsWith("]") ? whole.lastIndexOf("[") : -1;
  if (open < 0) return { name: whole, kind: "text", choices: [] };
  const name = whole.slice(0, open).trimEnd(), inside = whole.slice(open + 1, -1), kind = kinds.get(inside.trim().toLowerCase());
  if (kind) return { name, kind, choices: [] };
  if (inside.includes("|")) return { name, kind: "choice", choices: [...new Set(inside.split("|").map((choice) => choice.trim()).filter(Boolean))] };
  return { name: whole, kind: "text", choices: [] };
}

const isFormula = (cell: string): boolean => cell.startsWith("=");

/** What a cell without a formula holds. What does not fit the kind of its column stays as text. */
function valueOf(cell: string, kind: Column["kind"]): Value {
  if (kind === "text") return cell === "" ? { kind: "empty" } : { kind: "text", text: cell };
  const trimmed = cell.trim(), text: Value = { kind: "text", text: kind === "choice" ? trimmed : cell };
  if (kind === "yes/no") return trimmed === "" || trimmed === "yes" || trimmed === "no" ? { kind: "yes-no", yes: trimmed === "yes" } : text;
  if (trimmed === "") return { kind: "empty" };
  if (kind === "date") return dayOf(trimmed) === null ? text : { kind: "date", date: trimmed };
  const number = kind === "number" ? readNumber(trimmed) : null;
  return number === null ? text : { kind: "number", number };
}

const misfits: Record<Exclude<Column["kind"], "text">, [one: string, several: string]> = {
  number: ["is not a number such as 1234.5", "are not numbers such as 1234.5"],
  date: ["is not a date such as 2026-12-22", "are not dates such as 2026-12-22"],
  "yes/no": ["is not yes or no", "are not yes or no"],
  choice: ["is not one of the choices", "are not among the choices"],
};
const counted = (count: number, one: string): string => `${count.toLocaleString("en-US")} ${one}${count === 1 ? "" : "s"}`;
const short = (name: string): string => (name.length > 60 ? `${name.slice(0, 59)}…` : name);

/** Reads one sheet, row by row, and gathers what is wrong with it. */
class SheetReader {
  readonly sheet: Sheet;
  readonly #text: string;
  readonly #choices: Set<string>[] = [];
  readonly #misfits: { count: number; first: number }[] = [];
  /** Cells of the header, also those past the limit. */
  #width = 0;
  #rows = 0;
  #wrongRows = 0;
  #tooDeep = 0;
  #tooLong = 0;
  readonly #problems: string[] = [];

  constructor(text: string, name: string, from: number, to: number) {
    this.#text = text;
    this.sheet = { name, columns: [], rows: [], from, to };
  }

  add(row: Row): void {
    const { columns, rows } = this.sheet;
    this.sheet.to = row.to;
    if (row.row < 0) {
      this.#width = row.starts.length;
      for (let column = 0; column < Math.min(this.#width, limits.columns); column++) {
        const read = columnOf(cellOf(this.#text, row, column));
        columns.push(read);
        this.#choices.push(new Set(read.choices));
        this.#misfits.push({ count: 0, first: 0 });
      }
    } else if (++this.#rows > limits.rows) return;
    const number = row.row + 2;
    if (row.open) this.#problems.push(`Row ${number} has a double quote that is not closed.`);
    else if (row.starts.length !== this.#width && ++this.#wrongRows <= namedRows) this.#problems.push(`Row ${number} has ${counted(row.starts.length, "cell")}, the header has ${this.#width.toLocaleString("en-US")}.${row.starts.length > this.#width ? " Put text with a comma in double quotes." : ""}`);
    if (row.row < 0) return;
    rows.push(columns.map((_, column) => {
      const cell = cellOf(this.#text, row, column);
      this.#check(cell, column, number);
      return cell;
    }));
  }

  #check(cell: string, column: number, row: number): void {
    const kind = this.sheet.columns[column]?.kind ?? "text", misfit = this.#misfits[column];
    if (isFormula(cell)) {
      if (cell.length > formulaLimits.length) this.#tooLong ||= row;
      else if (tooManyBrackets(cell)) this.#tooDeep ||= row;
      return;
    }
    if (kind === "text" || !misfit) return;
    const value = valueOf(cell, kind);
    if (value.kind !== "text" || (kind === "choice" && this.#choices[column]?.has(value.text))) return;
    if (misfit.count++ === 0) misfit.first = row;
  }

  problems(): string[] {
    if (this.#width === 0) return ["There is no header."];
    const problems: string[] = [];
    if (this.#width > limits.columns) problems.push(`Only the first ${limits.columns} columns are read.`);
    if (this.#rows > limits.rows) problems.push(`Only the first ${limits.rows.toLocaleString("en-US")} rows are read.`);
    problems.push(...this.#problems);
    const more = this.#wrongRows - namedRows;
    if (more > 0) problems.push(more === 1 ? "1 more row does not have as many cells as the header." : `${counted(more, "more row")} do not have as many cells as the header.`);
    for (const [index, { name, kind }] of this.sheet.columns.entries()) {
      const { count, first } = this.#misfits[index] ?? { count: 0, first: 0 };
      if (count === 0 || kind === "text") continue;
      const [one, several] = misfits[kind];
      problems.push(`${counted(count, "value")} in "${short(name)}" ${count === 1 ? `${one}. It is` : `${several}. The first is`} in row ${first}.`);
    }
    if (this.#tooDeep) problems.push(`Only formulas with up to ${formulaLimits.brackets} brackets inside each other are read. Row ${this.#tooDeep} has one with more.`);
    if (this.#tooLong) problems.push(`Only formulas of up to ${formulaLimits.length.toLocaleString("en-US")} characters are read. Row ${this.#tooLong} has a longer one.`);
    return problems;
  }
}

/** Reads all sheets of a text. `problems` are sentences for a person or a model that can correct the text. */
export function parseSheet(text: string): { sheets: Sheet[]; problems: string[] } {
  const readers: SheetReader[] = [], problems: string[] = [];
  for (const line of linesOf(text)) {
    if (line.sheet >= limits.sheets) {
      problems.push(`Only the first ${limits.sheets} sheets are read.`);
      break;
    }
    const reader = (readers[line.sheet] ??= new SheetReader(text, line.name || `Sheet ${line.sheet + 1}`, line.from, line.to));
    if (line.name === null) reader.add(line);
  }
  if (readers.length === 0) return { sheets: [], problems: ["The sheet is empty."] };
  for (const reader of readers) problems.push(...reader.problems().map((problem) => (readers.length > 1 ? `Sheet "${short(reader.sheet.name)}": ${problem}` : problem)));
  return { sheets: readers.map(({ sheet }) => sheet), problems };
}

/** A cell with a formula while it waits for the cells it needs. `order` and `low` find circles, after Tarjan. */
type Waiting = { index: number; formula: Formula | null; needs: number[]; next: number; order: number; low: number };

/** The values of all cells. `today` is a date such as 2026-12-22. */
export function evaluate(sheet: Sheet, { today }: { today: string }): Value[][] {
  const { columns, rows } = sheet, width = columns.length, height = rows.length;
  const headings = columns.map(({ name }): Value => valueOf(name, "text"));
  const cellAt = (index: number): string => rows[Math.floor(index / width)]?.[index % width] ?? "";
  // A cell without a value has a formula that is not calculated yet.
  const values: (Value | undefined)[] = rows.flatMap((row) => columns.map(({ kind }, column) => (isFormula(row[column] ?? "") ? undefined : valueOf(row[column] ?? "", kind))));
  const inside = ({ top, bottom, left, right }: Area): boolean => top >= 0 && left >= 0 && bottom <= height && right < width;
  const indexOf = (line: number, column: number): number => (line - 1) * width + column;
  const calculator = new Calculator({ inside, cell: (line, column) => (line === 0 ? headings[column] : values[indexOf(line, column)]) ?? { kind: "empty" } }, today);

  const orders = new Map<number, number>();
  let visits = 0;
  const enter = (index: number): Waiting => {
    const order = orders.size;
    orders.set(index, order);
    const formula = readFormula(cellAt(index)), areas = formula?.areas.filter(inside) ?? [];
    const cost = areas.reduce((total, { top, bottom, left, right }) => total + (bottom - top + 1) * (right - left + 1), 0);
    if (!formula || visits + cost > limits.visits) return { index, formula: null, needs: [], next: 0, order, low: order };
    visits += cost;
    const needs: number[] = [];
    for (const { top, bottom, left, right } of areas) {
      for (let line = Math.max(top, 1); line <= bottom; line++) for (let column = left; column <= right; column++) if (!values[indexOf(line, column)]) needs.push(indexOf(line, column));
    }
    return { index, formula, needs, next: 0, order, low: order };
  };
  /** A date in a column of numbers is shown as a number, and the other way round. */
  const fitted = (value: Value, index: number): Value => {
    const kind = columns[index % width]?.kind;
    if (kind === "number" && value.kind === "date") return { kind: "number", number: calculator.number(value) };
    if (kind !== "date" || value.kind !== "number") return value;
    const date = dateOf(value.number);
    return date === null ? errorValue("#VALUE!") : { kind: "date", date };
  };

  for (let start = 0; start < values.length; start++) {
    if (values[start]) continue;
    // Lists instead of calls inside each other, because a chain of formulas may be as long as the sheet.
    const first = enter(start), path = [first], waiting = [first];
    for (let cell = path.at(-1); cell; cell = path.at(-1)) {
      const need = cell.needs[cell.next++];
      if (need !== undefined) {
        const order = orders.get(need);
        if (values[need]) continue;
        if (order !== undefined) cell.low = Math.min(cell.low, order);
        else {
          const next = enter(need);
          path.push(next);
          waiting.push(next);
        }
        continue;
      }
      path.pop();
      const before = path.at(-1);
      if (before) before.low = Math.min(before.low, cell.low);
      if (cell.low < cell.order) continue;
      const group = waiting.splice(waiting.lastIndexOf(cell)), circle = group.length > 1 || cell.needs.includes(cell.index);
      for (const { index, formula } of group) values[index] = circle ? errorValue("#CYCLE!") : formula ? fitted(calculator.result(formula.root), index) : errorValue("#VALUE!");
    }
  }
  return rows.map((row, line) => columns.map((_, column) => {
    const value = values[line * width + column] ?? { kind: "empty" };
    return isFormula(row[column] ?? "") ? rounded(value) : value;
  }));
}

/** Whether a line that begins with this cell would begin a sheet or be passed over, unless the cell stands in quotes. `alone` when it is the only one of its row. */
const misread = (value: string, column: number, alone: boolean): boolean => (column === 0 && value.startsWith("# ")) || (alone && value.trim() === "");

/** A cell as it is written into the text. */
function written(value: string, column: number, alone: boolean): string {
  return misread(value, column, alone) || /[",\r\n]/.test(value) ? `"${value.replaceAll('"', '""')}"` : value;
}

/** The rows of one sheet, the header first. */
function rowsIn(text: string, sheet: number): Row[] {
  const rows: Row[] = [];
  for (const line of linesOf(text)) {
    if (line.sheet > sheet) break;
    if (line.sheet === sheet && line.name === null) rows.push(line);
  }
  return rows;
}
const nowhere = (what: string): never => { throw new RangeError(`There is no such ${what}.`); };
/** What closes the last cell of a row before something is written behind it. */
const closed = ({ open }: Row): string => (open ? '"' : "");
const inOrder = (changes: TextChange[]): TextChange[] => changes.sort((a, b) => a[0] - b[0] || a[1] - b[1]);

/** The changes that let the formulas of these rows follow a move. */
function movedFormulas(text: string, rows: Row[], move: Move, but?: { column: number }): TextChange[] {
  return rows.filter(({ row }) => row >= 0).flatMap((row) => row.starts.flatMap((_, column): TextChange[] => {
    if (column === but?.column) return [];
    const [from, to] = placeOf(row, column), cell = "=\"".includes(text.charAt(from)) ? cellOf(text, row, column) : "";
    const moved = isFormula(cell) ? moveReferences(cell, move) : cell;
    if (moved === cell) return [];
    // A quote that is not closed stays so: `closed` counts on it.
    return [[from, to, row.open && column === row.starts.length - 1 ? `"${moved.replaceAll('"', '""')}` : written(moved, column, false)]];
  }));
}

/** Writes a value into a cell. */
export function changeCell(text: string, { sheet, row, column }: { sheet: number; row: number; column: number }, value: string): TextChange {
  const rows = rowsIn(text, sheet), found = row >= 0 ? rows[row + 1] : undefined, width = rows[0]?.starts.length ?? 0;
  if (!found || !Number.isInteger(column) || column < 0 || column >= width) return nowhere("cell");
  const missing = column - found.starts.length + 1;
  if (missing > 0) return [found.to, found.to, closed(found) + ",".repeat(missing) + written(value, column, false)];
  return [...placeOf(found, column), written(value, column, found.starts.length === 1)];
}

/** Adds an empty row before the one that is there now, or after the last. */
export function insertRow(text: string, { sheet, row }: { sheet: number; row: number }): TextChange[] {
  const rows = rowsIn(text, sheet), width = rows[0]?.starts.length ?? 0, last = rows.at(-1);
  if (!last || !Number.isInteger(row) || row < 0 || row > rows.length - 1) return nowhere("row");
  const cells = width === 1 ? '""' : ",".repeat(width - 1), next = rows[row + 1];
  const added: TextChange = next ? [next.from, next.from, `${cells}\n`] : [last.to, last.to, `${closed(last)}\n${cells}`];
  return inOrder([...movedFormulas(text, rows, { axis: "row", at: row + 1, by: 1 }), added]);
}

export function removeRow(text: string, { sheet, row }: { sheet: number; row: number }): TextChange[] {
  const rows = rowsIn(text, sheet), found = row >= 0 ? rows[row + 1] : undefined;
  if (!found) return nowhere("row");
  const newline = text.indexOf("\n", found.to);
  const removed: TextChange = newline < 0 ? [found.from - 1, text.length, ""] : [found.from, newline + 1, ""];
  return inOrder([...movedFormulas(text, rows.filter((other) => other !== found), { axis: "row", at: row + 1, by: -1 }), removed]);
}

/** Adds an empty column before the one that is there now, or after the last. A kind may follow the name in `heading`. */
export function insertColumn(text: string, { sheet, column }: { sheet: number; column: number }, heading: string): TextChange[] {
  const rows = rowsIn(text, sheet), width = rows[0]?.starts.length ?? 0;
  if (width === 0 || !Number.isInteger(column) || column < 0 || column > width) return nowhere("column");
  const added = rows.flatMap((row): TextChange[] => {
    const cell = row.row < 0 ? written(heading, column, false) : "", start = row.starts[column];
    if (start !== undefined) return [[start, start, `${cell},`]];
    // A row that is too short already stays so.
    return row.starts.length === width ? [[row.to, row.to, `${closed(row)},${cell}`]] : [];
  });
  return inOrder([...movedFormulas(text, rows, { axis: "column", at: column, by: 1 }), ...added]);
}

/** Removes a column. The last one cannot be removed. */
export function removeColumn(text: string, { sheet, column }: { sheet: number; column: number }): TextChange[] {
  const rows = rowsIn(text, sheet), width = rows[0]?.starts.length ?? 0;
  if (width < 2 || !Number.isInteger(column) || column < 0 || column >= width) return nowhere("column");
  const changes = movedFormulas(text, rows, { axis: "column", at: column, by: -1 }, { column });
  for (const row of rows) {
    const [from, to] = placeOf(row, column), count = row.starts.length;
    if (column >= count) continue;
    if (count === 1) changes.push([from, to, '""']);
    else changes.push(column + 1 < count ? [from, to + 1, ""] : [from - 1, to, ""]);
    if (count !== 2) continue;
    // The other cell is alone now.
    const [start, end] = placeOf(row, 1 - column), cell = cellOf(text, row, 1 - column);
    if (text.charAt(start) !== '"' && misread(cell, 0, true)) changes.push([start, end, written(cell, 0, true)]);
  }
  return inOrder(changes);
}

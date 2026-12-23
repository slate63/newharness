/**
 * The formulas of a sheet. Whoever wrote the sheet may mean harm, so a formula is read by this file alone and never run as
 * script, and what it may cost is counted: visits of cells and characters, never time, so a sheet shows the same everywhere.
 */

export type ErrorName = "#REF!" | "#NAME?" | "#VALUE!" | "#DIV/0!" | "#CYCLE!";
export type Value = { kind: "empty" } | { kind: "number"; number: number } | { kind: "date"; date: string } | { kind: "text"; text: string } | { kind: "yes-no"; yes: boolean } | { kind: "error"; error: ErrorName };

export const formulaLimits = {
  /** Characters of a formula, as in Excel. */
  length: 8_192,
  /** Brackets inside each other. */
  brackets: 100,
  /** Characters of a text that a formula puts together, as in Excel. */
  text: 32_767,
  /** Characters of texts that are read, compared or put together in one evaluation, counted again each time. */
  characters: 20_000_000,
};

const empty: Value = { kind: "empty" };
const numberValue = (number: number): Value => ({ kind: "number", number });
const textValue = (text: string): Value => ({ kind: "text", text });
const yesNo = (yes: boolean): Value => ({ kind: "yes-no", yes });
export const errorValue = (error: ErrorName): Value => ({ kind: "error", error });

const numberPattern = /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?$/i;
/** A number with a point and without separators. */
export function readNumber(text: string): number | null {
  const trimmed = text.trim(), number = numberPattern.test(trimmed) ? Number(trimmed) : Number.NaN;
  return Number.isFinite(number) ? number : null;
}

const day = 86_400_000, dayZero = Date.UTC(1899, 11, 30);
/** The day of a date such as 2026-12-22, counted as Excel does, or null when there is no such day. */
export function dayOf(text: string): number | null {
  const date = text.trim();
  if (!/^\d{4}-\d\d-\d\d$/.test(date)) return null;
  const time = Date.parse(`${date}T00:00:00Z`);
  return !Number.isNaN(time) && new Date(time).toISOString().startsWith(date) ? (time - dayZero) / day : null;
}
/** The date of a day, or null outside the years 0000 to 9999. */
export function dateOf(serial: number): string | null {
  const date = new Date(dayZero + Math.floor(serial) * day);
  if (Number.isNaN(date.getTime())) return null;
  const text = date.toISOString();
  return /^\d{4}-/.test(text) ? text.slice(0, 10) : null;
}

/** Twelve digits hide the small errors of calculating with fractions of two. */
export const rounded = (value: Value): Value => (value.kind === "number" ? numberValue(Number(value.number.toPrecision(12)) || 0) : value);

/** A value as a person reads it. */
export function valueText(value: Value): string {
  switch (value.kind) {
    case "empty": return "";
    case "number": return String(value.number);
    case "date": return value.date;
    case "text": return value.text;
    case "yes-no": return value.yes ? "yes" : "no";
    case "error": return value.error;
  }
}

/** Counted from 0; the header is line 0. */
type Reference = { line: number; column: number; lineFixed: string; columnFixed: string };
type Token = { from: number; to: number } & (
  | { kind: "number"; number: number }
  | { kind: "text"; text: string }
  | { kind: "cells"; first: Reference; last: Reference | null }
  | { kind: "name"; name: string }
  | { kind: "error"; error: ErrorName }
  /** An operator, a bracket, a comma, or a character that means nothing here. */
  | { kind: "sign"; sign: string }
);

const blanks = /\s*/y, numbers = /(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?/iy, names = /[a-z_][\w.]*/iy, errors = /#(?:REF!|NAME\?|VALUE!|DIV\/0!|CYCLE!)/iy, signs = /<>|<=|>=|[^]/y;
const cell = String.raw`(\$?)([a-z]{1,3})(\$?)(\d{1,7})(?![\w.(])`, cells = new RegExp(String.raw`${cell}(?:\s*:\s*${cell})?`, "iy");

function columnOf(letters: string): number {
  let column = 0;
  for (const letter of letters.toUpperCase()) column = column * 26 + letter.charCodeAt(0) - 64;
  return column - 1;
}
export function lettersOf(column: number): string {
  let letters = "";
  for (let left = column + 1; left > 0; left = Math.floor((left - 1) / 26)) letters = String.fromCharCode(65 + ((left - 1) % 26)) + letters;
  return letters;
}
function referenceOf([columnFixed = "", letters = "", lineFixed = "", line = ""]: (string | undefined)[]): Reference {
  return { columnFixed, column: columnOf(letters), lineFixed, line: Number(line) - 1 };
}

/** The parts of a formula, without the `=` it begins with. */
function* tokensOf(source: string): Generator<Token> {
  let at = 1;
  const match = (pattern: RegExp): RegExpExecArray | null => {
    pattern.lastIndex = at;
    return pattern.exec(source);
  };
  for (;;) {
    at += match(blanks)?.[0].length ?? 0;
    if (at >= source.length) return;
    const from = at;
    let found: RegExpExecArray | null;
    if (source.charAt(at) === '"') {
      let end = source.indexOf('"', at + 1);
      while (end >= 0 && source.charAt(end + 1) === '"') end = source.indexOf('"', end + 2);
      at = end < 0 ? source.length : end + 1;
      yield end < 0 ? { from, to: at, kind: "sign", sign: '"' } : { from, to: at, kind: "text", text: source.slice(from + 1, end).replaceAll('""', '"') };
    } else if ((found = match(cells))) {
      at += found[0].length;
      yield { from, to: at, kind: "cells", first: referenceOf(found.slice(1, 5)), last: found[6] === undefined ? null : referenceOf(found.slice(5, 9)) };
    } else if ((found = match(numbers))) {
      at += found[0].length;
      yield { from, to: at, kind: "number", number: Number(found[0]) };
    } else if ((found = match(names))) {
      at += found[0].length;
      yield { from, to: at, kind: "name", name: found[0].toUpperCase() };
    } else if ((found = match(errors))) {
      at += found[0].length;
      yield { from, to: at, kind: "error", error: found[0].toUpperCase() as ErrorName };
    } else {
      const sign = match(signs)?.[0] ?? "";
      at += sign.length;
      yield { from, to: at, kind: "sign", sign };
    }
  }
}

/** Whether the brackets of a formula go deeper than is read. */
export function tooManyBrackets(source: string): boolean {
  let depth = 0;
  for (const token of tokensOf(source)) {
    if (token.kind !== "sign") continue;
    if (token.sign === "(" && ++depth > formulaLimits.brackets) return true;
    if (token.sign === ")") depth--;
  }
  return false;
}

/** A line or column that is added before the one at `at`, or the one at `at` that is removed. The header is line 0. */
export type Move = { axis: "row" | "column"; at: number; by: 1 | -1 };

/** The formula after a line or column of its sheet was added or removed. */
export function moveReferences(source: string, { axis, at, by }: Move): string {
  const key = axis === "row" ? "line" : "column", parts: string[] = [];
  let kept = 0;
  const written = ({ line, column, lineFixed, columnFixed }: Reference, place: number): string => `${columnFixed}${lettersOf(axis === "row" ? column : place)}${lineFixed}${(axis === "row" ? place : line) + 1}`;
  for (const token of tokensOf(source)) {
    if (token.kind !== "cells") continue;
    const { first, last } = token, from = first[key], to = (last ?? first)[key];
    if (Math.max(from, to) < at) continue;
    const old = source.slice(token.from, token.to);
    let text: string;
    if (by < 0 && from === at && to === at) text = "#REF!";
    else {
      // When an end of a range is removed, the range ends at its neighbour inside.
      const moved = (place: number, isEnd: boolean): number => (place > at || (place === at && (by > 0 || isEnd)) ? place + by : place);
      text = written(first, moved(from, from > to)) + (last ? `:${written(last, moved(to, to > from))}` : "");
    }
    if (text.toUpperCase() === old.toUpperCase()) continue;
    parts.push(source.slice(kept, token.from), text);
    kept = token.to;
  }
  return parts.join("") + source.slice(kept);
}

export type Area = { top: number; bottom: number; left: number; right: number };
export type Node =
  | { kind: "value"; value: Value }
  /** `written` keeps the `$` signs, which mean nothing here. */
  | { kind: "cells"; area: Area; written: string }
  /** Operators of one rank, from left to right. A flat list, because a formula may have thousands. */
  | { kind: "chain"; first: Node; rest: [sign: string, node: Node][] }
  | { kind: "signed"; node: Node; minus: boolean; percents: number }
  | { kind: "call"; name: string; parts: Node[] };
/** `areas` are all cells it names. */
export type Formula = { root: Node; areas: Area[] };

const writtenCell = ({ line, column, lineFixed, columnFixed }: Reference): string => `${columnFixed}${lettersOf(column)}${lineFixed}${line + 1}`;
/** The operators, those that bind least first. */
export const ranks = [["=", "<>", "<", ">", "<=", ">="], ["&"], ["+", "-"], ["*", "/"], ["^"]];
class Unreadable extends Error {}

class Reader {
  readonly areas: Area[] = [];
  readonly #tokens: Token[];
  #at = 0;
  #depth = 0;
  constructor(source: string) { this.#tokens = [...tokensOf(source)]; }

  read(): Node {
    const root = this.#chain(0);
    if (this.#at < this.#tokens.length) throw new Unreadable();
    return root;
  }

  #sign(): string {
    const token = this.#tokens[this.#at];
    return token?.kind === "sign" ? token.sign : "";
  }
  #take(sign: string): boolean {
    if (this.#sign() !== sign) return false;
    this.#at++;
    return true;
  }

  #chain(rank: number): Node {
    const operators = ranks[rank];
    if (!operators) return this.#operand();
    const first = this.#chain(rank + 1), rest: [string, Node][] = [];
    for (let sign = this.#sign(); operators.includes(sign); sign = this.#sign()) {
      this.#at++;
      rest.push([sign, this.#chain(rank + 1)]);
    }
    return rest.length > 0 ? { kind: "chain", first, rest } : first;
  }

  #operand(): Node {
    let signed = false, minus = false, percents = 0;
    for (;;) {
      if (this.#take("-")) [signed, minus] = [true, !minus];
      else if (!this.#take("+")) break;
    }
    const node = this.#single();
    while (this.#take("%")) percents++;
    return signed || percents > 0 ? { kind: "signed", node, minus, percents } : node;
  }

  #single(): Node {
    const token = this.#tokens[this.#at++];
    if (token?.kind === "number") return { kind: "value", value: numberValue(token.number) };
    if (token?.kind === "text") return { kind: "value", value: textValue(token.text) };
    if (token?.kind === "error") return { kind: "value", value: errorValue(token.error) };
    if (token?.kind === "cells") {
      const { first, last } = token, end = last ?? first;
      const area = { top: Math.min(first.line, end.line), bottom: Math.max(first.line, end.line), left: Math.min(first.column, end.column), right: Math.max(first.column, end.column) };
      this.areas.push(area);
      return { kind: "cells", area, written: writtenCell(first) + (last ? `:${writtenCell(last)}` : "") };
    }
    if (token?.kind === "name") {
      if (this.#sign() === "(") return { kind: "call", name: token.name, parts: this.#inBrackets(() => this.#parts()) };
      return { kind: "value", value: token.name === "TRUE" || token.name === "FALSE" ? yesNo(token.name === "TRUE") : errorValue("#NAME?") };
    }
    this.#at--;
    return this.#inBrackets(() => this.#chain(0));
  }

  #inBrackets<Inside>(read: () => Inside): Inside {
    if (!this.#take("(") || ++this.#depth > formulaLimits.brackets) throw new Unreadable();
    const inside = read();
    if (!this.#take(")")) throw new Unreadable();
    this.#depth--;
    return inside;
  }

  #parts(): Node[] {
    if (this.#sign() === ")") return [];
    const parts: Node[] = [];
    do parts.push(this.#sign() === "," || this.#sign() === ")" ? { kind: "value", value: empty } : this.#chain(0));
    while (this.#take(","));
    return parts;
  }
}

/** Null when it cannot be read. */
export function readFormula(source: string): Formula | null {
  if (source.length > formulaLimits.length) return null;
  try {
    const reader = new Reader(source);
    return { root: reader.read(), areas: reader.areas };
  } catch (error) {
    if (error instanceof Unreadable) return null;
    throw error;
  }
}

class Failure extends Error {
  readonly error: ErrorName;
  constructor(error: ErrorName) {
    super(error);
    this.error = error;
  }
}
// Made once: a sheet may fail in each of its cells, and a new error is slow to make.
const failures = new Map((["#REF!", "#NAME?", "#VALUE!", "#DIV/0!", "#CYCLE!"] as const).map((error) => [error, new Failure(error)]));
const fail = (error: ErrorName): never => { throw failures.get(error); };

type Condition = { sign: string; wanted: Value };
type Work = (parts: Node[], calculator: Calculator) => Value;

const holds = (sign: string, order: number): boolean => (sign === "=" ? order === 0 : sign === "<>" ? order !== 0 : sign === "<" ? order < 0 : sign === ">" ? order > 0 : sign === "<=" ? order <= 0 : order >= 0);
const orderOf = <Kind extends number | string>(a: Kind, b: Kind): number => (a < b ? -1 : a > b ? 1 : 0);
const isNumeric = (value: Value): boolean => value.kind === "number" || value.kind === "date";
const isBlank = (value: Value): boolean => value.kind === "empty" || (value.kind === "text" && value.text === "");
const noText = textValue(""), zero = numberValue(0), no = yesNo(false);

/** Calculates the formulas of one evaluation. `cell` gives the value of a cell that is inside the sheet. */
export class Calculator {
  readonly #sheet: { inside: (area: Area) => boolean; cell: (line: number, column: number) => Value };
  readonly today: Value;
  #characters = 0;
  constructor(sheet: { inside: (area: Area) => boolean; cell: (line: number, column: number) => Value }, today: string) {
    this.#sheet = sheet;
    this.today = dayOf(today) === null ? errorValue("#VALUE!") : { kind: "date", date: today };
  }

  /** The value of a node, also when it is an error. */
  result(node: Node): Value {
    try {
      return this.value(node);
    } catch (error) {
      if (error instanceof Failure) return errorValue(error.error);
      throw error;
    }
  }

  /** The value of a node. An error is thrown, so that what needs the value ends too. */
  value(node: Node): Value {
    const value = this.#calculate(node);
    return value.kind === "error" ? fail(value.error) : value;
  }

  #calculate(node: Node): Value {
    switch (node.kind) {
      case "value": return node.value;
      case "cells": {
        const { top, bottom, left, right } = node.area;
        if (!this.#sheet.inside(node.area)) return fail("#REF!");
        return top === bottom && left === right ? this.#sheet.cell(top, left) : fail("#VALUE!");
      }
      case "signed": return this.finite((this.number(this.value(node.node)) * (node.minus ? -1 : 1)) / 100 ** node.percents);
      case "chain": return node.rest[0]?.[0] === "&" ? this.join([node.first, ...node.rest.map(([, next]) => next)].map((next) => this.value(next))) : node.rest.reduce((before, [sign, next]) => this.#operate(sign, before, this.value(next)), this.value(node.first));
      case "call": {
        const known = functions.get(node.name);
        if (!known) return fail("#NAME?");
        const [least, most, work] = known;
        return node.parts.length < least || node.parts.length > most ? fail("#VALUE!") : work(node.parts, this);
      }
    }
  }

  #operate(sign: string, a: Value, b: Value): Value {
    if ("=<>".includes(sign.charAt(0))) return yesNo(holds(sign, this.#compare(a, b) ?? orderOf(this.#rank(a), this.#rank(b))));
    const x = this.number(a), y = this.number(b);
    switch (sign) {
      case "+": return a.kind === "date" && b.kind !== "date" ? this.#date(x + y) : b.kind === "date" && a.kind !== "date" ? this.#date(x + y) : this.finite(x + y);
      case "-": return a.kind === "date" && b.kind !== "date" ? this.#date(x - y) : this.finite(x - y);
      case "*": return this.finite(x * y);
      case "/": return y === 0 ? fail("#DIV/0!") : this.finite(x / y);
      default: return x === 0 && y < 0 ? fail("#DIV/0!") : this.finite(x ** y);
    }
  }

  finite(number: number): Value {
    return Number.isFinite(number) ? numberValue(number) : fail("#VALUE!");
  }
  #date(serial: number): Value {
    const date = dateOf(serial);
    return date === null ? fail("#VALUE!") : { kind: "date", date };
  }

  /** Counts a text that is about to be read. */
  #read(text: string): string {
    this.#characters += text.length;
    return this.#characters > formulaLimits.characters ? fail("#VALUE!") : text;
  }

  /** The number or day that a text stands for. */
  #numberIn(text: string): number | null {
    // Nothing so long is a number or a date, and reading digits is slow.
    if (text.length > 400) return null;
    const read = this.#read(text);
    return readNumber(read) ?? dayOf(read);
  }

  number(value: Value): number {
    switch (value.kind) {
      case "empty": return 0;
      case "number": return value.number;
      case "date": return dayOf(value.date) ?? fail("#VALUE!");
      case "yes-no": return value.yes ? 1 : 0;
      case "text": return this.#numberIn(value.text) ?? fail("#VALUE!");
      case "error": return fail(value.error);
    }
  }

  #yesIn(text: string): boolean | null {
    const word = this.#read(text).trim().toLowerCase();
    return word === "yes" || word === "true" ? true : word === "no" || word === "false" ? false : null;
  }
  yes(value: Value): boolean {
    if (value.kind === "text") return this.#yesIn(value.text) ?? fail("#VALUE!");
    return value.kind === "yes-no" ? value.yes : this.number(value) !== 0;
  }

  /** Fails when the result would be longer than a cell may be. */
  join(values: Value[]): Value {
    const texts: string[] = [];
    let length = 0;
    for (const value of values) {
      const text = value.kind === "error" ? fail(value.error) : valueText(rounded(value));
      length += text.length;
      if (length > formulaLimits.text) fail("#VALUE!");
      texts.push(this.#read(text));
    }
    return textValue(texts.join(""));
  }

  #rank(value: Value): number {
    return value.kind === "yes-no" ? 2 : value.kind === "text" ? 1 : 0;
  }

  /** The order of two values, or null when they are of kinds that cannot be compared. A text that reads as the other's kind is taken as that. */
  #compare(a: Value, b: Value): number | null {
    if (a.kind === "empty") return b.kind === "empty" ? 0 : this.#compare(b.kind === "text" ? noText : b.kind === "yes-no" ? no : zero, b);
    if (b.kind === "empty") return this.#compare(a, a.kind === "text" ? noText : a.kind === "yes-no" ? no : zero);
    if (a.kind === "text" && b.kind === "text") return orderOf(this.#read(a.text).toLowerCase(), this.#read(b.text).toLowerCase());
    if (a.kind === "yes-no" || b.kind === "yes-no") {
      const [x, y] = [a, b].map((value) => (value.kind === "yes-no" ? value.yes : value.kind === "text" ? this.#yesIn(value.text) : null));
      return typeof x === "boolean" && typeof y === "boolean" ? Number(x) - Number(y) : null;
    }
    const [x, y] = [a, b].map((value) => (value.kind === "text" ? this.#numberIn(value.text) : Number(this.number(value).toPrecision(15))));
    return typeof x === "number" && typeof y === "number" ? orderOf(x, y) : null;
  }

  /** The cells of a node that must name some. */
  cells(node: Node | undefined): Value[] {
    if (node?.kind !== "cells") return fail("#VALUE!");
    const { top, bottom, left, right } = node.area, values: Value[] = [];
    if (!this.#sheet.inside(node.area)) return fail("#REF!");
    for (let line = top; line <= bottom; line++) for (let column = left; column <= right; column++) values.push(this.#sheet.cell(line, column));
    return values;
  }

  /** The numbers in cells, where text and yes or no are passed over, and the values written in the formula, which must be numbers. */
  numeric(parts: Node[]): { value: Value; number: number }[] {
    return parts.flatMap((part) => {
      const values = part.kind === "cells" ? this.cells(part).filter((value) => isNumeric(value) || value.kind === "error") : [this.value(part)];
      return values.map((value) => ({ value, number: this.number(value) }));
    });
  }

  /** The same for yes and no. */
  answers(parts: Node[]): boolean[] {
    const answers = parts.flatMap((part) => (part.kind === "cells" ? this.cells(part).filter((value) => value.kind !== "text" && value.kind !== "empty") : [this.value(part)]).map((value) => this.yes(value)));
    return answers.length > 0 ? answers : fail("#VALUE!");
  }

  /** A condition such as ">5", "<>done" or 3. */
  condition(node: Node | undefined): Condition {
    const value = node ? this.value(node) : empty;
    if (value.kind !== "text") return { sign: "=", wanted: value };
    const text = this.#read(value.text), sign = /^(?:<>|<=|>=|[=<>])/.exec(text)?.[0] ?? "", rest = text.slice(sign.length), number = this.#numberIn(rest);
    return { sign: sign || "=", wanted: number === null ? textValue(rest) : numberValue(number) };
  }
  meets(value: Value, { sign, wanted }: Condition): boolean {
    if (value.kind === "error") return false;
    if (isBlank(value) || isBlank(wanted)) return sign === "<>" ? isBlank(value) !== isBlank(wanted) : sign === "=" && isBlank(value) && isBlank(wanted);
    const order = this.#compare(value, wanted);
    return order === null ? sign === "<>" : holds(sign, order);
  }
}

const sum = (numbers: { number: number }[]): number => numbers.reduce((total, { number }) => total + number, 0);
/** The value itself, so that the latest of some dates is a date. */
const furthest = (direction: 1 | -1): Work => (parts, calculator) => calculator.numeric(parts).reduce<{ value: Value; number: number } | null>((best, next) => (best && (next.number - best.number) * direction <= 0 ? best : next), null)?.value ?? zero;

function round(number: number, digits: number): number {
  // No number has digits there, or any before.
  if (digits > 300) return number;
  if (digits < -308) return 0;
  const factor = 10 ** Math.abs(digits), scaled = digits < 0 ? Math.abs(number) / factor : Math.abs(number) * factor;
  if (!Number.isFinite(scaled)) return number;
  // 1.005 * 100 is a little less than 100.5.
  const whole = Math.round(Number(scaled.toPrecision(15)));
  return Math.sign(number) * (digits < 0 ? whole * factor : whole / factor);
}

const at = (parts: Node[], index: number, calculator: Calculator): Value => { const part = parts[index]; return part ? calculator.value(part) : empty; };
const numberAt = (parts: Node[], index: number, calculator: Calculator): number => calculator.number(at(parts, index, calculator));
const many = Number.POSITIVE_INFINITY;

/** With the least and the most parts that each takes. */
export const functions = new Map<string, [least: number, most: number, work: Work]>([
  ["SUM", [1, many, (parts, c) => c.finite(sum(c.numeric(parts)))]],
  ["AVERAGE", [1, many, (parts, c) => { const numbers = c.numeric(parts); return numbers.length > 0 ? c.finite(sum(numbers) / numbers.length) : fail("#DIV/0!"); }]],
  ["MIN", [1, many, furthest(-1)]],
  ["MAX", [1, many, furthest(1)]],
  ["COUNT", [1, many, (parts, c) => numberValue(parts.reduce((count, part) => count + (part.kind === "cells" ? c.cells(part) : [c.result(part)]).filter(isNumeric).length, 0))]],
  ["COUNTA", [1, many, (parts, c) => numberValue(parts.reduce((count, part) => count + (part.kind === "cells" ? c.cells(part) : [c.result(part)]).filter((value) => value.kind !== "empty").length, 0))]],
  ["COUNTIF", [2, 2, ([where, what], c) => { const condition = c.condition(what); return numberValue(c.cells(where).filter((value) => c.meets(value, condition)).length); }]],
  ["SUMIF", [2, 3, ([where, what, which], c) => {
    const condition = c.condition(what), tested = c.cells(where), added = which ? c.cells(which) : tested;
    if (added.length !== tested.length) return fail("#VALUE!");
    return c.finite(sum(added.filter((value, index) => c.meets(tested[index] ?? empty, condition) && (isNumeric(value) || value.kind === "error")).map((value) => ({ number: c.number(value) }))));
  }]],
  ["IF", [2, 3, (parts, c) => (c.yes(at(parts, 0, c)) ? at(parts, 1, c) : parts.length > 2 ? at(parts, 2, c) : no)]],
  ["IFERROR", [2, 2, (parts, c) => { const value = parts[0] ? c.result(parts[0]) : empty; return value.kind === "error" ? at(parts, 1, c) : value; }]],
  ["AND", [1, many, (parts, c) => yesNo(c.answers(parts).every(Boolean))]],
  ["OR", [1, many, (parts, c) => yesNo(c.answers(parts).some(Boolean))]],
  ["NOT", [1, 1, (parts, c) => yesNo(!c.yes(at(parts, 0, c)))]],
  ["ROUND", [2, 2, (parts, c) => c.finite(round(numberAt(parts, 0, c), Math.trunc(numberAt(parts, 1, c))))]],
  ["ABS", [1, 1, (parts, c) => c.finite(Math.abs(numberAt(parts, 0, c)))]],
  ["MOD", [2, 2, (parts, c) => { const number = numberAt(parts, 0, c), by = numberAt(parts, 1, c); return by === 0 ? fail("#DIV/0!") : c.finite(number - by * Math.floor(number / by)); }]],
  ["TODAY", [0, 0, (_, c) => c.today]],
  ["DAYS", [2, 2, (parts, c) => c.finite(Math.floor(numberAt(parts, 0, c)) - Math.floor(numberAt(parts, 1, c)))]],
  ["CONCAT", [1, many, (parts, c) => c.join(parts.flatMap((part) => (part.kind === "cells" ? c.cells(part) : [c.value(part)])))]],
  ["LEN", [1, 1, (parts, c) => numberValue(valueText(rounded(at(parts, 0, c))).length)]],
]);

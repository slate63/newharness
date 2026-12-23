import { type Area, functions, type Node, ranks, readFormula } from "./formula.ts";

/** What Excel takes. A file with one formula beyond this is called damaged as a whole. */
const limits = { characters: 8_192, text: 255, parts: 255, calls: 64, lines: 1_048_576, columns: 16_384, smallest: 1e-307, largest: 9.99e307, /** Of its own form of the formula, which is counted roughly here. */ bytes: 16_000 };
/** Functions younger than the format of the files. */
const younger = new Set(["CONCAT", "DAYS"]);
/** The parts that must be cells. */
const cellParts: Record<string, number[]> = { COUNTIF: [0], SUMIF: [0, 2] };
const quoted = (text: string): string => `"${text.replaceAll('"', '""')}"`;

/** Yes or no where a text says it, as `yes` in a sheet does. */
function answerIn(node: Node | undefined): { sign: string; answer: string } | null {
  if (node?.kind !== "value" || node.value.kind !== "text") return null;
  const [, sign = "", word = ""] = /^(=|<>)?\s*(yes|no|true|false)\s*$/i.exec(node.value.text) ?? [];
  return word === "" ? null : { sign, answer: /^(yes|true)$/i.test(word) ? "TRUE" : "FALSE" };
}

class ExcelWriter {
  /** Set when Excel would not take it. */
  refused = false;
  readonly #isYesNo: (area: Area) => boolean;
  #bytes = 0;
  #calls = 0;
  constructor(isYesNo: (area: Area) => boolean) { this.#isYesNo = isYesNo; }

  #refuse(): string {
    this.refused = true;
    return "";
  }
  #holdsAnswers(node: Node | undefined): boolean { return node?.kind === "cells" && this.#isYesNo(node.area); }

  /** `rank` is that of the operators around it. */
  write(node: Node, rank = -1): string {
    if ((this.#bytes += 10) > limits.bytes) return this.#refuse();
    switch (node.kind) {
      case "value": return this.#value(node);
      case "cells": {
        const { top, bottom, left, right } = node.area;
        return top < 0 || left < 0 || bottom >= limits.lines || right >= limits.columns ? "#REF!" : node.written;
      }
      case "signed": {
        const inside = this.write(node.node, ranks.length), text = `${node.minus ? "-" : ""}${inside}${"%".repeat(node.percents)}`;
        return rank === ranks.length ? `(${text})` : text;
      }
      case "chain": {
        const own = ranks.findIndex((signs) => signs.includes(node.rest[0]?.[0] ?? "")), [[sign, last] = ["", node.first]] = node.rest;
        let text: string;
        if (own === 0 && node.rest.length === 1) text = this.#beside(node.first, last) + sign + this.#beside(last, node.first);
        else text = this.write(node.first, own) + node.rest.map(([operator, next]) => operator + this.write(next, own)).join("");
        return own <= rank ? `(${text})` : text;
      }
      case "call": return this.#call(node);
    }
  }

  /** One side of a comparison. Excel does not find that a true value equals the text "yes". */
  #beside(node: Node, other: Node): string {
    const said = this.#holdsAnswers(other) ? answerIn(node) : null;
    return said?.sign === "" ? said.answer : this.write(node, 0);
  }

  #value({ value }: Extract<Node, { kind: "value" }>): string {
    switch (value.kind) {
      case "empty": return "";
      case "yes-no": return value.yes ? "TRUE" : "FALSE";
      case "text":
        this.#bytes += value.text.length * 2;
        return value.text.length > limits.text ? this.#refuse() : quoted(value.text);
      case "number": return value.number !== 0 && (value.number < limits.smallest || value.number > limits.largest) ? this.#refuse() : String(value.number).toUpperCase();
      case "error": return value.error === "#CYCLE!" || value.error === "#NAME?" ? this.#refuse() : value.error;
      case "date": return this.#refuse();
    }
  }

  #call({ name, parts }: Extract<Node, { kind: "call" }>): string {
    const [least, most] = functions.get(name) ?? [1, 0];
    if (parts.length < least || parts.length > Math.min(most, limits.parts)) return this.#refuse();
    const needed = cellParts[name] ?? [];
    // A place that is gone is written as #REF!, also where cells are needed.
    if (needed.some((index) => { const part = parts[index]; return part && part.kind !== "cells" && !(part.kind === "value" && part.value.kind === "error"); })) return this.#refuse();
    if (++this.#calls > limits.calls) return this.#refuse();
    const written = parts.map((part, index) => {
      const said = index === 1 && needed.length > 0 && this.#holdsAnswers(parts[0]) ? answerIn(part) : null;
      if (!said) return this.write(part);
      // The word for true inside a text would have to be in the language of the Excel that opens it.
      return said.sign === "<>" ? `"<>"&${said.answer}` : said.answer;
    });
    this.#calls--;
    return `${younger.has(name) ? "_xlfn." : ""}${name}(${written.join(",")})`;
  }
}

/**
 * A formula as it stands in an Excel file, without `=`, or null when Excel would refuse it or not know it. It is written anew from what was read,
 * so nothing gets into the file that is not a formula of a sheet: no other file, no address, no program. `isYesNo` says whether cells hold yes or no.
 */
export function excelFormula(source: string, isYesNo: (area: Area) => boolean): string | null {
  const formula = readFormula(source);
  if (!formula) return null;
  const writer = new ExcelWriter(isYesNo), text = writer.write(formula.root);
  // Excel reads _x0022_ in a file as a double quote, which would end a text early.
  return writer.refused || text.length > limits.characters || /_x[\da-f]{4}_/i.test(text) ? null : text;
}

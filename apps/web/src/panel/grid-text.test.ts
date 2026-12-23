import { applyChanges, evaluate, insertRow, parseSheet, removeRow, type TextChange } from "@newharness/documents";
import { describe, expect, it } from "vitest";
import { fieldFor, headingOf, inOrder, rowOfLine, numberTyped, placeAfter, undoing } from "./grid-text.ts";

const text = "Name,Paid [number]\nAda,3\nBob,\nCleo,1\n";
const place = (row: number, column = 1) => ({ sheet: 0, row, column });

describe("where a cell is after somebody else changed the text", () => {
  it("goes with its row and with the name of its column", () => {
    expect(placeAfter(text, [[19, 19, "New,9\n"]], place(1))).toEqual(place(2));
    expect(placeAfter(text, insertRow(text, { sheet: 0, row: 3 }), place(1))).toEqual(place(1));
    expect(placeAfter(text, removeRow(text, { sheet: 0, row: 0 }), place(1))).toEqual(place(0));
    const wider = "Id,Name,Paid [number]\n1,Ada,3\n2,Bob,\n3,Cleo,1\n";
    expect(placeAfter(text, [[0, 0, "Id,"], [19, 19, "1,"], [25, 25, "2,"], [30, 30, "3,"]], place(2))).toEqual(place(2, 2));
    expect(applyChanges(text, [[0, 0, "Id,"], [19, 19, "1,"], [25, 25, "2,"], [30, 30, "3,"]])).toBe(wider);
  });
  it("stays when another cell of its row, or itself, was changed", () => {
    expect(placeAfter(text, [[25, 28, "Bert"]], place(1))).toEqual(place(1));
    expect(placeAfter(text, [[23, 24, "4"]], place(0))).toEqual(place(0));
  });
  it("goes with its sheet", () => {
    const two = "# One\nA\n1\n# Two\nB\n2\n3\n";
    expect(placeAfter(two, [[0, 0, "# Zero\nZ\n0\n"]], { sheet: 1, row: 1, column: 0 })).toEqual({ sheet: 2, row: 1, column: 0 });
  });
  it("is gone with its row, also with the last one", () => {
    expect(placeAfter(text, [[25, 30, ""]], place(1))).toBeNull();
    expect(placeAfter("A\n1\n2", [[3, 5, ""]], place(1, 0))).toBeNull();
    expect(placeAfter(text, [[0, text.length, ""]], place(1))).toBeNull();
  });
});

describe("the row a line of the text belongs to", () => {
  it("counts the names of the columns as row 1, in every sheet", () => {
    expect(rowOfLine("A\n1\n2\n", 3)).toEqual({ sheet: 0, row: 1 });
    expect(rowOfLine("# One\nA\n1\n\n# Two\nB\n2\n3", 8)).toEqual({ sheet: 1, row: 1 });
    expect(rowOfLine('A\n"one\ntwo"\n3', 4)).toEqual({ sheet: 0, row: 1 });
    expect(rowOfLine("A\n1", 1)).toEqual({ sheet: 0, row: -1 });
  });
});

it("takes a change back", () => {
  const several: TextChange[] = [[0, 4, "Who"], [19, 22, "Adele"], [25, 30, ""]];
  const after = applyChanges(text, several);
  expect(applyChanges(after, undoing(text, several))).toBe(text);
});

describe("sorting", () => {
  const sheet = (content: string) => { const [found] = parseSheet(content).sheets; return evaluate(found!, { today: "2026-12-22" }); };
  it("orders numbers as numbers, puts text after them, and what is empty last in both directions", () => {
    const values = sheet("N [number]\n10\n9\n\"\"\nmany\n=1/0\n2\n");
    expect(inOrder(values, { column: 0, down: false })).toEqual([5, 1, 0, 3, 4, 2]);
    expect(inOrder(values, { column: 0, down: true })).toEqual([4, 3, 0, 1, 5, 2]);
  });
  it("orders text as people do, and keeps the order of what is alike", () => {
    expect(inOrder(sheet("N,X\nb,1\nÄ,2\nz10,3\nz9,4\nB,5\n"), { column: 0, down: false })).toEqual([1, 0, 4, 3, 2]);
    expect(inOrder(sheet("N [yes/no]\nyes\nno\nyes\n"), { column: 0, down: false })).toEqual([1, 0, 2]);
  });
  it("leaves the order of the text without a column", () => expect(inOrder(sheet("N\nb\na\n"), null)).toEqual([0, 1]));
});

describe("what a cell is written in", () => {
  const column = (kind: "text" | "number" | "date" | "yes/no" | "choice", choices: string[] = []) => ({ name: "N", kind, choices });
  it("follows the kind of its column, but a formula and what does not fit are text", () => {
    expect(fieldFor(column("date"), "2026-12-22", { kind: "date", date: "2026-12-22" })).toBe("date");
    expect(fieldFor(column("date"), "", { kind: "empty" })).toBe("date");
    expect(fieldFor(column("date"), "soon", { kind: "text", text: "soon" })).toBe("text");
    expect(fieldFor(column("date"), "=TODAY()", { kind: "date", date: "2026-12-22" })).toBe("text");
    expect(fieldFor(column("number"), "3", { kind: "number", number: 3 })).toBe("number");
    expect(fieldFor(column("choice", ["open", "done"]), "", { kind: "empty" })).toBe("choice");
    expect(fieldFor(column("yes/no"), "", { kind: "yes-no", yes: false })).toBe("text");
  });
  it("takes a comma for the point only where people write numbers so", () => {
    expect(numberTyped(" 3,5 ", ",")).toBe("3.5");
    expect(numberTyped("-1,25", ",")).toBe("-1.25");
    expect(numberTyped("3,5", ".")).toBe("3,5");
    expect(numberTyped("1.234,5", ",")).toBe("1.234,5");
    expect(numberTyped("=SUM(B2,B3)", ",")).toBe("=SUM(B2,B3)");
  });
});

it("writes the name of a new column with its kind", () => {
  const read = (heading: string) => parseSheet(heading).sheets[0]!.columns[0];
  expect(read(headingOf("Paid", "number", ""))).toEqual({ name: "Paid", kind: "number", choices: [] });
  expect(headingOf(" Note ", "text", "")).toBe("Note");
  expect(headingOf("State", "choice", "open, done , ")).toBe("State [open|done]");
  expect(read(headingOf("State", "choice", "open"))).toEqual({ name: "State", kind: "choice", choices: ["open"] });
  expect(read(headingOf("Size [number]", "text", ""))).toEqual({ name: "Size [number]", kind: "text", choices: [] });
});

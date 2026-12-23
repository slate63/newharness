import { expect, it } from "vitest";
import type { Mark } from "./marks.ts";
import { coloured } from "./pieces.ts";

const mark = (from: number, to: number, kind: Mark["kind"] = "keyword"): Mark => ({ from, to, kind });

it("cuts a text at its marks", () => {
  expect(coloured("let a = 1;", [mark(0, 3), mark(8, 9, "number")])).toEqual([{ text: "let", kind: "keyword" }, " a = ", { text: "1", kind: "number" }, ";"]);
});
it("makes no empty piece between marks or at the ends", () => {
  expect(coloured("ab", [mark(0, 1), mark(1, 2, "string")])).toEqual([{ text: "a", kind: "keyword" }, { text: "b", kind: "string" }]);
  expect(coloured("", [])).toEqual([]);
});
it("is the text alone without marks", () => expect(coloured("a <b> &amp;", [])).toEqual(["a <b> &amp;"]));
it("leaves what came after the marks plain", () => expect(coloured("let a", [mark(0, 3)])).toEqual([{ text: "let", kind: "keyword" }, " a"]));
it.each([
  ["beyond the end", [mark(1, 9)]], ["one over another", [mark(0, 3), mark(2, 4)]], ["in the wrong order", [mark(3, 4), mark(0, 1)]], ["empty or backwards", [mark(2, 2), mark(3, 1)]], ["before the beginning", [mark(-2, 1)]],
])("keeps the text whole when marks do not fit: %s", (_what, marks) => {
  expect(coloured("abcd", marks).map((piece) => (typeof piece === "string" ? piece : piece.text)).join("")).toBe("abcd");
});

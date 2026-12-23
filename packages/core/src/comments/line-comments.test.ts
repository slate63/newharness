import type { CommentTarget } from "@newharness/protocol";
import { expect, it } from "vitest";
import { sha256 } from "../storage/ids.ts";
import { placesOf, standsAt } from "./line-comments.ts";

const quote = "  const total = items.length * price;\n  return total;";
const target = (over: Partial<CommentTarget> = {}): CommentTarget => ({ kind: "file", path: "src/cart.ts", side: "new", from: 41, to: 42, quote, hash: "old", ...over });
const file = (text: string) => ({ hash: sha256(text), lines: text.split("\n") });
const filler = (count: number) => Array.from({ length: count }, (_, index) => `// ${index}`);
const text = (...parts: (string | string[])[]) => parts.flat().join("\n");

it("keeps the numbers when the file is the same or the lines still stand there", () => {
  expect(standsAt(target({ hash: "same" }), { hash: "same", lines: [] })).toEqual({ from: 41, remark: "" });
  expect(standsAt(target(), file(text(filler(40), quote, "}")))).toEqual({ from: 41, remark: "" });
  // Also when they stand elsewhere too.
  expect(standsAt(target(), file(text(quote, filler(38), quote)))).toEqual({ from: 41, remark: "" });
});

it("gives lines that stand once elsewhere their new numbers", () => {
  expect(standsAt(target(), file(text(filler(50), quote, "}")))).toEqual({ from: 51, remark: "" });
});

it("takes the nearest of several places, and says so", () => {
  expect(standsAt(target(), file(text(quote, filler(43), quote, filler(60), quote)))).toEqual({ from: 46, remark: "(may have moved)" });
});

it("says when the lines or the file are gone, and when nobody can tell", () => {
  expect(standsAt(target(), file(text(filler(60))))).toEqual({ from: 41, remark: "These lines are no longer in the file." });
  expect(standsAt(target(), undefined)).toEqual({ from: 41, remark: "These lines are no longer in the file." });
  expect(standsAt(target(), null).remark).toContain("cannot be read now");
});

it("finds lines whose returns were lost on the way, and an empty line", () => {
  expect(standsAt(target({ quote: quote.replaceAll("\n", "\r\n") }), file(text(filler(50), quote))).from).toBe(51);
  expect(standsAt(target({ from: 2, to: 2, quote: "" }), file("a\n\nb"))).toEqual({ from: 2, remark: "" });
});

it("finds places that overlap, and is quick about lines that all look the same", () => {
  expect(placesOf(["a", "a"], ["a", "a", "a", "b", "a", "a"])).toEqual([0, 1, 4]);
  expect(placesOf(["a", "b", "a", "c"], ["a", "b", "a", "b", "a", "c"])).toEqual([2]);
  expect(placesOf(["a", "b"], ["a"])).toEqual([]);
  // Compared one by one at every place, these would be eight billion.
  const same = Array.from({ length: 2_000_000 }, () => "");
  expect(placesOf(same.slice(0, 4000), same)).toHaveLength(1_996_001);
});

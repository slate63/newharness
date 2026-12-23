import { applyChanges, type TextChange } from "@newharness/documents";
import { describe, expect, it } from "vitest";
import { inPiece } from "./piece.ts";

const text = "# Trip\n\nThe budget is 900 euros.\n\nWe leave on Monday.";
const piece = { from: 8, to: 32 };
const after = (changes: TextChange[], at = piece, whole = text) => {
  const now = applyChanges(whole, changes);
  const moved = inPiece(at, changes);
  const shown = applyChanges(whole.slice(at.from, at.to), moved.changes);
  // Whatever happens, the small editor holds exactly what stands at its place.
  expect(now.slice(moved.piece.from, moved.piece.to)).toBe(shown);
  return shown;
};

describe("a paragraph that is edited by itself, while the text around it changes", () => {
  it("stays the same when something before or behind it changes", () => {
    expect(after([[2, 6, "Journey"], [34, 53, "We stay."]])).toBe("The budget is 900 euros.");
    expect(after([[0, 8, ""]])).toBe("The budget is 900 euros.");
  });
  it("takes a change within it", () => { expect(after([[22, 25, "1,100"]])).toBe("The budget is 1,100 euros."); });
  it("leaves out what is written directly before or behind it", () => { expect(after([[8, 8, "New.\n\n"], [32, 32, "\n\nNew."]])).toBe("The budget is 900 euros."); });
  it("keeps what is left of it when a change reaches over its edge", () => {
    expect(after([[0, 12, "x"]])).toBe("budget is 900 euros.");
    expect(after([[29, 40, "x"]])).toBe("The budget is 900 eur");
    expect(after([[0, 53, "x"]])).toBe("");
  });
  it("always holds what stands at its place", () => {
    let seed = 7;
    const upTo = (most: number): number => { seed = (seed * 48271) % 2147483647; return seed % (most + 1); };
    for (let round = 0; round < 3000; round++) {
      const places = Array.from({ length: 6 }, () => upTo(text.length)).sort((a, b) => a - b);
      const ends = [upTo(text.length), upTo(text.length)].sort((a, b) => a - b);
      after([0, 2, 4].map((index): TextChange => [places[index]!, places[index + 1]!, "+".repeat(upTo(3))]), { from: ends[0]!, to: ends[1]! });
    }
  });
});

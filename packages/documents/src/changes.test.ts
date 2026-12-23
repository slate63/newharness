import { describe, expect, it } from "vitest";
import { applyChanges, type TextChange } from "./changes.ts";

describe("applying changes", () => {
  it("puts each change in its place", () => {
    expect(applyChanges("abc", [[1, 2, "X"]])).toBe("aXc");
    expect(applyChanges("abc", [])).toBe("abc");
    expect(applyChanges("abcdef", [[0, 1, ""], [2, 4, "long"], [6, 6, "!"]])).toBe("blongef!");
  });
  it("takes changes that touch, and several insertions at one place in their order", () => {
    expect(applyChanges("abc", [[0, 1, "x"], [1, 2, "y"]])).toBe("xyc");
    expect(applyChanges("ab", [[1, 1, "1"], [1, 1, "2"], [1, 2, "3"]])).toBe("a123");
  });
  it("refuses changes that overlap, go backwards or lie outside the text", () => {
    const wrong: TextChange[][] = [[[0, 2, "x"], [1, 3, "y"]], [[2, 3, "x"], [0, 1, "y"]], [[2, 1, "x"]], [[-1, 1, "x"]], [[0, 4, "x"]], [[0.5, 1, "x"]], [[Number.NaN, 1, "x"]]];
    for (const changes of wrong) expect(() => applyChanges("abc", changes)).toThrow(RangeError);
  });
});

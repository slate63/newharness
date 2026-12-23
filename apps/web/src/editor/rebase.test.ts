import { applyChanges, type TextChange } from "@newharness/documents";
import { describe, expect, it } from "vitest";
import { changesBetween, moved, onlyChange, rebase } from "./rebase.ts";

/** Numbers that look random and are the same in every run. */
function numbers(seed: number): (below: number) => number {
  let state = seed + 1;
  return (below) => {
    state = Math.imul(state ^ (state >>> 15), 0x2c1b3c6d) + 0x9e3779b9 | 0;
    return ((state ^ (state >>> 13)) >>> 0) % below;
  };
}
const lines = (count: number, name = "line") => Array.from({ length: count }, (_, index) => `${name} ${index + 1}`);
const withLine = (text: string, number: number, line: string) => text.split("\n").with(number - 1, line).join("\n");
/** What both texts together become. */
function joined(base: string, mine: string, theirs: string) {
  const { changes, clash } = rebase(base, changesBetween(base, mine), theirs);
  return { text: applyChanges(theirs, changes), clash };
}

/** Changes a text as a person or a model would: lines added, removed and written anew. What is added has the writer's name and is there once. */
function changed(base: string, writer: string, below: (limit: number) => number): string {
  const text = base.split("\n");
  for (let step = below(5); step >= 0; step--) {
    const at = below(text.length + 1);
    const added = Array.from({ length: below(3) + 1 }, (_, index) => (below(6) ? `${writer} ${step}.${index}` : ""));
    text.splice(at, below(3) ? 0 : below(4), ...(below(4) ? added : []));
  }
  return text.join("\n");
}

describe("moving unsaved changes over a newer text", () => {
  it("keeps every line that only one side added, and brings back none that a side removed", () => {
    for (let round = 0; round < 1000; round++) {
      const below = numbers(round);
      // Some lines are the same as others, as empty lines and brackets are.
      const base = Array.from({ length: below(30) }, (_, index) => (below(4) ? `line ${index}` : ["", "}"][below(2)])).join("\n");
      const mine = changed(base, "mine", below);
      const theirs = changed(base, "theirs", below);
      const { text, clash } = joined(base, mine, theirs);
      const count = (of: string, line: string) => of.split("\n").filter((each) => each === line).length;
      const told = JSON.stringify({ round, base, mine, theirs, text });
      for (const line of new Set([base, mine, theirs, text].join("\n").split("\n"))) {
        if (/^(mine|theirs) /.test(line)) expect(count(text, line), told).toBe(count(mine, line) + count(theirs, line));
        else if (line.startsWith("line")) expect(count(text, line), told).toBe(Math.min(count(mine, line), count(theirs, line)));
      }
      if (clash !== null) expect(clash, told).toBeLessThanOrEqual(text.split("\n").length);
      expect(joined(base, base, theirs), told).toEqual({ text: theirs, clash: null });
      expect(joined(base, mine, base), told).toEqual({ text: mine, clash: null });
    }
  });

  it("keeps both when both changed line 12, theirs first, and says where", () => {
    const base = lines(20).join("\n");
    const { text, clash } = joined(base, withLine(base, 12, "line 12 by me"), withLine(base, 12, "line 12 by them"));
    expect(text.split("\n").slice(10, 14)).toEqual(["line 11", "line 12 by them", "line 12 by me", "line 13"]);
    expect(clash).toBe(12);
  });

  it("counts the line of a clash in the joined text", () => {
    const base = lines(20).join("\n");
    const mine = withLine(`first by me\n${base}`, 13, "line 12 by me");
    const theirs = withLine(`first by them\n${base}`, 13, "line 12 by them");
    const { text, clash } = joined(base, mine, theirs);
    expect(text.split("\n")[clash! - 1]).toBe("line 12 by them");
    expect(clash).toBe(14);
  });

  it("names only the line both changed when the lines beside it were changed too", () => {
    const base = lines(5).join("\n");
    const mine = withLine(withLine(base, 2, "2 by me"), 3, "3 by me");
    const theirs = withLine(withLine(base, 3, "3 by them"), 4, "4 by them");
    expect(joined(base, mine, theirs)).toEqual({ text: "line 1\n2 by me\n3 by them\n3 by me\n4 by them\nline 5", clash: 3 });
  });

  it.each([
    ["at the end without a last line end", "a\nb", "a\nb\nmine", "a\nb\ntheirs", "a\nb\ntheirs\nmine"],
    ["at the end with one", "a\n", "a\nmine\n", "a\ntheirs\n", "a\ntheirs\nmine\n"],
    ["at the beginning", "a", "mine\na", "theirs\na", "theirs\nmine\na"],
    ["after a line the other one changed", "a\nb", "a\nmine\nb", "A\nb", "A\nmine\nb"],
    ["before a line the other one changed", "a\nb", "a\nmine\nb", "a\nB", "a\nmine\nB"],
  ])("keeps lines both added %s, without a clash", (_where, base, mine, theirs, text) => {
    expect(joined(base, mine, theirs)).toEqual({ text, clash: null });
  });

  it("does not double what both wrote alike, as after a save whose answer was lost", () => {
    expect(joined("a\nb", "a\nnew\nb", "a\nnew\nb")).toEqual({ text: "a\nnew\nb", clash: null });
    expect(joined("a\nb", "a\nnew\nmore\nb", "a\nnew\nb")).toEqual({ text: "a\nnew\nmore\nb", clash: null });
    expect(joined("a\nb", "A\nb", "A\nb")).toEqual({ text: "A\nb", clash: null });
  });

  it("keeps the line when one removed it and the other changed it", () => {
    expect(joined("a\nb\nc", "a\nc", "a\nB\nc")).toEqual({ text: "a\nB\nc", clash: 2 });
    expect(joined("a\nb\nc", "a\nB\nc", "a\nc")).toEqual({ text: "a\nB\nc", clash: 2 });
    expect(joined("", "mine", "theirs")).toEqual({ text: "theirs\nmine", clash: 1 });
  });

  it("changes only the characters that differ, also between the halves of a sign", () => {
    expect(rebase("a\nthe cat\nc", [[6, 7, "b"]], "a\nnew\nthe cat\nc").changes).toEqual([[10, 11, "b"]]);
    expect(onlyChange("say 😀 now", "say 😁 now")).toEqual([4, 6, "😁"]);
    expect(onlyChange("aa", "aaa")).toEqual([2, 2, "a"]);
    expect(onlyChange("same", "same")).toBeNull();
  });

  it("finds changes that lead from one long text to another, quickly", () => {
    const before = lines(40_000).join("\n");
    const after = lines(40_000).flatMap((line, index) => (index % 3 === 0 ? [`${line} more`] : index % 7 === 0 ? [] : [line])).join("\n");
    const changes = changesBetween(before, after);
    expect(applyChanges(before, changes)).toBe(after);
    expect(changes.length).toBeGreaterThan(10_000);
    const alike = "}\n".repeat(200_000);
    expect(applyChanges(alike, changesBetween(alike, `{\n${alike}x`))).toBe(`{\n${alike}x`);
  });
});

it.each<[string, number, TextChange[], number]>([
  ["stays in front of what comes later", 2, [[5, 5, "x\n"]], 2],
  ["moves with its line when lines come before it", 6, [[6, 6, "new\n"]], 10],
  ["stays at the end of its line when lines come after it", 5, [[5, 5, "\nnew"]], 5],
  ["moves by what was removed before it", 9, [[0, 6, ""]], 3],
  ["stays inside a passage that was replaced", 4, [[2, 9, "ab"]], 4],
  ["counts every change before it", 20, [[0, 0, "ab"], [3, 5, ""], [10, 11, "xyz"]], 22],
])("the cursor %s", (_name, position, changes, after) => {
  expect(moved(position, changes)).toBe(after);
});

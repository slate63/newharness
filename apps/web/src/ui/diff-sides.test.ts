import { describe, expect, it } from "vitest";
import { marksOf } from "../code/marks.ts";
import { hunksOf, marksByLine, parseDiff, sidesOf } from "./diff.ts";

const opensComment = parseDiff("@@ -1,4 +1,5 @@ function a()\n const a = 1;\n-const b = 2;\n-const c = 3;\n+/*\n+const b = 2;\n const d = 4;\n\\ No newline at end of file\n");
/** What stands in which colour, for each line. */
function colours(diff: string, language: string): string[][] {
  const lines = parseDiff(diff);
  const sides = sidesOf(lines);
  return marksByLine(lines, sides, { before: marksOf(sides.before, language), after: marksOf(sides.after, language) })
    .map((marks, index) => marks.map(({ from, to, kind }) => `${kind} ${lines[index]?.text.slice(from, to)}`));
}

describe("the two sides of a diff", () => {
  it("are the text before and the text after, without places and notes", () => {
    const { before, after } = sidesOf(opensComment);
    expect(before).toBe("const a = 1;\nconst b = 2;\nconst c = 3;\nconst d = 4;\n");
    expect(after).toBe("const a = 1;\n/*\nconst b = 2;\nconst d = 4;\n");
  });
  it("points every line at its own text", () => {
    const sides = sidesOf(opensComment);
    expect(sides.at).toHaveLength(opensComment.length);
    opensComment.forEach(({ kind, text }, index) => {
      if (kind === "place" || kind === "note") return;
      const { side, from } = sides.at[index] ?? { side: "before", from: -1 };
      expect(side).toBe(kind === "removed" ? "before" : "after");
      expect(sides[side].slice(from, from + text.length + 1)).toBe(`${text}\n`);
    });
  });
  it("copes with nothing, with empty lines and with one side only", () => {
    expect(sidesOf([])).toEqual({ before: "", after: "", at: [] });
    expect(sidesOf(parseDiff("+a\n+\n+b"))).toEqual({ before: "", after: "a\n\nb\n", at: [{ side: "after", from: 0 }, { side: "after", from: 2 }, { side: "after", from: 3 }] });
  });
});

describe("colours in a diff", () => {
  it("do not take a removed line for a comment that only the added lines open", () => {
    const [place, first, removed, alsoRemoved, opening, added, last, note] = marksByLine(opensComment, sidesOf(opensComment), {
      before: marksOf(sidesOf(opensComment).before, "typescript"), after: marksOf(sidesOf(opensComment).after, "typescript"),
    }).map((marks) => marks.map(({ kind }) => kind));
    for (const line of [first, removed, alsoRemoved]) expect(line).toEqual(["keyword", "number"]);
    for (const line of [opening, added, last]) expect(line).toEqual(["comment"]);
    expect([place, note]).toEqual([[], []]);
  });
  it("give a place and a note none, also when they look like code", () => {
    expect(colours("@@ -1 +1 @@ const a = 1;\n+const b = 2;\n\\ const c = 3;", "typescript")).toEqual([[], ["keyword const", "number 2"], []]);
  });
  it("are cut at the ends of lines, and stay with their own line", () => {
    expect(colours("+/* one\n+\n-const a = 1;\n+two */ const b = 2;", "typescript")).toEqual([["comment /* one"], [], ["keyword const", "number 1"], ["comment two */", "keyword const", "number 2"]]);
  });
});

describe("the parts of a diff that stand apart in the file", () => {
  const diff = "@@ -1 +1,2 @@\n one\n+/**\n@@ -80 +81 @@\n-const a = 1;\n+const a = 2;\n";
  it("are divided before every place, and hold every line once", () => {
    const lines = parseDiff(diff);
    expect(hunksOf(lines).map((hunk) => hunk.length)).toEqual([3, 3]);
    expect(hunksOf(lines).flat()).toEqual(lines);
    expect(hunksOf(parseDiff("+a\n@@ -1 +1 @@\n b")).map((hunk) => hunk.length)).toEqual([1, 2]);
    expect(hunksOf([])).toEqual([]);
  });
});

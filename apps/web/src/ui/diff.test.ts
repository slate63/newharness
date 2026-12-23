import { describe, expect, it } from "vitest";
import { countDiff, linesPicked, parseDiff } from "./diff.ts";

const diff = "diff --git a/x b/x\nindex 1..2 100644\n--- a/x\n+++ b/x\n@@ -3,4 +3,4 @@ function a()\n one\n-- two\n+two\n three\n\\ No newline at end of file\n";

describe("a unified diff", () => {
  it("numbers lines on both sides and skips the header", () => {
    expect(parseDiff(diff)).toEqual([
      { kind: "place", text: "@@ -3,4 +3,4 @@ function a()", before: null, after: null }, { kind: "same", text: "one", before: 3, after: 3 }, { kind: "removed", text: "- two", before: 4, after: null },
      { kind: "added", text: "two", before: null, after: 4 }, { kind: "same", text: "three", before: 5, after: 5 }, { kind: "note", text: "No newline at end of file", before: null, after: null },
    ]);
  });
  it("copes with bare lines, and with changes that look like headers", () => {
    expect(parseDiff("+a\n-b").map((line) => [line.kind, line.after])).toEqual([["added", null], ["removed", null]]);
    expect(countDiff("@@ -1 +1,2 @@\n--- old\n+++ new\n+x")).toEqual({ added: 2, removed: 1 });
    expect(countDiff("")).toEqual({ added: 0, removed: 0 });
  });
});

describe("lines picked in a diff", () => {
  const lines = parseDiff("@@ -7,4 +8,5 @@\n one\n-two\n-three\n+2\n+3\n+4\n five\n");
  it("are those that are in the file now, without the ones that were removed", () => {
    expect(linesPicked(lines, 1, 6)).toEqual({ side: "new", from: 8, to: 11, quote: "one\n2\n3\n4" });
    expect(linesPicked(lines, 7, 7)).toEqual({ side: "new", from: 12, to: 12, quote: "five" });
  });
  it("are the earlier ones where only removed lines and unchanged ones were picked", () => {
    expect(linesPicked(lines, 1, 3)).toEqual({ side: "old", from: 7, to: 9, quote: "one\ntwo\nthree" });
  });
});

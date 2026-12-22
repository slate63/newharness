import { describe, expect, it } from "vitest";
import { countDiff, parseDiff } from "./diff.ts";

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

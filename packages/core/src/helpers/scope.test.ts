import { describe, expect, it } from "vitest";
import { filesProblem, mayWrite, mayWriteAll, mayWriteBelow, overlap } from "./scope.ts";

describe("what a helper may change", () => {
  it.each([
    [["src/app.ts"], "/workspace/src/app.ts"], [["/workspace/src/app.ts"], "src/app.ts"], [["./src//app.ts"], "src/app.ts"], [["~/src"], "src/a/b.ts"],
    [["src/pages"], "src/pages/a/b.ts"], [["src/pages/"], "src/pages/a.ts"], [["src/pages/**"], "src/pages/a/b.ts"], [["src/*.ts"], "src/app.ts"], [["src/**/*.css"], "src/a.css"], [["src/**/*.css"], "src/a/b/c.css"],
    [["src/{a,b}.ts"], "src/b.ts"], [["app/[id]/(shop)/page.tsx"], "app/[id]/(shop)/page.tsx"], [["a?c"], "abc"], [["**"], "any/thing"], [["."], "any/thing"], [["/workspace"], "x"], [null, "x"],
  ])("%j covers %s", (files, path) => { expect(mayWrite(files, path)).toBe(true); });

  it.each([
    [["src/app.ts"], "src/app.tsx"], [["src/app.ts"], "src"], [["src/pages"], "src/pages2/a.ts"], [["src/pages"], "src"], [["src/*.ts"], "src/a/b.ts"], [["*"], "a/b"],
    [["src/pages"], "src/pages/../app.ts"], [["src/pages"], "/workspace/src/pages/../../../etc/passwd"], [["**"], "../x"], [["**"], "/etc/passwd"], [["**"], "/tmp/x"], [null, "../x"],
    // The names must match to the letter: on Linux these are other files.
    [["src/app.ts"], "src/App.ts"], [["src"], "SRC/app.ts"], [["caf\u00e9.ts"], "cafe\u0301.ts"],
    // Characters that are special elsewhere stand for themselves, and a file named like a pattern is only that file.
    [["app/[id].ts"], "app/i.ts"], [["!(a).ts"], "b.ts"], [["src/a.ts"], "src/*"], [["src/a.ts"], "**"],
    [["../x"], "../x"], [["{a,../b}"], "a"], [["a\\b"], "a\\b"], [[""], "x"], [[], "x"],
  ])("%j does not cover %s", (files, path) => { expect(mayWrite(files, path)).toBe(false); });

  it("knows the folders that are covered whole, and those to look into", () => {
    expect(mayWriteAll(["src/pages"], "src/pages")).toBe(true);
    expect(mayWriteAll(["src/*/made/**"], "src/x/made/deep")).toBe(true);
    for (const files of [["src/*"], ["src/pages"], ["src/**/*.ts"], []]) expect(mayWriteAll(files, "src")).toBe(false);
    expect(mayWriteBelow(["src/**/*.ts"], "src/a/b")).toBe(true);
    expect(mayWriteBelow(["src/a.ts"], "docs")).toBe(false);
    expect(mayWriteAll(["**"], "")).toBe(true);
  });
  it("is not slowed down by a pattern made for it", () => {
    const started = Date.now();
    expect(mayWrite([`${"*a".repeat(140)}b`], "a".repeat(255))).toBe(false);
    expect(mayWrite([`${"**/".repeat(90)}x`], `${"a/".repeat(500)}y`)).toBe(false);
    expect(filesProblem(["{a,b}".repeat(40)])).toContain("cannot be used");
    expect(Date.now() - started).toBeLessThan(1000);
  });
  it("explains a list that cannot be used", () => {
    expect(filesProblem(["src/a.ts", "docs/**"])).toBeUndefined();
    expect(filesProblem([])).toContain("empty");
    for (const wrong of ["../x", "/etc/passwd", "a/../../b", "x\\y", " ", "a\nb"]) expect(filesProblem([wrong]), wrong).toContain("cannot be used");
    expect(filesProblem(Array.from({ length: 101 }, (_, i) => `f${i}`))).toContain("the most is");
  });
});

describe("two helpers at once", () => {
  it.each<[string[] | null, string[] | null]>([
    [null, ["a"]], [["src"], ["src/a.ts"]], [["src/a.ts"], ["src"]], [["src/*.ts"], ["src/a.*"]], [["**/*.css"], ["src/deep/x.css"]], [["src/**/a.ts"], ["src/b/**"]], [["."], ["x"]], [["src/{a,b}.ts"], ["src/b.ts"]],
    [["src/App.ts"], ["src/app.ts"]], [["caf\u00e9.ts"], ["cafe\u0301.ts"]], [["/workspace/src/a.ts"], ["SRC/A.TS"]], [["stra\u00dfe"], ["STRASSE"]], [["?.ts"], ["\u00df.ts"]],
    [["src/x"], ["src/x/y"]], [["src/*"], ["src/x/y"]], [["../odd"], ["a"]],
  ])("%j and %j could meet", (a, b) => { expect([overlap(a, b), overlap(b, a)]).toEqual([true, true]); });
  it.each<[string[] | null, string[] | null]>([
    [["src/a.ts"], ["src/b.ts"]], [["src/pages"], ["src/pages2"]], [["src/*.ts"], ["src/*.css"]], [["src/a/**"], ["src/b/**"]], [["app/[id]"], ["app/[slug]"]], [[], null], [["a"], []],
  ])("%j and %j cannot", (a, b) => { expect([overlap(a, b), overlap(b, a)]).toEqual([false, false]); });
});

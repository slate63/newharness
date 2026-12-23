import { expect, it } from "vitest";
import { IgnoreRules } from "./ignored.ts";

it("lets the nearest ignore file decide, and the repository's own list last", () => {
  const top = IgnoreRules.top("*.tmp\n", "*.log\n!keep.tmp\n");
  expect(["a.tmp", "keep.tmp", "a.log", "a.txt", "sub/a.log"].map((path) => top.ignores(path, false))).toEqual([true, false, true, false, true]);
  const sub = top.enter("sub", "!a.log\n/only\n");
  expect(["sub/a.log", "sub/b.log", "sub/only", "sub/x/only", "sub/a.tmp"].map((path) => sub.ignores(path, false))).toEqual([false, true, true, false, true]);
});
it("leaves out nothing in a folder that a nearer file takes back", () => {
  for (const name of ["data", "a b", "[x]", "a*", "#1", "!2", "back\\slash", "line\nend"]) {
    const sub = IgnoreRules.top(undefined, "*\n!*.txt\n!/sub/\n").enter("sub", "!*/\n");
    const inner = sub.enter(`sub/${name}`, undefined);
    expect([sub.ignores(`sub/${name}`, true), inner.ignores(`sub/${name}/a.txt`, false), inner.ignores(`sub/${name}/a.bin`, false)], name).toEqual([false, false, true]);
  }
  const taken = IgnoreRules.top(undefined, "data\n").enter("sub", "!data\n").enter("sub/data", undefined);
  expect([taken.ignores("sub/data/x", false), taken.ignores("sub/data/data", false)]).toEqual([false, false]);
});
it("tells upper from lower case, and files from folders", () => {
  const rules = IgnoreRules.top(undefined, "\ufeffBuild/\r\n");
  expect([rules.ignores("Build", true), rules.ignores("Build", false), rules.ignores("build", true)]).toEqual([true, false, false]);
});

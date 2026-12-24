import { expect, test } from "vitest";
import { leftOut, remembers, runnerArguments, unseen } from "./test-quick.ts";

test("a slow file is left out unless it was changed itself", () => {
  expect(leftOut(["a.test.ts", "b.test.ts"], (file) => file === "b.test.ts")).toEqual(["a.test.ts"]);
});

test("files that tests read from the disk are named, modules are not", () => {
  expect(unseen(["tests/fixtures/pages/one.html", "tests/fixtures/harness.ts", "skills/x/SKILL.md", "packages/engine/wheels.json", "packages/core/src/memory/import.ts"]))
    .toEqual(["tests/fixtures/pages/one.html", "skills/x/SKILL.md", "packages/engine/wheels.json"]);
});

test("the runner is told what to leave out, and to watch when asked", () => {
  expect(runnerArguments(["a.test.ts"], false)).toEqual(["run", "--sinceLastRun", "--exclude", "a.test.ts"]);
  expect(runnerArguments([], true)).toEqual(["watch", "--sinceLastRun"]);
});

test("a slow test stays in when the source file beside it was changed", () => {
  const changed = new Set(["packages/core/src/online/clean-page.ts", "apps/web/src/view.tsx"]);
  expect(leftOut(["packages/core/src/online/clean-page.test.ts", "apps/web/src/view.test.tsx", "tests/unit/chats/go-on.test.ts"], (file) => changed.has(file))).toEqual(["tests/unit/chats/go-on.test.ts"]);
});

test("only a run of everything that passed moves the time of the last run", () => {
  expect([remembers(0, []), remembers(1, []), remembers(null, []), remembers(0, ["--project", "chats"]), remembers(0, ["tests/unit/chats/fork.test.ts"])]).toEqual([true, false, false, false, false]);
});

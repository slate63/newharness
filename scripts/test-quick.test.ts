import { expect, test } from "vitest";
import { leftOut, runnerArguments, unseen } from "./test-quick.ts";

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

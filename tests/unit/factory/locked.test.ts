import { describe, expect, it } from "vitest";
import { alwaysLocked, isLocked, isTest, matching, packageFiles } from "../../../packages/core/src/factory/patterns.ts";
import { propose } from "../../../packages/core/src/factory/propose.ts";
import { filesProblem } from "../../../packages/core/src/helpers/scope.ts";
import { LineSettings } from "../../../packages/protocol/src/index.ts";

const settings: LineSettings = {
  checks: [], tests: { all: "x {report}", one: "x {file} {report}", minutes: 1 }, testFiles: ["**/*.test.ts"], locked: ["scripts/Run.ts"],
  limits: { files: 10, lines: 300, minutes: 60, turns: 100, hours: 4 }, models: { brief: null, work: null },
};

describe("a file", () => {
  it.each([
    "package.json", "packages/a/package.json", "a/b/vitest.config.ts", ".github/workflows/x.yml", "src/a.test.ts", "src/A.TEST.ts", "makefile", "tests/setup.ts", "a/fixtures/b/c.json", "src/__snapshots__/a.snap", ".env", ".env.local", "requirements-dev.txt",
    "pytest.toml", "a/.pytest.toml", ".pytest.ini", "pytest/__init__.py",
    "AGENTS.md", "scripts/Run.ts", "scripts/run.ts", "a\\b.ts", "../a.ts", "src/../a.ts", "a\nb.ts",
  ])("is locked as %j", (path) => { expect(isLocked(settings, [], path)).toBe(true); });
  it.each(["src/a.ts", "src/latest/a.ts", "src/contest.ts", "docs/.github/x.yml", "scripts/other.ts", "src/[id]/a.ts", "src/pytest.md"])("is not locked as %j", (path) => { expect(isLocked(settings, [], path)).toBe(false); });
  it("is free once it was released, and its neighbour is not", () => {
    expect(isLocked(settings, ["package.json"], "package.json")).toBe(false);
    expect(isLocked(settings, ["package.json"], "a/package.json")).toBe(true);
    // Nobody can tell which file this is.
    expect(isLocked(settings, ["a\\b.ts"], "a\\b.ts")).toBe(true);
  });
  it("is a test only when it matches the patterns of the line", () => {
    expect(["src/a.test.ts", "src/A.Test.ts", "src/a.ts", "tests/setup.ts", "../a.test.ts"].filter((path) => isTest(settings, path))).toEqual(["src/a.test.ts", "src/A.Test.ts"]);
  });
  it("is looked for among many without holding up what else the server does", async () => {
    let turns = 0, isOver = false;
    const others = () => { turns++; if (!isOver) setImmediate(others); };
    setImmediate(others);
    const slow = (path: string) => { for (const until = performance.now() + 2; performance.now() < until;); return path.endsWith("7"); };
    const paths = Array.from({ length: 100 }, (_, index) => `${index}`);
    expect(await matching(paths, slow)).toEqual(["7", "17", "27", "37", "47", "57", "67", "77", "87", "97"]);
    isOver = true;
    expect(turns).toBeGreaterThan(5);
    const asked: string[] = [];
    expect(await matching(paths, (path) => asked.push(path) > 0 && path.endsWith("7"), 1)).toEqual(["7"]);
    expect(asked).toHaveLength(8);
  });
  it("is looked for with patterns that can all be used", () => {
    expect([...packageFiles, ...alwaysLocked].filter((pattern) => filesProblem([pattern]))).toEqual([]);
  });
});

const inFolder = (files: Record<string, string>) => propose({ list: Object.keys(files), read: async (path) => files[path] ?? null });
const packageOf = (content: object) => JSON.stringify(content);

describe("the proposed settings", () => {
  it("of Vitest name its commands, the checks among the scripts, and the files that its scripts and its configuration use", async () => {
    const { settings: found, problem } = await inFolder({
      "package.json": packageOf({ devDependencies: { vitest: "^5" }, scripts: { test: "node scripts/run-tests.ts", typecheck: "tsc -p .", lint: "node './scripts/lint.ts' src/", build: "node scripts/build.ts" } }),
      "vitest.config.ts": 'export default { test: { setupFiles: ["./src/setup.ts", "tests/more.ts"] } };',
      "scripts/run-tests.ts": "", "scripts/lint.ts": "", "scripts/build.ts": "", "src/setup.ts": "", "tests/more.ts": "", "src/a.test.ts": "", "src/a.ts": "",
    });
    expect(problem).toBe("");
    expect(LineSettings.parse(found)).toEqual(found);
    expect(found).toMatchObject({
      tests: { all: "npx vitest run --reporter=junit --outputFile={report}", one: "npx vitest run --reporter=junit --outputFile={report} {file}" },
      checks: [{ name: "typecheck", command: "npm run typecheck" }, { name: "lint", command: "npm run lint" }],
      limits: { files: 10, lines: 300, minutes: 60, turns: 100, hours: 4 }, models: { brief: null, work: null },
    });
    // What is locked in any case is not named again.
    expect(found?.locked).toEqual(["scripts/run-tests.ts", "scripts/lint.ts", "src/setup.ts"]);
    expect(["src/a.test.ts", "src/b/c.spec.tsx", "src/a.ts"].map((path) => isTest(found as LineSettings, path))).toEqual([true, true, false]);
  });
  it.each([["pytest.ini", "[pytest]\n"], ["pytest.toml", ""], [".pytest.toml", ""], [".pytest.ini", ""], ["pyproject.toml", '[project]\nname = "x"\nreadme = "docs/x.md"\n[tool.pytest.ini_options]\naddopts = "-c tools/extra.ini"\n']])("of pytest are told by %s", async (name, content) => {
    const { settings: found, problem } = await inFolder({ [name]: content, "test_a.py": "", "docs/x.md": "", "tools/extra.ini": "" });
    expect({ tests: found?.tests, problem }).toMatchObject({ tests: { all: "python3 -m pytest --junitxml={report}", one: "python3 -m pytest --junitxml={report} {file}" }, problem: "" });
    expect(found?.testFiles.length && isTest(found, "test_a.py")).toBe(true);
    expect(found?.locked).toEqual(name === "pyproject.toml" ? ["tools/extra.ini"] : []);
  });
  it("of Node's own runner are told by a script", async () => {
    const { settings: found } = await inFolder({ "package.json": packageOf({ scripts: { test: "node --import=./scripts/setup.mjs --test" } }), "scripts/setup.mjs": "", "src/a.test.mjs": "" });
    expect(found).toMatchObject({
      tests: { all: "node --test --test-reporter=junit --test-reporter-destination={report}", one: "node --test --test-reporter=junit --test-reporter-destination={report} {file}" }, checks: [], locked: ["scripts/setup.mjs"],
    });
    expect(["src/a.test.mjs", "test.js", "lib/test.mjs", "src/test-a.ts", "src/a.mjs", "src/latest.js"].map((path) => isTest(found as LineSettings, path))).toEqual([true, true, true, true, false, false]);
  });
  it.each([
    ["an empty folder", {}], ["another runner", { "package.json": packageOf({ devDependencies: { jest: "1" }, scripts: { test: "jest" } }) }], ["a file that is no JSON", { "package.json": "{" }],
    ["JSON of another shape", { "package.json": '{"scripts":["vitest"],"devDependencies":"vitest"}' }], ["no object", { "package.json": "null" }], ["a value that is no text", { "package.json": '{"scripts":{"test":{"node":"--test"}}}' }],
  ])("are none for %s", async (_, files) => {
    expect(await inFolder(files as Record<string, string>)).toEqual({ settings: null, problem: "Name a command that writes a JUnit report." });
  });
  it("name no more files than can be saved, and none whose name would be read as a pattern", async () => {
    const names = Array.from({ length: 150 }, (_, index) => `lib/${index}.ts`), odd = ["lib/a*.ts", "lib/{a,b}.ts"];
    const { settings: found } = await inFolder({ "package.json": packageOf({ dependencies: { vitest: "5" }, scripts: { lint: [...odd, ...names].join(" ") } }), ...Object.fromEntries([...odd, ...names].map((name) => [name, ""])) });
    expect(found?.locked).toEqual(names.slice(0, 100));
  });
  it("come from a few configuration files of a small size together, however many there are", async () => {
    const read: string[] = [], names = Array.from({ length: 400 }, (_, index) => `vitest.config.${index}`);
    const proposeWith = (text: string) => propose({ list: ["package.json", "src/setup.ts", ...names], read: async (path) => {
      read.push(path);
      return path === "package.json" ? packageOf({ devDependencies: { vitest: "5" } }) : text;
    } });
    expect((await proposeWith('"./src/setup.ts"')).settings?.locked).toEqual(["src/setup.ts"]);
    expect(read.length).toBeLessThanOrEqual(6);
    read.length = 0;
    await proposeWith("a ".repeat(500_000));
    expect(read).toHaveLength(2);
  });
});

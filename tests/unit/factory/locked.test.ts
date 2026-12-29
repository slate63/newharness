import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { describe, expect, it } from "vitest";
import { keysIn } from "../../../packages/core/src/factory/keys.ts";
import { refusalAt } from "../../../packages/core/src/factory/lock-hook.ts";
import { alwaysLocked, isLocked, isTest, matching, packageFiles } from "../../../packages/core/src/factory/patterns.ts";
import { propose } from "../../../packages/core/src/factory/propose.ts";
import type { StoredOrder } from "../../../packages/core/src/factory/store.ts";
import { filesProblem } from "../../../packages/core/src/helpers/scope.ts";
import { Snapshots } from "../../../packages/core/src/snapshots/snapshots.ts";
import { LineSettings, OrderState } from "../../../packages/protocol/src/index.ts";

const settings: LineSettings = {
  checks: [], tests: { all: "x {report}", one: "x {file} {report}", minutes: 1 }, testFiles: ["**/*.test.ts"], locked: ["scripts/Run.ts"],
  limits: { files: 10, lines: 300, minutes: 60, turns: 100, hours: 4 }, models: { brief: null, work: null },
};

describe("a file", () => {
  it.each([
    "package.json", "packages/a/package.json", "a/b/vitest.config.ts", ".github/workflows/x.yml", "src/a.test.ts", "src/A.TEST.ts", "makefile", "tests/setup.ts", "a/fixtures/b/c.json", "src/__snapshots__/a.snap", ".env", ".env.local", "requirements-dev.txt",
    "pytest.toml", "a/.pytest.toml", ".pytest.ini", "pytest/__init__.py", "karma.conf.js", "a/karma.conf.cjs", "jest.setup.ts", "a/jest.setup.js", "src/setupTests.ts", "src/__mocks__/fs.js",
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

describe("a call that changes a file of a work order", () => {
  const base = ["src/a.ts", "src/old.test.ts", "package.json"];
  /** What is said to a call in this state. Whether a path is in the base is asked with the path as it is stored. */
  const said = (state: OrderState, name: string, args: object, its: Partial<StoredOrder> = {}) =>
    refusalAt({ state, settings, test: "src/new.test.ts", released: [], ...its } as StoredOrder, { name, args }, (path) => base.includes(path));
  const onlyTest = "In this step you may only write one new test file, such as **/*.test.ts. Nothing else may change.";
  const locked = (path: string) => `${path} is locked for this work. Repair the code instead. If the repair cannot be made without it, end your answer with the line: NEEDS LOCKED FILE: ${path}`;

  it.each(["src/new.test.ts", "/workspace/src/new.test.ts", "./src/x/../new.test.ts", "~/new.test.ts"])("may write the new test %s while the bug is shown", (path) => {
    expect([said("reproduce", "write", { path, content: "x" }), said("reproduce", "edit", { path })]).toEqual([undefined, undefined]);
  });
  it.each<[string, string, object]>([
    ["an old test", "edit", { path: "src/old.test.ts" }], ["an old test by another path", "write", { path: "/workspace/src/./old.test.ts", delete: true }], ["code", "edit", { path: "src/a.ts" }], ["new code", "write", { path: "src/b.ts", content: "x" }],
    ["code that becomes a test", "write", { path: "src/a.ts", move_to: "src/new.test.ts" }], ["a test that becomes an old one", "write", { path: "src/new.test.ts", move_to: "src/old.test.ts" }],
    ["a test somewhere else", "write", { path: "/tmp/new.test.ts" }], ["a path above the workspace", "write", { path: "../new.test.ts" }], ["a path that nobody can judge", "write", { path: "src\\new.test.ts" }],
  ])("may not change %s meanwhile", (_, name, args) => { expect(said("reproduce", name, args)).toBe(onlyTest); });

  it("may not give the new test a name that a command could read as something else", () => {
    for (const path of ["src/[id].test.ts", "-r.test.ts", "[id]/a.test.ts"]) expect(said("reproduce", "write", { path, content: "x" })).toContain('use only letters, digits and ". _ - @ ~ , = &"');
    expect(said("reproduce", "write", { path: "packages/@scope/a.test.ts", content: "x" })).toBeUndefined();
  });
  it("may change the code while it is repaired, and what the person released", () => {
    expect(said("repair", "edit", { path: "src/a.ts" })).toBeUndefined();
    expect(said("repair", "write", { path: "src/a.ts", move_to: "src/b.ts" })).toBeUndefined();
    for (const path of ["package.json", "/workspace/package.json", "./package.json"]) expect(said("repair", "edit", { path }, { released: ["package.json"] })).toBeUndefined();
  });
  it.each<[string, object, string]>([
    ["package.json", { path: "package.json" }, "package.json"], ["it by its whole path", { path: "/workspace/package.json" }, "package.json"], ["it by a longer path", { path: "./src/../package.json" }, "package.json"], ["it in other letters", { path: "Package.JSON" }, "Package.JSON"],
    ["the test of the order", { path: "src/new.test.ts" }, "src/new.test.ts"], ["a new name that is a test", { path: "src/a.ts", move_to: "src/a.test.ts" }, "src/a.test.ts"], ["a path that nobody can judge", { path: "src\\a.ts" }, "src\\a.ts"], ["a path above the workspace", { path: "../a.ts" }, "/a.ts"],
  ])("may not change %s while the code is repaired", (_, args, path) => { expect(said("repair", "write", args)).toBe(locked(path)); });
  it("may never change the test that shows the bug, not even when it was released or in other letters", () => {
    const its = { released: ["src/new.test.ts", "src/New.test.ts"] };
    for (const path of its.released) expect(said("repair", "edit", { path }, its)).toBe(locked(path));
  });
  it("is refused as long as nobody knows the settings", () => {
    expect(said("reproduce", "write", { path: "src/new.test.ts" }, { settings: null })).toBe("In this step you may only write one new test file. Nothing else may change.");
    expect(said("repair", "edit", { path: "src/a.ts" }, { settings: null })).toBe(locked("src/a.ts"));
  });
  it("is refused in no other state, and other tools are not looked at", () => {
    const refusing = OrderState.options.filter((state) => said(state, "edit", { path: "package.json" }) !== undefined);
    expect(refusing).toEqual(["reproduce", "repair"]);
    expect(["read", "search", "run", "delegate"].filter((name) => said("repair", name, { path: "package.json" }) ?? said("reproduce", name, { path: "package.json" }))).toEqual([]);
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

describe("the names of the files of a workspace", () => {
  it("are told by the rules of git alone, and not by lists that only a search obeys", async () => {
    const top = mkdtempSync(join(tmpdir(), "nh-names-")), folder = join(top, "files");
    const files = { ".gitignore": ".env\ncerts/\n", ".ignore": "package.json\nprod.pem\n", ".rgignore": "*.test.mjs\nsrc/deep/\n", "package.json": "{}", "prod.pem": "x", "src/a.test.mjs": "", "src/deep/b.key": "x", ".env": "x", "certs/c.pem": "x" };
    try {
      for (const [path, text] of Object.entries(files)) { mkdirSync(dirname(join(folder, path)), { recursive: true }); writeFileSync(join(folder, path), text); }
      const names = (most: number) => new Snapshots(join(top, "store")).of("w", folder).names({ files: most, ignored: most });
      expect(await names(100)).toEqual({ files: [".gitignore", ".ignore", ".rgignore", "package.json", "prod.pem", "src/a.test.mjs", "src/deep/b.key"], ignored: [".env", "certs/"], closed: [] });
      expect((await names(1)).files).toEqual([".gitignore"]);
    } finally { rmSync(top, { recursive: true, force: true }); }
  });
});

describe("the files that may hold a key", () => {
  const folders: Record<string, string[]> = { certs: ["prod.pem", "old/", "readme.md"], "certs/old": ["a.key", "node_modules/"], build: ["out/"], "build/out": ["a.js"] };
  const list = async (path: string) => {
    const names = folders[path];
    if (!names) throw new Error(`${path} was opened.`);
    return names.map((name) => ({ name: name.replace(/\/$/, ""), kind: name.endsWith("/") ? "folder" as const : "file" as const }));
  };
  it("are found inside folders that git ignores too, but not in packages", async () => {
    expect(await keysIn({ tracked: ["src/a.ts", "src/test.pem"], ignored: [".env", "certs/", "node_modules/", "api/.venv/"], list })).toEqual({ keys: [".env", "certs/old/a.key", "certs/prod.pem", "src/test.pem"], unseen: [], whole: true });
    expect(await keysIn({ tracked: ["src/a.ts"], ignored: ["build/"], list })).toEqual({ keys: [], unseen: [], whole: true });
  });
  it("are not said to be all when a folder could not be read or there was too much", async () => {
    expect(await keysIn({ tracked: [], ignored: ["closed/", "certs/"], list })).toEqual({ keys: ["certs/old/a.key", "certs/prod.pem"], unseen: ["closed/"], whole: false });
    // Every folder is begun before one of them is looked through to its end.
    expect(await keysIn({ tracked: [], ignored: ["build/", "certs/"], list }, { names: 4 })).toEqual({ keys: ["certs/prod.pem"], unseen: ["build/", "certs/"], whole: false });
    expect(await keysIn({ tracked: [], ignored: ["a.pem", "b.pem", "c.pem"], list }, { ignored: 2 })).toEqual({ keys: ["a.pem", "b.pem"], unseen: [], whole: false });
    expect(await keysIn({ tracked: ["a.pem", "b.pem"], ignored: [], list }, { keys: 1 })).toEqual({ keys: ["a.pem"], unseen: [], whole: false });
  });
});

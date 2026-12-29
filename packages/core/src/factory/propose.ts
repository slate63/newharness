import type { LineSettings } from "@newharness/protocol";
import { UserError } from "../errors.ts";
import { filesProblem } from "../helpers/scope.ts";
import type { Services } from "../server/services.ts";
import { snapshotsOf } from "../snapshots/service.ts";
import type { Names } from "../snapshots/snapshots.ts";
import { sha256 } from "../storage/ids.ts";
import type { UserSpace } from "../users/space.ts";
import { mostIgnored } from "./keys.ts";
import { isLocked, isPackageFile, matches, matching } from "./patterns.ts";

/** The files of a workspace that git does not ignore, sorted. `read` gives null for one that is not there or that cannot be read as a small text. */
type Files = { list: string[]; read(path: string): Promise<string | null> };
/** `configs` match the files that configure the runner. `part` cuts out what counts of one. */
type Runner = { all: string; testFiles: string[]; configs: string[]; part?: (text: string) => string };

const vitest: Runner = { all: "npx vitest run --reporter=junit --outputFile={report}", testFiles: ["**/*.{test,spec}.{js,mjs,cjs,jsx,ts,mts,cts,tsx}"], configs: ["vitest.config.*", "vite.config.*"] };
/** Each says that pytest is used, also when it is empty. */
const pytestOwn = ["pytest.toml", ".pytest.toml", "pytest.ini", ".pytest.ini"];
const pytest: Runner = {
  all: "python3 -m pytest --junitxml={report}", testFiles: ["**/test_*.py", "**/*_test.py"], configs: [...pytestOwn, "pyproject.toml"],
  // The other tables of a project's file name its readme and the like.
  part: (text) => (/^\[pytest\]/m.test(text) ? text : text.split(/^(?=\[)/m).filter((table) => table.startsWith("[tool.pytest")).join("")),
};
const node: Runner = {
  all: "node --test --test-reporter=junit --test-reporter-destination={report}", configs: [],
  testFiles: ["**/*{.,-,_}test.{js,mjs,cjs,ts,mts,cts}", "**/test-*.{js,mjs,cjs,ts,mts,cts}", "**/test.{js,mjs,cjs,ts,mts,cts}"],
};

const limits: LineSettings["limits"] = { files: 10, lines: 300, minutes: 60, turns: 100, hours: 4 };
const minutes = 10;
const mostLocked = 100;

const longestListMs = 20_000;
const mostFiles = 100_000;
const largestFile = 256 * 1024;
/** So many configuration files are read, and no other one after so many characters. */
const mostConfigs = 5;
const mostConfigText = 256 * 1024;

const at = (path: string): string => `/workspace/${path}`;
/** By the rules of git alone. Fails when they are too many to list them all, when that takes too long, or when nobody can say what is in a folder. */
async function namesIn(services: Services, space: UserSpace, workspaceId: string): Promise<Names> {
  const signal = AbortSignal.timeout(longestListMs);
  const names = await snapshotsOf(services).of(space).of(workspaceId, services.workspaceManager.folder(space, workspaceId)).names({ files: mostFiles + 1, ignored: mostIgnored + 1 }, signal)
    .catch((error: unknown) => { throw signal.aborted ? new UserError("unavailable", "It took too long to look through the files of this workspace.") : error; });
  if (names.files.length > mostFiles) throw new UserError("unavailable", "This workspace has too many files to look through.");
  // No copy can be made of it either.
  if (names.closed[0] !== undefined) throw new UserError("unavailable", `${names.closed[0] || "The workspace"} cannot be read.`);
  return names;
}
/** `ignored`: what git ignores, each folder with a slash at its end, and one more than are looked at when there are more. */
export async function filesOf(services: Services, space: UserSpace, workspaceId: string): Promise<Files & { ignored: string[] }> {
  const files = services.workspaceManager.files(space, workspaceId), { files: list, ignored } = await namesIn(services, space, workspaceId);
  return { list, ignored, read: async (path) => {
    try { return (await files.readBytes(at(path), largestFile)).toString("utf8"); } catch (error) { if (error instanceof UserError) return null; throw error; }
  } };
}
/** Over the path and the content of each package file, to see whether others have to be installed. */
export async function packagesHash(services: Services, space: UserSpace, workspaceId: string): Promise<string> {
  const files = services.workspaceManager.files(space, workspaceId), { files: list } = await namesIn(services, space, workspaceId);
  const found: [string, string | null][] = [];
  for (const path of (await matching(list, isPackageFile)).toSorted()) found.push([path, await files.hash(at(path))]);
  return sha256(JSON.stringify(found));
}

/** What may be a path in commands or configurations, without its quotes and the like. One after the other, because a hostile text can hold very many. */
function* wordsOf(texts: readonly string[]): Generator<string> {
  for (const text of texts) for (const [word] of text.matchAll(/[^\s"'`=;&|()<>,[\]]+/g)) yield word.replace(/^(?:\.\/)+/, "");
}
const isObject = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);
/** The texts of one part of a `package.json`, which anybody can have written. */
function textsIn(content: unknown, name: string): Map<string, string> {
  const part = isObject(content) ? content[name] : undefined;
  return new Map(isObject(part) ? Object.entries(part).filter((entry): entry is [string, string] => typeof entry[1] === "string") : []);
}
function parsed(text: string | null): unknown { try { return JSON.parse(text ?? "null"); } catch { return null; } }

/** Commands and patterns that fit a workspace, for a person to look at. Knows Vitest, pytest and Node's own runner. */
export async function propose({ list, read }: Files): Promise<{ settings: LineSettings | null; problem: string }> {
  const there = new Set(list), open = async (path: string) => (there.has(path) ? read(path) : null);
  const content = parsed(await open("package.json")), scripts = textsIn(content, "scripts");
  const words = new Set(await matching(wordsOf([scripts.get("test") ?? ""]), (word) => ["vitest", "node", "--test"].includes(word)));
  const runner = ["dependencies", "devDependencies"].some((name) => textsIn(content, name).has("vitest")) || words.has("vitest") ? vitest
    : words.has("node") && words.has("--test") ? node
    : pytestOwn.some((name) => there.has(name)) || /\bpytest\b/.test((await open("pyproject.toml")) ?? "") ? pytest : undefined;
  if (!runner) return { settings: null, problem: "Name a command that writes a JUnit report." };

  const checks = ["typecheck", "lint"].filter((name) => scripts.get(name)?.trim());
  const texts = ["test", ...checks].map((name) => scripts.get(name) ?? "");
  let room = mostConfigText;
  for (const path of await matching(list, (each) => !each.includes("/") && matches(runner.configs, each), mostConfigs)) {
    if (room <= 0) break;
    const text = (await open(path)) ?? "";
    room -= text.length;
    texts.push(runner.part?.(text) ?? text);
  }
  const settings: LineSettings = {
    checks: checks.map((name) => ({ name, command: `npm run ${name}`, minutes })), tests: { all: runner.all, one: `${runner.all} {file}`, minutes },
    testFiles: runner.testFiles, locked: [], limits: { ...limits }, models: { brief: null, work: null },
  };
  const named = new Set<string>();
  // One that is locked in any case is not named again, and a name with a star would be read as a pattern.
  const isNew = (path: string) => there.has(path) && !named.has(path) && !/[*?{}]/.test(path) && !filesProblem([path]) && !isLocked(settings, [], path);
  settings.locked = await matching(wordsOf(texts), (path) => isNew(path) && Boolean(named.add(path)), mostLocked);
  return { settings, problem: "" };
}

import { setImmediate } from "node:timers/promises";
import type { LineSettings } from "@newharness/protocol";
import { countOf, mayWrite } from "../helpers/scope.ts";

const anywhere = (names: readonly string[]): string[] => names.map((name) => `**/${name}`);

/** What says which packages are installed, and how. */
export const packageFiles: readonly string[] = anywhere([
  "package.json", "package-lock.json", "pnpm-lock.yaml", "pnpm-workspace.yaml", "yarn.lock", "bun.lock", "bun.lockb",
  "requirements*.txt", "pyproject.toml", "poetry.lock", "uv.lock", "Pipfile", "Pipfile.lock", "setup.py", "setup.cfg",
]);
/** What decides how a repair is judged, in every line. */
export const alwaysLocked: readonly string[] = [
  ...packageFiles,
  ...anywhere([
    "vitest.*", "vite.config.*", "jest.config.*", "playwright.config.*", "pytest.ini", "conftest.py", "tox.ini", "noxfile.py", "tsconfig*.json", "biome.json*", "eslint.config.*", ".eslintrc*", ".prettierrc*",
    "ruff.toml", ".ruff.toml", "mypy.ini", "Makefile", "GNUmakefile", ".mocharc*", "babel.config.*", ".babelrc*", ".swcrc", "jsconfig.json", "deno.json*", "bunfig.toml", ".flake8", ".pylintrc", "pyrightconfig.json",
    "karma.conf.*", "jest.setup.*", "setupTests.*", "__mocks__/**", "sitecustomize.py", "usercustomize.py", "pytest.py", "turbo.json", "nx.json", ".env*", ".npmrc", "__snapshots__/**",
    // pytest reads the files before `pytest.ini`, also when they are empty. The folder would be run in its place.
    "pytest.toml", ".pytest.toml", ".pytest.ini", "pytest/**",
    // Whole folders, because a helper or a fixture there can switch a test off.
    "tests/**", "test/**", "__tests__/**", "fixtures/**",
    "AGENTS.md", "CLAUDE.md", ".gitignore", ".gitattributes",
  ]),
  ".github/**", ".gitlab/**", ".gitlab-ci.yml", ".forgejo/**", ".gitea/**",
];

/** Each list in small letters, made once, because many paths are compared with the same one. */
const lowered = new WeakMap<readonly string[], readonly string[]>();
/** Capital letters make no difference: `makefile` and `Makefile` do the same. */
export function matches(patterns: readonly string[], path: string): boolean {
  const small = lowered.get(patterns) ?? patterns.map((pattern) => pattern.toLowerCase());
  lowered.set(patterns, small);
  return mayWrite(small, path.toLowerCase());
}

/** Asked for the last part of a path first, which leaves few. */
export const isPackageFile = (path: string): boolean => matches(packageFiles, path.slice(path.lastIndexOf("/") + 1)) && matches(packageFiles, path);

const mostPatterns = 300, mostFolderStars = 5;
/** Why these patterns of a line would take too long to compare, or undefined. */
export function countProblem({ testFiles, locked }: LineSettings): string | undefined {
  const deep = [...testFiles, ...locked].find((pattern) => pattern.split("**").length - 1 > mostFolderStars);
  if (deep !== undefined) return `A pattern can have ** at most ${mostFolderStars} times. "${deep}" has more.`;
  const count = countOf([...testFiles, ...locked]);
  return count > mostPatterns ? `The patterns stand for ${count} different ones when each choice in braces is counted, and the most is ${mostPatterns}. Use fewer choices.` : undefined;
}

/** So long the server does nothing else while a list is looked through. */
const longestStretchMs = 10;
/** Those of a long list that `isWanted` says yes to, at most `most`. Other work of the server runs in between. */
export async function matching(list: Iterable<string>, isWanted: (text: string) => boolean, most = Infinity): Promise<string[]> {
  const found: string[] = [];
  let since = performance.now();
  for (const text of list) {
    if (isWanted(text) && found.push(text) >= most) break;
    if (performance.now() - since > longestStretchMs) { await setImmediate(); since = performance.now(); }
  }
  return found;
}

const plainMarks = ". _ - @ ~ , = &";
type Reads = { marks: string; hasPatterns: boolean };
/** How the command for one test file reads its path. Of a command that nobody knows, only the marks that mean nothing in any pattern are safe. */
function readsOf(one: string): Reads {
  // It cuts the path at the first `[`, and some versions then run the whole folder above.
  if (/\bpytest\b/.test(one)) return { marks: `${plainMarks} ( ) $ +`, hasPatterns: false };
  const hasPatterns = /\b(?:node|tsx)\b/.test(one) && /\s--test(?!\S)/.test(one);
  // Without that option Jest reads a regular expression. Vitest looks for the text as it is.
  return { marks: hasPatterns || /\bvitest\b|\s--runTestsByPath(?!\S)/.test(one) ? `${plainMarks} [ ] ( ) $ +` : plainMarks, hasPatterns };
}
/** The path as this command has to be given it to run exactly this file. Node reads it as a pattern, in which a backslash does not help before every mark. */
export const pathFor = (one: string, path: string): string => (readsOf(one).hasPatterns ? path.replace(/[[(]/g, "[$&]") : path);

/** The rule for the path of a new test, in words. */
export const namesFor = (one: string): string => {
  const { marks } = readsOf(one), why = marks.includes("[") ? "" : ", because the command for one test file could read others as a pattern";
  return `In the folders of the path of the new test file, use only letters, digits and "${marks}"${why}. In its own name, use only "a" to "z", digits, "-", "_" and ".". Do not begin the path with "-", "~" or "@".`;
};
/**
 * Why a new test cannot lie at this path, or undefined. The command has to run exactly this file, and later prompts tell the path too, where the name
 * of a folder could be a sentence or a mark of ours. In front, a dash would be an option, `@` a file of arguments, and `~` the workspace.
 */
export function nameProblem({ tests: { one } }: Pick<LineSettings, "tests">, path: string): string | undefined {
  const { marks } = readsOf(one), folders = path.split("/"), name = folders.pop() ?? "";
  // Letters with their accents. Some that count as letters cannot be seen.
  const isPlain = (folder: string) => folder !== "" && !/\p{Default_Ignorable_Code_Point}/u.test(folder) && [...folder].every((each) => /[\p{L}\p{M}\d]/u.test(each) || (each !== " " && marks.includes(each)));
  return !/^[-~@]/.test(path) && /^[\w.-]+$/.test(name) && folders.every(isPlain) ? undefined : namesFor(one);
}

export const isTest = ({ testFiles }: LineSettings, path: string): boolean => matches(testFiles, path);
/** Whether an order must leave this file as it is. `released`: the paths that the person let it change. */
export function isLocked(settings: LineSettings, released: readonly string[], path: string): boolean {
  // Nobody can tell which file such a path means, for example one with a backslash.
  if (!mayWrite(null, path)) return true;
  return !released.includes(path) && (matches(alwaysLocked, path) || isTest(settings, path) || matches(settings.locked, path));
}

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

/**
 * Node reads other marks in the path of a test file, such as brackets, as a pattern, and one that begins with a dash would be an option of the command.
 * The path is told in later prompts too, where the name of a folder could be a sentence.
 */
export const hasPlainName = (path: string): boolean => /^(?!-)[\w.-]+(?:\/[\w.-]+)*$/.test(path);
export const plainNames = 'Use only letters, digits, "-", "_" and "." in every part of the path of the new test file, and do not begin it with "-".';

export const isTest = ({ testFiles }: LineSettings, path: string): boolean => matches(testFiles, path);
/** Whether an order must leave this file as it is. `released`: the paths that the person let it change. */
export function isLocked(settings: LineSettings, released: readonly string[], path: string): boolean {
  // Nobody can tell which file such a path means, for example one with a backslash.
  if (!mayWrite(null, path)) return true;
  return !released.includes(path) && (matches(alwaysLocked, path) || isTest(settings, path) || matches(settings.locked, path));
}

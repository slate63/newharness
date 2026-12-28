import type { LineSettings } from "@newharness/protocol";
import { mayWrite } from "../helpers/scope.ts";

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
    "sitecustomize.py", "usercustomize.py", "pytest.py", "turbo.json", "nx.json", ".env*", ".npmrc", "__snapshots__/**",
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

export const isTest = ({ testFiles }: LineSettings, path: string): boolean => matches(testFiles, path);
/** Whether an order must leave this file as it is. `released`: the paths that the person let it change. */
export function isLocked(settings: LineSettings, released: readonly string[], path: string): boolean {
  // Nobody can tell which file such a path means, for example one with a backslash.
  if (!mayWrite(null, path)) return true;
  return !released.includes(path) && (matches(alwaysLocked, path) || isTest(settings, path) || matches(settings.locked, path));
}

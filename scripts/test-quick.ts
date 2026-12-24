/**
 * `pnpm test:quick`: the unit tests that what was changed since the last quick run can reach, and those that failed then. `--watch` runs them again on every save.
 * The slow files of `tests/groups.ts` are left out unless they were changed themselves. `pnpm test` runs everything.
 */
import { spawnSync } from "node:child_process";
import { closeSync, fstatSync, futimesSync, globSync, mkdirSync, openSync, statSync } from "node:fs";
import { dirname } from "node:path";
import { slow } from "../tests/groups.ts";

/** The slow files that were not changed. */
export const leftOut = (slowFiles: string[], changedSince: (file: string) => boolean): string[] => slowFiles.filter((file) => !changedSince(file));

/** Of the changed files, those the runner cannot follow to the tests that use them: they are read from the disk, not imported. */
export const unseen = (changed: string[]): string[] =>
  changed.filter((file) => file.endsWith(".json") || (/^(tests\/fixtures|skills)\//.test(file) && !/\.tsx?$/.test(file)));

export const runnerArguments = (left: string[], watch: boolean): string[] => [watch ? "watch" : "run", "--sinceLastRun", ...left.flatMap((file) => ["--exclude", file])];

const stamp = "node_modules/.vite/vitest/quick-stamp";

function main(given: string[]): number {
  const watch = given.includes("--watch"), began = new Date();
  let last: number | undefined;
  try { const file = openSync(stamp, "r"); try { last = fstatSync(file).mtimeMs; } finally { closeSync(file); } } catch { /* the first quick run */ }
  const changedSince = (file: string) => { try { return last !== undefined && statSync(file).mtimeMs > last; } catch { return false; } };
  if (last === undefined) console.log("First quick run: everything but the slow files runs once, which takes several minutes.");
  const left = leftOut(slow, changedSince);
  const read = unseen(globSync(["tests/fixtures/**", "skills/**", "**/*.json"], { exclude: ["**/node_modules/**", "**/dist/**", "test-results/**"] }).filter(changedSince));
  const { status } = spawnSync(process.execPath, ["node_modules/vitest/vitest.mjs", ...runnerArguments(left, watch), ...given.filter((argument) => argument !== "--watch")], { stdio: "inherit" });
  if (watch) return status ?? 1;
  if (status === 0) {
    mkdirSync(dirname(stamp), { recursive: true });
    // What is changed while the tests run belongs to the next run. One open file for both steps, so that nothing can come between them.
    const file = openSync(stamp, "w");
    try { futimesSync(file, began, began); } finally { closeSync(file); }
  }
  if (left.length) console.log(`Left out ${left.length} slow file${left.length === 1 ? "" : "s"}. pnpm test runs them.`);
  if (read.length) console.log(`Changed, and read by tests from the disk: ${read.slice(0, 5).join(", ")}${read.length > 5 ? ` and ${read.length - 5} more` : ""}. The quick run cannot tell which tests use them. pnpm test can.`);
  return status ?? 1;
}

if (import.meta.main) process.exit(main(process.argv.slice(2)));

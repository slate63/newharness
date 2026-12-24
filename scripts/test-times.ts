/**
 * `pnpm test:times <report.json> [<earlier-report.json>] [--partial]`: reads what `pnpm test --reporter=json --outputFile=<file>` wrote.
 * Prints the time, the counts and the 25 slowest files. With an earlier report it prints every file whose time or number of tests differs,
 * and fails when a file has fewer passing tests than before, or is gone: a test may get faster, it may not check less.
 * `--partial` says the newer report is of some groups only, so the files it lacks are not counted as gone.
 */
import { readFileSync } from "node:fs";

export interface Report { startTime: number; numTotalTests: number; numFailedTests: number; testResults: { name: string; startTime: number; endTime: number; assertionResults: { status: string }[] }[] }
export interface FileTime { seconds: number; tests: number }

/**
 * Each test file's time and its number of tests that passed, by its path from the repository's root, so that reports made in different
 * folders can be compared. A skipped or failing test did not check anything.
 */
export function timesOf(report: Report): Map<string, FileTime> {
  const inRepository = /^.*\/(?=(?:(?:packages|apps)\/[^/]+\/(?:src|tests)\/|tests\/unit\/|scripts\/[^/]+$))/;
  return new Map(report.testResults.map((result) => [result.name.replace(inRepository, ""), {
    seconds: (result.endTime - result.startTime) / 1000, tests: result.assertionResults.filter(({ status }) => status === "passed").length,
  }]));
}

/** The files that check less than before: fewer passing tests, or gone. */
export function fewerTests(before: Map<string, FileTime>, now: Map<string, FileTime>, partial: boolean): string[] {
  return [...before].filter(([name, was]) => { const is = now.get(name); return is ? is.tests < was.tests : !partial; }).map(([name]) => name);
}

function main(given: string[]): number {
  const partial = given.includes("--partial"), [path, earlierPath] = given.filter((argument) => argument !== "--partial");
  if (!path) { console.error("pnpm test:times <report.json> [<earlier-report.json>] [--partial]"); return 2; }
  const read = (file: string) => {
    const report = JSON.parse(readFileSync(file, "utf8")) as Report;
    return { report, files: timesOf(report), wall: (Math.max(...report.testResults.map((result) => result.endTime)) - report.startTime) / 1000 };
  };
  const seconds = (value: number) => `${value.toFixed(1).padStart(7)} s`, minutes = (value: number) => `${Math.floor(value / 60)} min ${Math.round(value % 60)} s`;
  const now = read(path);
  console.log(`${minutes(now.wall)}, ${now.files.size} files, ${now.report.numTotalTests} tests, ${now.report.numFailedTests} failed`);
  console.log("\nThe slowest files:");
  for (const [name, file] of [...now.files].toSorted((a, b) => b[1].seconds - a[1].seconds).slice(0, 25)) console.log(`${seconds(file.seconds)} ${String(file.tests).padStart(5)} tests  ${name}`);
  if (!earlierPath) return 0;

  const before = read(earlierPath);
  console.log(`\nAgainst ${earlierPath} (${minutes(before.wall)}, ${before.report.numTotalTests} tests):`);
  for (const [name, is] of [...now.files].toSorted(([a], [b]) => a.localeCompare(b))) {
    const was = before.files.get(name);
    if (!was) { console.log(`${" ".repeat(9)} -> ${seconds(is.seconds)}  ${name}  NEW FILE, ${is.tests} tests`); continue; }
    const testsChanged = was.tests !== is.tests;
    if (!testsChanged && Math.abs(was.seconds - is.seconds) < Math.max(1, was.seconds * 0.1)) continue;
    console.log(`${seconds(was.seconds)} -> ${seconds(is.seconds)}  ${name}${testsChanged ? `  TESTS CHANGED: ${was.tests} -> ${is.tests}` : ""}`);
  }
  const fewer = fewerTests(before.files, now.files, partial);
  for (const name of fewer) if (!now.files.has(name)) console.log(`GONE: ${name}`);
  if (fewer.length) { console.error(`\n${fewer.length} file${fewer.length === 1 ? " has" : "s have"} fewer passing tests than before, or ${fewer.length === 1 ? "is" : "are"} gone.`); return 1; }
  return 0;
}

if (import.meta.main) process.exit(main(process.argv.slice(2)));

/**
 * `pnpm test:times <report.json> [<earlier-report.json>]`: reads what `pnpm test --reporter=json --outputFile=<file>` wrote.
 * Prints the time, the counts and the 25 slowest files. With an earlier report it prints every file whose time or number of tests differs,
 * and fails when a file has fewer tests than before: a test may get faster, it may not check less.
 */
import { readFileSync } from "node:fs";

interface Report { startTime: number; numTotalTests: number; numFailedTests: number; testResults: { name: string; startTime: number; endTime: number; assertionResults: unknown[] }[] }
interface FileTime { seconds: number; tests: number }

function read(path: string) {
  const report = JSON.parse(readFileSync(path, "utf8")) as Report;
  const files = new Map<string, FileTime>();
  // Reports made in different folders are compared by the path from the repository's root.
  for (const result of report.testResults) files.set(result.name.replace(/^.*?\/(?=(packages|apps|scripts|tests)\/)/, ""), { seconds: (result.endTime - result.startTime) / 1000, tests: result.assertionResults.length });
  const wall = (Math.max(...report.testResults.map((result) => result.endTime)) - report.startTime) / 1000;
  return { report, files, wall };
}

const [path, earlierPath] = process.argv.slice(2);
if (!path) { console.error("pnpm test:times <report.json> [<earlier-report.json>]"); process.exit(2); }
const now = read(path);
const seconds = (value: number) => `${value.toFixed(1).padStart(7)} s`;
console.log(`${Math.floor(now.wall / 60)} min ${Math.round(now.wall % 60)} s, ${now.files.size} files, ${now.report.numTotalTests} tests, ${now.report.numFailedTests} failed`);
console.log("\nThe slowest files:");
for (const [name, file] of [...now.files].toSorted((a, b) => b[1].seconds - a[1].seconds).slice(0, 25)) console.log(`${seconds(file.seconds)} ${String(file.tests).padStart(5)} tests  ${name}`);

if (earlierPath) {
  const before = read(earlierPath);
  let fewer = 0;
  console.log(`\nAgainst ${earlierPath} (${Math.floor(before.wall / 60)} min ${Math.round(before.wall % 60)} s, ${before.report.numTotalTests} tests):`);
  for (const name of [...new Set([...before.files.keys(), ...now.files.keys()])].toSorted()) {
    const was = before.files.get(name), is = now.files.get(name);
    if (!is) continue; // A report of one group has only that group's files.
    if (!was) { console.log(`${" ".repeat(9)} -> ${seconds(is.seconds)}  ${name}  NEW FILE, ${is.tests} tests`); continue; }
    const testsChanged = was.tests !== is.tests;
    if (!testsChanged && Math.abs(was.seconds - is.seconds) < Math.max(1, was.seconds * 0.1)) continue;
    if (is.tests < was.tests) fewer += 1;
    console.log(`${seconds(was.seconds)} -> ${seconds(is.seconds)}  ${name}${testsChanged ? `  TESTS CHANGED: ${was.tests} -> ${is.tests}` : ""}`);
  }
  const gone = [...before.files.keys()].filter((name) => !now.files.has(name));
  if (gone.length && now.files.size >= before.files.size) { fewer += gone.length; for (const name of gone) console.log(`GONE: ${name}`); }
  if (fewer) { console.error(`\n${fewer} file${fewer === 1 ? " has" : "s have"} fewer tests than before.`); process.exit(1); }
}

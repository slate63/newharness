/**
 * Reads the JSON reports of Vitest and Playwright.
 *
 *   node scripts/test-report.ts failures <report>...   only what failed and why, for the summary of a job and as annotations
 *   node scripts/test-report.ts times <report>...      the seconds of each slow file, for tests/times.json
 *   node scripts/test-report.ts slowest <report>...    the 20 slowest tests
 */
import { appendFileSync, existsSync, readFileSync } from "node:fs";
import { relative } from "node:path";
import { stripVTControlCharacters } from "node:util";

type Test = { file: string; name: string; ms: number; failed: boolean; message: string };
type VitestReport = { testResults: { name: string; status: string; message?: string; assertionResults: { fullName: string; status: string; duration?: number | null; failureMessages?: string[] | null }[] }[] };
type Suite = { title: string; file: string; suites?: Suite[]; specs?: { title: string; ok: boolean; tests: { results: { duration: number; errors: { message?: string }[] }[] }[] }[] };
type PlaywrightReport = { suites: Suite[]; errors: { message?: string }[] };

// The tests in the image lie in /app.
const place = (path: string) => relative(process.cwd(), path.replace(/^\/app\//, `${process.cwd()}/`));
function ofPlaywright({ suites, errors }: PlaywrightReport): Test[] {
  const inside = (suite: Suite, above: string): Test[] => [
    ...(suite.specs ?? []).map(({ title, ok, tests }) => {
      const results = tests.flatMap((test) => test.results);
      return { file: `tests/e2e/${suite.file}`, name: `${above}${title}`, ms: results.reduce((sum, { duration }) => sum + duration, 0), failed: !ok, message: results.flatMap((result) => result.errors).find(({ message }) => message)?.message ?? "" };
    }),
    ...(suite.suites ?? []).flatMap((each) => inside(each, `${above}${each.title} > `)),
  ];
  return [...suites.flatMap((suite) => inside(suite, "")), ...errors.map(({ message = "" }) => ({ file: "tests/e2e", name: "before the tests", ms: 0, failed: true, message }))];
}
const ofVitest = ({ testResults }: VitestReport): Test[] => testResults.flatMap(({ name, status, message = "", assertionResults }) => [
  ...assertionResults.map((test) => ({ file: place(name), name: test.fullName, ms: test.duration ?? 0, failed: test.status === "failed", message: test.failureMessages?.[0] ?? "" })),
  // A file that could not be read has no tests.
  ...(status === "failed" && !assertionResults.some((test) => test.status === "failed") ? [{ file: place(name), name: "the file itself", ms: 0, failed: true, message }] : []),
]);

/** The assertion without the way to it. */
const short = (message: string) => stripVTControlCharacters(message).split("\n").filter((line) => !/^\s+at /.test(line)).join("\n").trim().split("\n").slice(0, 12).join("\n").slice(0, 1500);
const escape = (text: string) => text.replaceAll("%", "%25").replaceAll("\r", "%0D").replaceAll("\n", "%0A");
const [what, ...paths] = process.argv.slice(2);
const there = paths.filter((path) => existsSync(path));
const tests = there.flatMap((path) => { const report = JSON.parse(readFileSync(path, "utf8")) as VitestReport | PlaywrightReport; return "testResults" in report ? ofVitest(report) : ofPlaywright(report); });

if (what === "failures") {
  const failed = tests.filter((test) => test.failed);
  const text = failed.length
    ? failed.map(({ file, name, message }) => `**${name}**\n\`${file}\`\n\n${short(message).split("\n").map((line) => `    ${line}`).join("\n")}\n`).join("\n")
    : there.length ? "No test failed. The log of this job says what did.\n" : "It ended before there was a report. The log of this job says why.\n";
  if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, text); else console.log(text);
  // The summary cannot be read with `gh`. These can: `gh run view <run>` lists them, without their titles.
  if (process.env.GITHUB_ACTIONS) for (const { file, name, message } of failed) console.log(`::error file=${file},title=${escape(name).replaceAll(",", "%2C").replaceAll(":", "%3A")}::${escape(`${name}\n${short(message)}`)}`);
} else if (what === "times") {
  const seconds: Record<string, number> = {};
  for (const { file, ms } of tests) seconds[file] = (seconds[file] ?? 0) + ms / 1000;
  console.log(JSON.stringify(Object.fromEntries(Object.entries(seconds).map(([file, each]) => [file, Math.round(each)] as const).filter(([, each]) => each >= 1).sort(([, a], [, b]) => b - a)), null, 2));
} else if (what === "slowest") {
  for (const { file, name, ms } of tests.toSorted((a, b) => b.ms - a.ms).slice(0, 20)) console.log(`${(ms / 1000).toFixed(1)} s\t${file}\t${name}`);
} else throw new Error("Say failures, times or slowest, and then the reports.");

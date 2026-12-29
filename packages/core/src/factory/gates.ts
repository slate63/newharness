import type { CheckResult, FileChange, LineSettings } from "@newharness/protocol";
import { firstOf, readable } from "../online/characters.ts";
import { sha256 } from "../storage/ids.ts";
import { refusalFor } from "../workspace/files.ts";
import { isLocked, isTest, nameProblem } from "./patterns.ts";
import type { TestReport } from "./report.ts";
import type { TestCount } from "./store.ts";

/** What differs from the base in a copy. `state`: the saved state of its files that was compared. `links`: those of the files that are links now or were links at the base. */
export type Changed = { state: string; files: FileChange[]; links: string[] };
/** Whether a step passed, by what programs say. `output` is for whoever tries again. `mark`: the same one twice is the same failure. */
export type Gate = { ok: true } | { ok: false; reason: string; output: string; mark: string };
/** What was run in one go: the checks, if any, and last the tests, whose report this is. */
export type Ran = { results: CheckResult[]; report: TestReport | null };

/** So many tests or files are named in a sentence. */
const mostNamed = 5;
/** So many failures are shown in full. */
const mostShown = 5;
/** So many tests can show one bug, and so long their names can be in all, because an order keeps them. */
const mostShowing = 100, longestShowing = 100_000;
/** So much of the end of an output tells one failure from another. Where a longer one was cut depends on what changes from run to run. */
const mostCompared = 8000;
/** Longer than any path and what stands before it. */
const longestRequest = 1100;
export function named(names: readonly string[]): string {
  const more = names.length - mostNamed;
  return names.slice(0, mostNamed).map((name) => firstOf(readable(name).replace(/\s+/g, " "), 200)).join(", ") + (more > 0 ? `, and ${more} more` : "");
}
/** A test as a person reads it. Some runners name no file. */
function titleOf(key: string): string { const [file, className, name] = key.split("\n"); return firstOf([file || className, name].filter(Boolean).join(" > "), 1000); }
/** What went wrong outside a test begins with a line that says where. */
const placeOf = (text: string): string => text.split("\n")[0] ?? "";
/** An output without what changes from run to run: times and other numbers, folders of its own below `/tmp`, and the order of what ran side by side. */
const steady = (output: string): string => output.replace(/\/tmp\/[^\s/:]+/g, "/tmp/").replace(/\d+(?:[.,:]\d+)*(?:\s?(?:ms|min|s|m|h)(?![a-z]))?/gi, "0").replace(/[^\S\n]+/g, " ").slice(-mostCompared).split("\n").toSorted().join("\n");
/** The mark is short, whatever failed, because an order keeps it. Its first line is the gate. */
const failed = (gate: string, reason: string, output: string, what: readonly string[]): Gate & { ok: false } =>
  ({ ok: false, reason, output, mark: what.length || output ? `${gate}\n${sha256(JSON.stringify([what.toSorted(), steady(output)]))}` : gate });

/** On unchanged code every test has to pass, whatever the exit code says. */
export function judged({ result, report }: { result: CheckResult; report: TestReport | null }): CheckResult {
  if (!report) return result;
  const wrong = [...report.failures.map(({ key }) => titleOf(key)), ...report.outside.map(placeOf)];
  const why = wrong.length ? `Failed: ${named(wrong)}.` : report.tests.length ? "" : "No test ran.";
  return why ? { ...result, ok: false, reason: [result.reason, why].filter(Boolean).join(" ") } : result;
}

/** Before any work everything has to pass. The exit code of the tests counts too, because some failures of Node, such as in an `after`, stand nowhere else. */
export function baselineGate({ results, report }: Ran): Gate {
  const wrong = results.map((result, index) => (index === results.length - 1 ? judged({ result, report }) : result)).filter(({ ok }) => !ok);
  const [first] = wrong;
  return first ? failed("baseline", `${first.name} failed before any work. ${first.reason}`.trim(), first.output, wrong.map(({ name }) => name)) : { ok: true };
}

/** The one file that a bug may be shown with, if nothing else changed. */
export function newTestIn(settings: LineSettings, { files, links }: Changed): { ok: true; test: string } | (Gate & { ok: false }) {
  const [file, ...others] = files, paths = files.map(({ path }) => path);
  if (!file || others.length || file.status !== "added" || !isTest(settings, file.path) || links.includes(file.path)) {
    return failed("new test", `Only one new test file may be added. Changed: ${named(paths) || "nothing"}.`, "", paths);
  }
  const problem = nameProblem(settings, file.path);
  return problem === undefined ? { ok: true, test: file.path } : failed("new test", problem, "", paths);
}

const failing = ({ tests }: TestReport): Set<string> => new Set(tests.filter((test) => test.failed > 0).map(({ key }) => key));
/** Why these tests failed. */
export const failuresOf = ({ failures }: TestReport, keys: ReadonlySet<string>): string =>
  failures.filter(({ key }) => keys.has(key)).slice(0, mostShown).map(({ key, text }) => `${titleOf(key)}\n${text}`).join("\n\n");

/** Without a report nobody knows how it went. */
const unread = ({ results }: Ran) => { const last = results.at(-1); return failed("report", last?.reason ?? "", last?.output ?? "", []); };
const sometimes = "The new test failed only sometimes.";

/** Whether the new test fails each time it runs alone. Only then is it worth running everything. `shown`: the tests that did. */
export function aloneGate(alone: [Ran, Ran]): { ok: true; shown: string[] } | (Gate & { ok: false }) {
  const reports: TestReport[] = [];
  for (const ran of alone) {
    if (!ran.report) return unread(ran);
    if (ran.report.outside.length) return failed("loading", "The test file could not be loaded.", ran.report.outside.slice(0, mostShown).join("\n\n"), ran.report.outside.map(placeOf));
    reports.push(ran.report);
  }
  const [first = new Set<string>(), second = new Set<string>()] = reports.map(failing), shown = [...first].filter((key) => second.has(key)), output = alone[1].results.at(-1)?.output ?? "";
  if (!first.size && !second.size) return failed("showing", "The new test did not fail.", output, []);
  if (shown.length > mostShowing || shown.reduce((sum, key) => sum + key.length, 0) > longestShowing) return failed("showing", `Too many tests show the bug. Use at most ${mostShowing}, with short names.`, "", shown);
  return shown.length ? { ok: true, shown } : failed("showing", sometimes, output, [...first, ...second]);
}

/** What was run may leave the files only as they were. `changed`: against the state before the runs. */
export function leftGate(who: "The new test" | "The checks", { files }: Pick<Changed, "files">): Gate {
  const paths = files.map(({ path }) => path);
  return paths.length ? failed("left", `${who} changed files${who === "The new test" ? " while it ran" : ""}: ${named(paths)}.`, "", paths) : { ok: true };
}

/** The same when nobody can tell what they left, because a folder cannot be read or it is too much. */
export const uncompared = (who: "The new test" | "The checks", why: string): Gate & { ok: false } => failed(notCompared, `${who} left files behind that cannot be compared. ${why}`, "", []);
export const notCompared = "not compared";
/** What the runs left behind counts first, and what they said themselves is told with it. */
export function andOf<T extends Gate>(left: Gate, own: T): T | (Gate & { ok: false }) {
  if (left.ok) return own;
  return own.ok ? left : { ...left, output: [own.reason, own.output].filter(Boolean).join("\n"), mark: `${left.mark}\n\n${own.mark}` };
}

/**
 * Whether one new test shows the bug: it fails each time, and everything else is as it was. `before`: how the tests went without it.
 *
 * All three runs of tests are expected to end with an error, so their exit codes say nothing here. What some runners tell in no other way stays unseen in
 * this step: in Node an `after` that fails, or a group that fails by itself. The gate of the repair sees it, because there everything has to end well.
 */
export function reproduceGate({ settings, changed, alone, all, before }: {
  settings: LineSettings; changed: Changed; alone: [Ran, Ran]; all: Ran; before: readonly TestCount[];
}): Gate & { test?: string; shown?: string[] } {
  const found = newTestIn(settings, changed);
  if (!found.ok) return found;
  const each = aloneGate(alone);
  if (!each.ok) return each;
  const { shown } = each;

  const checks = all.results.slice(0, -1).filter(({ ok }) => !ok);
  if (checks[0]) return failed("checks", `${checks[0].name} failed.`, checks[0].output, checks.map(({ name }) => name));
  if (!all.report) return unread(all);
  const passes = new Map(all.report.tests.map(({ key, passed }) => [key, passed])), fails = failing(all.report);
  const expected = new Set(shown), others = new Set([...fails].filter((key) => !expected.has(key)));
  for (const { key, passed } of before) if ((passes.get(key) ?? 0) < passed) others.add(key);
  const wrong = [...[...others].map(titleOf), ...all.report.outside.map(placeOf)].toSorted();
  if (wrong.length) return failed("others", `${wrong.length} other tests fail now.`, [named(wrong), failuresOf(all.report, others), ...all.report.outside.slice(0, mostShown)].filter(Boolean).join("\n\n"), wrong);
  // Otherwise the test could pass later without any repair.
  if (shown.some((key) => !fails.has(key))) return failed("showing", sometimes, all.results.at(-1)?.output ?? "", shown);
  return { ok: true, test: found.test, shown };
}

/** Before anything runs: only what the repair may change has changed. `test`: the new one, as it was when it showed the bug. `hashOf`: of a file now, or null when it is not among those that were compared. */
export function lockedGate({ settings, released, changed, test, hashOf }: {
  settings: LineSettings; released: readonly string[]; changed: Changed; test: { path: string; hash: string }; hashOf: (path: string) => string | null;
}): Gate {
  const wrong = changed.files.map(({ path }) => path).filter((path) => path !== test.path && (isLocked(settings, released, path) || refusalFor(path, "copy") !== undefined));
  // It has to be there, because a rule of git can leave it out of what is compared.
  if (hashOf(test.path) !== test.hash) wrong.push(test.path);
  const paths = [...new Set([...wrong, ...changed.links])];
  return paths.length ? failed("locked", `Locked files were changed: ${named(paths)}.`, "", paths) : { ok: true };
}

/** Something else than the new test has to have changed. Otherwise only what git ignores can have made it pass. */
export function repairedGate({ files }: Changed, test: string): Gate {
  return files.some(({ path }) => path !== test) ? { ok: true } : failed("nothing repaired", "Only the new test was changed, so nothing was repaired.", "", []);
}

/** What cannot be counted has no lines here, and is for `textGate`. */
export function sizeGate({ files: mostFiles, lines: mostLines }: Pick<LineSettings["limits"], "files" | "lines">, { files }: Changed): Gate {
  const lines = files.reduce((sum, { added, removed }) => sum + added + removed, 0);
  if (files.length <= mostFiles && lines <= mostLines) return { ok: true };
  return failed("size", `The repair changes ${files.length} files and ${lines} lines. The most is ${mostFiles} files and ${mostLines} lines.`, "", [...files.map(({ path }) => path), `${files.length} files`, `${lines} lines`]);
}

/** `paths`: files that are new or were text at the base, and whose changes nobody can count or show now. */
export const textGate = (paths: readonly string[]): Gate => (paths.length ? failed("text", `The changes to these files cannot be counted, because they are not text or larger than 1 MB: ${named(paths)}.`, "", paths) : { ok: true });

/** Everything ends well, the tests that showed the bug pass, and no other one passes less often than before. `shown`: their keys. */
export function repairGate({ ran, before, shown }: { ran: Ran; before: readonly TestCount[]; shown: readonly string[] }): Gate {
  const { results, report } = ran, tests = results.at(-1), checks = results.slice(0, -1).filter(({ ok }) => !ok);
  if (checks[0]) return failed("checks", `${checks[0].name} failed. ${checks[0].reason}`.trim(), checks[0].output, checks.map(({ name }) => name));
  if (!report) return unread(ran);
  const passes = new Map(report.tests.map(({ key, passed }) => [key, passed])), fails = failing(report);
  const still = new Set(shown.filter((key) => fails.has(key) || !passes.get(key))), others = new Set([...fails].filter((key) => !still.has(key)));
  for (const { key, passed } of before) if ((passes.get(key) ?? 0) < passed) others.add(key);
  const [own, wrong] = [[...still].map(titleOf), [...[...others].map(titleOf), ...report.outside.map(placeOf)]];
  if (own.length || wrong.length) {
    const reason = [own.length ? `The new test still fails: ${named(own)}.` : "", wrong.length ? `Not every test passes as before: ${named(wrong)}.` : ""].filter(Boolean).join(" ");
    return failed("tests", reason, [failuresOf(report, new Set([...still, ...others])), ...report.outside.slice(0, mostShown)].filter(Boolean).join("\n\n") || (tests?.output ?? ""), [...still, ...others, ...report.outside.map(placeOf)]);
  }
  // Some failures of Node, such as in an `after`, stand nowhere else.
  return tests?.ok ? { ok: true } : failed("exit", `Tests failed. ${tests?.reason ?? ""}`.trim(), tests?.output ?? "", []);
}

/**
 * The new test, run once by itself in a clean copy without the repair. A change to what git ignores can have shown a bug that the code does not have. Then
 * the test passes there, or it goes wrong in another way, for example because it cannot be loaded.
 */
export function cleanGate({ results, report }: Ran, shown: readonly string[]): Gate {
  const fails = report && !report.outside.length ? failing(report) : new Set<string>();
  if (shown.length && shown.every((key) => fails.has(key))) return { ok: true };
  const passes = results.at(-1)?.ok && report && !report.outside.length && !fails.size;
  return failed("clean test", `The new test does not fail in a clean copy${passes ? "" : " as it did before"}, so it does not show a bug of the code.`, results.at(-1)?.output ?? "", shown);
}

/** The locked file that the model says it needs, by the last line of its answer. Nobody has checked the path. */
export function neededFile(text: string): string | undefined {
  const line = readable(text).trimEnd().split("\n").at(-1) ?? "", begins = "NEEDS LOCKED FILE:";
  if (line.length > longestRequest) return undefined;
  const said = line.replace(/[*`]/g, "").replace(/^[\s>-]+/, "");
  if (!said.startsWith(begins)) return undefined;
  let path = said.slice(begins.length).trim();
  while (path.endsWith(".")) path = path.slice(0, -1).trimEnd();
  return path || undefined;
}

import type { LineSettings } from "@newharness/protocol";
import { strings } from "../strings.ts";
import { linesOf } from "./brief-draft.ts";

/** The settings of a line while they are typed. Numbers are text, and each line of a pattern field is one pattern. */
export type LineDraft = {
  name: string; checks: { name: string; command: string; minutes: string }[]; all: string; one: string; testMinutes: string; testFiles: string; locked: string;
  limits: Record<keyof LineSettings["limits"], string>; models: LineSettings["models"];
};
export const mostChecks = 8, usualMinutes = "10";
const mostPatterns = 100, longestPattern = 300;
export const highest = { minutes: 60, limits: { files: 1000, lines: 100_000, minutes: 10_000, turns: 1000, hours: 1000 } } as const;
export const limitNames = ["files", "lines", "minutes", "turns", "hours"] as const;

/** For a workspace whose test program is not known, so that the person writes the commands. */
export const unknownSettings: LineSettings = {
  checks: [], tests: { all: "", one: "", minutes: 10 }, testFiles: [], locked: [], limits: { files: 10, lines: 300, minutes: 60, turns: 100, hours: 4 }, models: { brief: null, work: null },
};
export const draftOfLine = (name: string, { checks, tests, testFiles, locked, limits, models }: LineSettings): LineDraft => ({
  name, checks: checks.map((check) => ({ ...check, minutes: String(check.minutes) })), all: tests.all, one: tests.one, testMinutes: String(tests.minutes), testFiles: testFiles.join("\n"), locked: locked.join("\n"),
  limits: Object.fromEntries(limitNames.map((each) => [each, String(limits[each])])) as LineDraft["limits"], models,
});
export const settingsIn = ({ checks, all, one, testMinutes, testFiles, locked, limits, models }: LineDraft): LineSettings => ({
  checks: checks.map(({ name, command, minutes }) => ({ name: name.trim(), command: command.trim(), minutes: Number(minutes) })), tests: { all: all.trim(), one: one.trim(), minutes: Number(testMinutes) },
  testFiles: linesOf(testFiles), locked: linesOf(locked), limits: Object.fromEntries(limitNames.map((each) => [each, Number(limits[each])])) as LineSettings["limits"], models,
});
export const numberProblem = (text: string, most: number): string | null => {
  const value = Number(text);
  return Number.isInteger(value) && value >= 1 && value <= most ? null : strings.server.number("1", String(most));
};
export const patternProblem = (text: string): string | null => {
  const patterns = linesOf(text);
  return patterns.length > mostPatterns || patterns.some((each) => each.length > longestPattern) ? strings.factory.settings.patternProblem(mostPatterns, longestPattern) : null;
};
/** Why it cannot be saved yet. What else can be wrong with a command is for the server to say. */
export function draftProblem({ name, checks, all, one, testMinutes, testFiles, locked, limits }: LineDraft): string | null {
  if (![name, all, one, testFiles, ...checks.flatMap((check) => [check.name, check.command])].every((text) => text.trim())) return strings.passwords.required;
  return patternProblem(testFiles) ?? patternProblem(locked) ?? [testMinutes, ...checks.map(({ minutes }) => minutes)].map((text) => numberProblem(text, highest.minutes)).find(Boolean) ?? limitNames.map((each) => numberProblem(limits[each], highest.limits[each])).find(Boolean) ?? null;
}
/** Everything is run once, and then one test file alone. */
export const longestTry = ({ checks, tests }: LineSettings): number => checks.reduce((sum, { minutes }) => sum + minutes, 0) + 2 * tests.minutes;

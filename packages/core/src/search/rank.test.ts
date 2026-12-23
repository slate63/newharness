import { expect, it } from "vitest";
import { lexicalScores, lowestScore } from "./rank.ts";

it("one matching word counts for no more because there are more texts to choose from", () => {
  const other = (count: number) => Array.from({ length: count }, (_, index) => `filler number${index} about nothing much`);
  const passes = (count: number, limit: number) => (lexicalScores("a parallel question", ["work in parallel on many things at once with several others and a great deal of care", ...other(count - 1)])[0] ?? 0) > lowestScore(limit, count);
  // Where the line lies for one word is the same with six texts as with sixty.
  for (const limit of [0.6, 1, 1.4]) expect([12, 30, 60].map((count) => passes(count, limit)), String(limit)).toEqual(Array(3).fill(passes(6, limit)));
  expect(lowestScore(1, 2)).toBe(1);
});

it("a letter that stands for a whole sentence takes no longer than others, so a page full of it does not hold up the server", () => {
  const page = "ﷺ".repeat(990), time = (texts: string[]) => { const from = performance.now(); lexicalScores("ferry times", texts); return performance.now() - from; };
  time([page]);
  expect(time(Array<string>(3200).fill(page))).toBeLessThan(600);
  // What stands beside it is found as before.
  expect(lexicalScores("محمد", ["محمد ﷺ", "ferry"])[0]).toBeGreaterThan(0);
});

it("a word counts as a term it begins with, when that is asked for and the term is long enough", () => {
  const found = (query: string, text: string, begins?: number) => (lexicalScores(query, [text, "ferry"], undefined, begins)[0] ?? 0) > 0;
  expect(found("Heizung", "Die Heizungen laufen")).toBe(false);
  expect(found("Heizung", "Die Heizungen laufen", 4)).toBe(true);
  expect(found("heat", "the heater", 4)).toBe(true);
  // Three letters begin too many words.
  expect(found("cat", "one category", 4)).toBe(false);
  expect(found("cat", "two cats", 4)).toBe(true);
  // The ending of the longer word is taken off, and what is left is shorter than the term.
  expect(found("partie", "three parties", 4)).toBe(true);
  // Of several terms the longest counts, and only that one.
  const all = { count: 100, frequency: new Map([["heiz", 1], ["heizung", 1]]) };
  const both = lexicalScores("heiz heizung", ["heizungen", "heizkeller"], all, 4), one = lexicalScores("heizung", ["heizungen", "heizkeller"], all, 4);
  expect(both[0]).toBe(one[0]);
  expect(both[1]).toBeGreaterThan(0);
});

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

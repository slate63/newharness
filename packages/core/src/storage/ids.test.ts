import { expect, it } from "vitest";
import { newId, timeHead, timeOf } from "./ids.ts";

it("an id tells when it was made", () => {
  const before = Date.now();
  const at = Date.parse(timeOf(newId()));
  expect(at).toBeGreaterThanOrEqual(before - 1);
  expect(at).toBeLessThanOrEqual(Date.now() + 1);
});

it("the beginning for a time is that of the ids made then, and sorts like the time", () => {
  const times = [0, 1, 31, 32, 1_700_000_000_000, 1_700_000_000_001, 32 ** 9 - 1];
  const heads = times.map(timeHead);
  expect(heads.map((head) => Date.parse(timeOf(`${head}0000000000000`)))).toEqual(times);
  expect(heads.toSorted()).toEqual(heads);
  // Times no id can have take the nearest place.
  expect([timeHead(-5), timeHead(32 ** 9)]).toEqual([heads[0], heads.at(-1)]);
});

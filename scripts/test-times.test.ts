import { expect, test } from "vitest";
import { fewerTests, timesOf } from "./test-times.ts";

const report = (files: Record<string, string[]>) => ({
  startTime: 0, numTotalTests: 0, numFailedTests: 0,
  testResults: Object.entries(files).map(([name, statuses]) => ({ name: `/home/someone/apps/checkout/${name}`, startTime: 0, endTime: 2000, assertionResults: statuses.map((status) => ({ status })) })),
});

test("a file is named by its path in the repository, also when the folders above it have such names", () => {
  expect([...timesOf(report({ "tests/unit/chats/a.test.ts": ["passed"], "packages/core/src/b.test.ts": ["passed", "passed"] }))]).toEqual([
    ["tests/unit/chats/a.test.ts", { seconds: 2, tests: 1 }], ["packages/core/src/b.test.ts", { seconds: 2, tests: 2 }],
  ]);
});

test("a test that is skipped or fails counts as one that is not there", () => {
  const before = timesOf(report({ "tests/unit/chats/a.test.ts": ["passed", "passed", "passed"] }));
  expect(fewerTests(before, timesOf(report({ "tests/unit/chats/a.test.ts": ["passed", "passed", "skipped"] })), false)).toEqual(["tests/unit/chats/a.test.ts"]);
  expect(fewerTests(before, timesOf(report({ "tests/unit/chats/a.test.ts": ["passed", "passed", "passed", "passed"] })), false)).toEqual([]);
});

test("a file that is gone counts, unless the report is said to be of a part", () => {
  const before = timesOf(report({ "tests/unit/chats/a.test.ts": ["passed"], "tests/unit/chats/b.test.ts": ["passed"] }));
  const now = timesOf(report({ "tests/unit/chats/a.test.ts": ["passed"] }));
  expect([fewerTests(before, now, false), fewerTests(before, now, true)]).toEqual([["tests/unit/chats/b.test.ts"], []]);
});

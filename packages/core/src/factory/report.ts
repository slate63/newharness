import { join } from "node:path";
import { apart } from "../apart.ts";
import type { TestCount } from "./store.ts";

/** `outside`: what went wrong outside a test, such as a file that cannot load. `failures`: why tests failed. Both have at most 1,000 entries, each at most 4,000 characters long. */
export type TestReport = { tests: TestCount[]; outside: string[]; failures: { key: string; text: string }[] };
type ReadReport = { ok: true; report: TestReport } | { ok: false; problem: string };

export const largestReport = 4 * 1024 * 1024;
const read = apart<Uint8Array, TestReport>(join(import.meta.dirname, "report-worker.ts"), { megabytes: 256, longestMs: 10_000 });
/** What a JUnit report says. Code of the model may have written it, so it is read in a process of its own. */
export async function readReport(xml: Uint8Array): Promise<ReadReport> {
  if (xml.length > largestReport) return { ok: false, problem: "The test report is larger than 4 MB." };
  const outcome = await read(xml);
  return outcome.ended === "answered" ? { ok: true, report: outcome.result } : { ok: false, problem: "The test command wrote no report that can be read." };
}

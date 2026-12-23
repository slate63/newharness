import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { Mark } from "./marks.ts";

type Job = { text: string; language: string; heard: (marks: Mark[] | null) => void; dropped: boolean };
let jobs: Job[] = [];
vi.mock("./colour-queue.ts", () => ({
  findColours: (text: string, language: string, heard: Job["heard"]) => {
    const job = { text, language, heard, dropped: false };
    jobs.push(job);
    return () => { job.dropped = true; };
  },
}));
const { Colouring } = await import("./colouring.ts");

const found: Mark[] = [{ from: 0, to: 5, kind: "keyword" }];
const changed = vi.fn();
const asked = () => jobs.map(({ text }) => text);
beforeEach(() => { vi.useFakeTimers(); jobs = []; changed.mockClear(); });
afterEach(() => { vi.runAllTimers(); vi.useRealTimers(); });

it("asks at most every 300 ms while a text grows, and at once when it is finished", () => {
  const colouring = new Colouring(changed);
  colouring.want("const a", "ts", true);
  jobs[0]?.heard(found);
  expect(changed).toHaveBeenCalledOnce();
  colouring.want("const ab", "ts", true);
  vi.advanceTimersByTime(299);
  colouring.want("const abc", "ts", true);
  expect(asked()).toEqual(["const a"]);
  vi.advanceTimersByTime(1);
  expect(asked()).toEqual(["const a", "const abc"]);
  colouring.want("const abcd", "ts", false);
  expect(asked().at(-1)).toBe("const abcd");
  expect(jobs[1]?.dropped).toBe(true);
  colouring.stop();
});
it("keeps the colours when half a closing fence at the end is gone again", () => {
  const colouring = new Colouring(changed);
  colouring.want("const a\n``", "ts", true);
  jobs[0]?.heard(found);
  expect(colouring.marks("const a", "ts")).toEqual(found);
  expect(colouring.marks("const a", "python")).toEqual([]);
  expect(colouring.marks("let a", "ts")).toEqual([]);
  colouring.stop();
});
it("does not try again what grows out of a text without an answer", () => {
  const colouring = new Colouring(changed);
  colouring.want("const a", "ts", true);
  jobs[0]?.heard(null);
  vi.advanceTimersByTime(1000);
  colouring.want("const ab", "ts", true);
  expect(asked()).toEqual(["const a"]);
  colouring.stop();
});
it("takes over the colours of the text it replaces, and keeps none of a text that left the page", () => {
  const growing = new Colouring(changed);
  growing.want("const a", "ts", true);
  jobs[0]?.heard(found);
  const finished = new Colouring(changed);
  expect(finished.marks("const a = 1", "ts")).toEqual(found);
  growing.stop();
  vi.advanceTimersByTime(1000);
  expect(new Colouring(changed).marks("const a = 1", "ts")).toEqual([]);
});

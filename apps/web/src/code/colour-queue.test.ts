import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { type ColourWorker, colourQueue } from "./colour-queue.ts";
import type { Mark } from "./marks.ts";

/** A worker that answers when the test says so. */
class SlowWorker {
  onmessage: ((event: { data: { job: number; marks: Mark[] } }) => void) | null = null;
  onerror: ((event: unknown) => void) | null = null;
  jobs: { job: number; text: string; language: string }[] = [];
  ended = false;
  postMessage(job: { job: number; text: string; language: string }) { this.jobs.push(job); }
  terminate() { this.ended = true; }
  ready() { this.onmessage?.({ data: { job: 0, marks: [] } }); }
  answer(marks: Mark[] = found) { this.onmessage?.({ data: { job: this.jobs.at(-1)?.job ?? -1, marks } }); }
}
const found: Mark[] = [{ from: 0, to: 1, kind: "keyword" }];
let workers: SlowWorker[];
let colour: ReturnType<typeof colourQueue>;
const latest = () => workers.at(-1) as SlowWorker;

beforeEach(() => {
  vi.useFakeTimers();
  workers = [];
  colour = colourQueue(() => { workers.push(new SlowWorker()); return latest() as unknown as ColourWorker; });
});
afterEach(() => vi.useRealTimers());

it("starts one worker with the first text and gives it one text at a time", () => {
  expect(workers).toHaveLength(0);
  const [one, two] = [vi.fn(), vi.fn()];
  colour("a", "typescript", one);
  colour("b", "python", two);
  latest().ready();
  expect(latest().jobs).toMatchObject([{ text: "a", language: "typescript" }]);
  latest().answer();
  expect(one).toHaveBeenCalledExactlyOnceWith(found);
  expect(latest().jobs).toMatchObject([{ text: "a" }, { text: "b", language: "python" }]);
  latest().answer([]);
  expect(two).toHaveBeenCalledExactlyOnceWith([]);
  expect(workers).toHaveLength(1);
});
it("drops a text that has changed before its turn, and the answer to one that nobody waits for", () => {
  const [one, two, three] = [vi.fn(), vi.fn(), vi.fn()];
  const dropOne = colour("a", "ts", one);
  const dropTwo = colour("ab", "ts", two);
  colour("abc", "ts", three);
  latest().ready();
  dropOne();
  dropTwo();
  latest().answer();
  expect(latest().jobs.map(({ text }) => text)).toEqual(["a", "abc"]);
  latest().answer();
  expect([one, two].map((heard) => heard.mock.calls.length)).toEqual([0, 0]);
  expect(three).toHaveBeenCalledOnce();
});
it("ends a worker that takes more than a second, leaves that text plain and goes on with a new one", () => {
  const [slow, next] = [vi.fn(), vi.fn()];
  colour("slow", "ts", slow);
  colour("next", "ts", next);
  latest().ready();
  vi.advanceTimersByTime(999);
  expect(slow).not.toHaveBeenCalled();
  vi.advanceTimersByTime(1);
  expect(slow).toHaveBeenCalledExactlyOnceWith(null);
  expect(workers.map(({ ended }) => ended)).toEqual([true, false]);
  latest().ready();
  latest().answer();
  expect(next).toHaveBeenCalledExactlyOnceWith(found);
  vi.advanceTimersByTime(5000);
  expect(latest().ended).toBe(false);
});
it("does not count the time in which the worker itself is loaded", () => {
  const heard = vi.fn();
  colour("a", "ts", heard);
  vi.advanceTimersByTime(20_000);
  expect(heard).not.toHaveBeenCalled();
  latest().ready();
  latest().answer();
  expect(heard).toHaveBeenCalledExactlyOnceWith(found);
});
it("leaves texts plain when the worker cannot be loaded or made", () => {
  const [one, two] = [vi.fn(), vi.fn()];
  colour("a", "ts", one);
  latest().onerror?.({});
  expect(one).toHaveBeenCalledExactlyOnceWith(null);
  expect(latest().ended).toBe(true);
  colourQueue(() => { throw new Error("no workers here"); })("a", "ts", two);
  expect(two).toHaveBeenCalledExactlyOnceWith(null);
});

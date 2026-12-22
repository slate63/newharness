import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { keepAsking } from "./check-lengths.ts";

beforeEach(() => { vi.useFakeTimers(); });
afterEach(() => { vi.useRealTimers(); });

it("asks less and less often, and often again when the person comes back", async () => {
  const ask = vi.fn(async () => true);
  const { start, end } = keepAsking(ask);
  start();
  for (const [seconds, times] of [[0, 1], [19, 1], [1, 2], [59, 2], [1, 3], [299, 3], [1, 4], [300, 5]] as const) {
    await vi.advanceTimersByTimeAsync(seconds * 1000);
    expect(ask).toHaveBeenCalledTimes(times);
  }
  start();
  await vi.advanceTimersByTimeAsync(20_000);
  expect(ask).toHaveBeenCalledTimes(7);
  end();
  await vi.advanceTimersByTimeAsync(3_600_000);
  expect(ask).toHaveBeenCalledTimes(7);
});
it("stops when there is nothing to learn, until the person comes back", async () => {
  const ask = vi.fn(async () => false);
  const { start } = keepAsking(ask);
  start();
  await vi.advanceTimersByTimeAsync(3_600_000);
  expect(ask).toHaveBeenCalledTimes(1);
  start();
  await vi.advanceTimersByTimeAsync(3_600_000);
  expect(ask).toHaveBeenCalledTimes(2);
});
it("asks once at a time, and not again after its end", async () => {
  let answer = (_: boolean): void => undefined;
  const ask = vi.fn(() => new Promise<boolean>((resolve) => { answer = resolve; }));
  const { start, end } = keepAsking(ask);
  start();
  // Coming back to a page is told twice, as focus and as being visible.
  start();
  expect(ask).toHaveBeenCalledTimes(1);
  end();
  answer(true);
  await vi.advanceTimersByTimeAsync(3_600_000);
  expect(ask).toHaveBeenCalledTimes(1);
});

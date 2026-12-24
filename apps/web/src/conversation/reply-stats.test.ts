import type { ConversationEvent } from "@newharness/protocol";
import { expect, it } from "vitest";
import { formatTiming } from "../ui/format.ts";
import type { Step } from "./history.ts";
import { replyStats, totalsOf } from "./reply-stats.ts";

const step = (second: number, body: object): Step => ({ type: "assistant", tools: [], event: { kind: "assistant", at: new Date(second * 1000).toISOString(), body } as Extract<ConversationEvent, { kind: "assistant" }> });
const usage = (promptTokens: number, completionTokens: number, more: object = {}) => ({ promptTokens, completionTokens, ...more });
const times = (waitedMs: number, firstMs: number, writeMs: number) => ({ waitedMs, firstMs, writeMs });

it("adds up every request of a reply, and names the time that no request took", () => {
  // The first request began at second 7. A tool then ran from 10 to 14.
  expect(replyStats([step(10, { usage: usage(1000, 50, { cachedTokens: 0 }), times: times(1000, 500, 1500) }), step(16, { usage: usage(1100, 150, { cachedTokens: 1000 }), times: times(0, 500, 1500) })])).toEqual({
    requests: 2, read: 2100, cached: 1000, written: 200, speed: 200 / 3, times: times(1000, 1000, 3000), totalMs: 9000, otherMs: 4000,
  });
});
it("takes the program's own speed, and calculates none from an answer that came in one piece", () => {
  expect(totalsOf([{ at: "", usage: usage(1, 100, { tokensPerSecond: 50 }), times: times(0, 0, 9000) }]).speed).toBe(50);
  expect(totalsOf([{ at: "", usage: usage(1, 100), times: times(0, 3000, 2) }]).speed).toBeNull();
});
it("says only what is known: of older replies, of programs that count nothing, and of a reply that was stopped", () => {
  expect(replyStats([step(1, {})])).toBeNull();
  expect(replyStats([step(1, { usage: usage(10, 5) })])).toMatchObject({ read: 10, written: 5, cached: null, times: null, totalMs: null, otherMs: null });
  expect(replyStats([step(1, { usage: usage(10, 5) }), step(2, { usage: usage(10, 5), times: times(1, 1, 1) })])).toMatchObject({ read: 20, times: null, totalMs: null });
  expect(replyStats([step(5, { finish: "stopped", times: times(2000, 1000, 0) })])).toMatchObject({ read: null, written: null, speed: null, totalMs: 3000, otherMs: 0 });
});
it("writes spans of time short", () => {
  expect([0, 340, 9940, 10_400, 59_700, 125_000, 3_840_000].map(formatTiming)).toEqual(["0 s", "0.3 s", "9.9 s", "10 s", "59 s", "2 min 5 s", "1 h 4 min"]);
});

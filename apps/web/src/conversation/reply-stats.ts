import type { ConversationEvent, RequestTimes } from "@newharness/protocol";
import type { Step } from "./history.ts";

type Usage = NonNullable<Extract<ConversationEvent, { kind: "assistant" }>["body"]["usage"]>;
/** One request to the model, as it was recorded. Older ones have no times, and some programs report no tokens. */
export type Measured = { at: string; usage?: Usage | null | undefined; times?: RequestTimes | null | undefined };
export type Totals = {
  requests: number;
  /** Tokens. Null when the program reported none; `cached` also when it does not say how many it knew already. */
  read: number | null; cached: number | null; written: number | null;
  /** Tokens per second. */
  speed: number | null;
  /** Milliseconds, or null when not every request was timed. */
  times: RequestTimes | null;
};

const sum = (values: number[]): number => values.reduce((all, value) => all + value, 0);
/** Shorter writing says nothing about speed: some programs send a whole answer in one piece. */
const shortestMs = 500;

function speedOf(all: Measured[]): number | null {
  const written = all.flatMap(({ usage, times }) => {
    if (!usage?.completionTokens) return [];
    const { completionTokens: tokens, tokensPerSecond: rate } = usage;
    return rate ? [{ tokens, seconds: tokens / rate }] : times && times.writeMs >= shortestMs ? [{ tokens, seconds: times.writeMs / 1000 }] : [];
  });
  return written.length ? sum(written.map((each) => each.tokens)) / sum(written.map((each) => each.seconds)) : null;
}

export function totalsOf(all: Measured[]): Totals {
  const usages = all.flatMap(({ usage }) => (usage ? [usage] : []));
  const cached = usages.flatMap(({ cachedTokens }) => (cachedTokens === undefined ? [] : [cachedTokens]));
  const times = all.flatMap(({ times: each }) => (each ? [each] : []));
  return {
    requests: all.length, speed: speedOf(all),
    read: usages.length ? sum(usages.map((usage) => usage.promptTokens)) : null, written: usages.length ? sum(usages.map((usage) => usage.completionTokens)) : null,
    cached: cached.length ? sum(cached) : null,
    times: times.length && times.length === all.length ? { waitedMs: sum(times.map((each) => each.waitedMs)), firstMs: sum(times.map((each) => each.firstMs)), writeMs: sum(times.map((each) => each.writeMs)) } : null,
  };
}

/** `totalMs`: from asking the model for the first time to the end. `otherMs`: what of it was no request to the model, such as tools and waiting for the person. */
export type ReplyStats = Totals & { totalMs: number | null; otherMs: number | null };
/** Of everything the model did for one message. Null when nothing was measured. */
export function replyStats(steps: Step[]): ReplyStats | null {
  const all = steps.flatMap((step): Measured[] => (step.type === "assistant" && (step.event.body.usage || step.event.body.times) ? [{ at: step.event.at, usage: step.event.body.usage, times: step.event.body.times }] : []));
  const [first, last] = [all[0], all.at(-1)];
  if (!first || !last) return null;
  const totals = totalsOf(all);
  if (!totals.times || !first.times) return { ...totals, totalMs: null, otherMs: null };
  const { waitedMs, firstMs, writeMs } = totals.times;
  const inModel = waitedMs + firstMs + writeMs;
  // The first request is written down when it ends.
  const totalMs = Math.max(inModel, Date.parse(last.at) - Date.parse(first.at) + first.times.waitedMs + first.times.firstMs + first.times.writeMs);
  return { ...totals, totalMs, otherMs: totalMs - inModel };
}

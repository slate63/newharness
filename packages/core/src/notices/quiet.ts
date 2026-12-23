import type { QuietHours } from "@newharness/protocol";

const day = 86_400_000;
const formats = new Map<string, Intl.DateTimeFormat>();

/** What the clock on the wall shows there, written as if it were UTC. */
export function wall(at: number, timeZone: string): number {
  let format = formats.get(timeZone);
  if (!format) formats.set(timeZone, (format = new Intl.DateTimeFormat("en-US", { timeZone, calendar: "gregory", numberingSystem: "latn", hourCycle: "h23", year: "numeric", month: "numeric", day: "numeric", hour: "numeric", minute: "numeric", second: "numeric" })));
  const parts = Object.fromEntries(format.formatToParts(at).map(({ type, value }) => [type, Number(value)])) as Record<"year" | "month" | "day" | "hour" | "minute" | "second", number>;
  return Date.UTC(parts.year, parts.month - 1, parts.day, parts.hour, parts.minute, parts.second);
}
/** When the clock there shows this. The first time when an hour comes twice, and as much later as the clock jumped when it never does. */
export function instant(shown: number, timeZone: string): number {
  const [before, after] = [shown - day, shown + day].map((near) => shown - (wall(near, timeZone) - near)) as [number, number];
  return wall(before, timeZone) !== shown && wall(after, timeZone) === shown ? after : before;
}
const minutes = (time: string): number => { const [hour = 0, minute = 0] = time.split(":").map(Number); return (hour * 60 + minute) * 60_000; };

/** When the quiet hours that hold now are over, or null when it is none of them. Each night they begin once and end once, also when the clock changes. */
export function quietUntil({ from, to, timeZone }: QuietHours, now: Date): Date | null {
  if (from === to) return null;
  try {
    const shown = wall(now.getTime(), timeZone), today = shown - (shown % day);
    for (const begins of [today - day, today]) {
      const start = instant(begins + minutes(from), timeZone), end = instant(begins + minutes(to) + (from < to ? 0 : day), timeZone);
      if (start <= now.getTime() && now.getTime() < end) return new Date(end);
    }
  } catch (error) { if (!(error instanceof RangeError)) throw error; /* a zone the system stopped knowing: better told at night than never */ }
  return null;
}

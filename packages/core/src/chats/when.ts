import { instant, wall } from "../notices/quiet.ts";

/** `from` is included, `to` is not. Both are ISO instants; null is open. */
export type Period = { from: string | null; to: string | null };

/** A day of the calendar, as its midnight written in UTC. It becomes a moment only once the zone is applied, so the hours a day has play no part before. */
type Day = number;
type Days = { first: Day | null; next: Day | null };

const day = 86_400_000;
const numbers = ["one", "two", "three", "four", "five", "six", "seven", "eight", "nine", "ten", "eleven", "twelve"];
/** One time, standing by itself: not part of a longer word, number, date or file name. An "'s" behind it belongs to it. */
const time = new RegExp(
  String.raw`(?<![\p{L}\p{M}\p{N}_]|[\p{L}\p{N}][-\u2013./:,])(?:` +
  String.raw`(?<near>today|yesterday)|(?<which>this|last)\s+(?<span>week|month|year)|` +
  String.raw`(?<count>\d{1,4}|a|${numbers.join("|")})\s+(?<unit>day|week|month|year)s?\s+ago|` +
  String.raw`(?:(?<side>before|after|since)\s+)?(?<year>\d{4})(?:-(?<month>\d\d)(?:-(?<date>\d\d))?)?` +
  String.raw`)(?:['\u2019]s)?(?![\p{L}\p{M}\p{N}_]|[-\u2013./:,][\p{L}\p{N}])`, "giu");

/** The day, week, month or year that lies so many of them before today. */
function past(unit: string, count: number, today: Day): Days | null {
  const now = new Date(today), year = now.getUTCFullYear(), month = now.getUTCMonth();
  if (unit === "year") return year - count < 1000 ? null : { first: Date.UTC(year - count, 0), next: Date.UTC(year - count + 1, 0) };
  if (unit === "month") return { first: Date.UTC(year, month - count), next: Date.UTC(year, month - count + 1) };
  const length = unit === "week" ? 7 : 1;
  const current = unit === "week" ? today - ((now.getUTCDay() + 6) % 7) * day : today;
  return { first: current - count * length * day, next: current - (count - 1) * length * day };
}

/** The days of a year, a month or a day written in numbers, or null when there is none like it. */
function written(year: number, month: number | null, date: number | null, today: Day): Days | null {
  if (month === null) return year < 2000 || year > new Date(today).getUTCFullYear() + 1 ? null : { first: Date.UTC(year, 0), next: Date.UTC(year + 1, 0) };
  if (year < 1000 || month < 1 || month > 12) return null;
  if (date === null) return { first: Date.UTC(year, month - 1), next: Date.UTC(year, month) };
  const first = Date.UTC(year, month - 1, date);
  return date < 1 || new Date(first).getUTCMonth() !== month - 1 ? null : { first, next: first + day };
}

function daysOf(found: RegExpExecArray, today: Day): Days | null {
  // Some other letters count as an English one when capitals do not matter; this turns them into it.
  const part = (name: string): string | undefined => found.groups?.[name]?.normalize("NFKC").toLowerCase();
  const near = part("near"), span = part("span"), unit = part("unit"), side = part("side");
  if (near) return past("day", near === "today" ? 0 : 1, today);
  if (span) return past(span, part("which") === "this" ? 0 : 1, today);
  if (unit) {
    const word = part("count") ?? "";
    const count = word === "a" ? 1 : numbers.includes(word) ? numbers.indexOf(word) + 1 : Number(word);
    return count >= 1 ? past(unit, count, today) : null;
  }
  const number = (name: string): number | null => { const digits = part(name); return digits === undefined ? null : Number(digits); };
  const days = written(Number(part("year")), number("month"), number("date"), today);
  if (!days || !side) return days;
  if (side === "before") return { first: null, next: days.first };
  return { first: side === "after" ? days.next : days.first, next: null };
}

/**
 * Takes the first time out of what is searched for, such as "last week" or "2026-11". `rest` is what remains to be searched, and empty when there was only
 * a time. Without a time it is the query as it came. The days are those of the time zone, and weeks begin on Monday.
 */
export function readPeriod(query: string, now: Date, timeZone: string): { rest: string; period: Period | null } {
  const shown = wall(now.getTime(), timeZone), today = Math.floor(shown / day) * day;
  const moment = (at: Day | null): string | null => (at === null ? null : new Date(instant(at, timeZone)).toISOString());
  for (const found of query.matchAll(time)) {
    const days = daysOf(found, today);
    if (!days) continue;
    const rest = `${query.slice(0, found.index).trimEnd()} ${query.slice(found.index + found[0].length).trimStart()}`.trim();
    return { rest: /^[\p{P}\s]*$/u.test(rest) ? "" : rest, period: { from: moment(days.first), to: moment(days.next) } };
  }
  return { rest: query, period: null };
}

import { UserError } from "../errors.ts";

type Fields = { minutes: Set<number>; hours: Set<number>; days: Set<number>; months: Set<number>; weekdays: Set<number>; anyDay: boolean; anyWeekday: boolean };
const months = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];
const weekdays = ["sun", "mon", "tue", "wed", "thu", "fri", "sat"];

function field(text: string, low: number, high: number, names: string[] = []): Set<number> {
  const values = new Set<number>();
  const number = (word: string) => { const named = names.indexOf(word.toLowerCase()); return named >= 0 ? named + (names === months ? 1 : 0) : /^\d+$/.test(word) ? Number(word) : Number.NaN; };
  for (const part of text.split(",")) {
    const [range = "", stepText] = part.split("/");
    const step = stepText === undefined ? 1 : Number(stepText);
    let [from, to] = range === "*" ? [low, high] : range.split("-").map(number) as [number, number | undefined];
    to ??= stepText === undefined ? from : high;
    if (names === weekdays && from === 7) from = to === 7 ? 0 : from;
    if (names === weekdays && to === 7 && from === 0) to = 0;
    if (![from, to, step].every(Number.isInteger) || from < low || to > high || from > to || step < 1) throw new UserError("invalid", `"${text}" is not a valid part of a schedule.`);
    for (let value = from; value <= to; value += step) values.add(value);
  }
  return values;
}
export function parseCron(text: string): Fields {
  const parts = text.trim().split(/\s+/);
  if (parts.length !== 5) throw new UserError("invalid", "A schedule has five parts: minute, hour, day, month and weekday.");
  const [minute = "", hour = "", day = "", month = "", weekday = ""] = parts;
  return { minutes: field(minute, 0, 59), hours: field(hour, 0, 23), days: field(day, 1, 31), months: field(month, 1, 12, months), weekdays: field(weekday, 0, 6, weekdays), anyDay: day.startsWith("*"), anyWeekday: weekday.startsWith("*") };
}

const formatters = new Map<string, Intl.DateTimeFormat>();
function localParts(at: number, timeZone: string) {
  let formatter = formatters.get(timeZone);
  if (!formatter) {
    try { formatter = new Intl.DateTimeFormat("en-US", { timeZone, hourCycle: "h23", year: "numeric", month: "numeric", day: "numeric", hour: "numeric", minute: "numeric", weekday: "short" }); } catch { throw new UserError("invalid", `"${timeZone}" is not a time zone.`); }
    formatters.set(timeZone, formatter);
  }
  const parts = Object.fromEntries(formatter.formatToParts(at).map((part) => [part.type, part.value]));
  return { year: Number(parts.year), month: Number(parts.month), day: Number(parts.day), hour: Number(parts.hour), minute: Number(parts.minute), weekday: weekdays.indexOf(String(parts.weekday).toLowerCase()) };
}

/** The next time after `after` that matches, in the given time zone. */
export function nextRun(text: string, timeZone: string, after: number): number | undefined {
  const fields = parseCron(text);
  const minute = 60_000;
  let at = Math.floor(after / minute) * minute + minute;
  const end = after + 5 * 366 * 24 * 3600_000;
  while (at < end) {
    const local = localParts(at, timeZone);
    const dayFits = fields.anyDay || fields.anyWeekday ? fields.days.has(local.day) && fields.weekdays.has(local.weekday) : fields.days.has(local.day) || fields.weekdays.has(local.weekday);
    if (!fields.months.has(local.month) || !dayFits) {
      // To the next local midnight; a clock change can make that an hour early, which the next pass corrects.
      at += Math.max(1, (23 - local.hour) * 60 + (60 - local.minute)) * minute;
      continue;
    }
    if (!fields.hours.has(local.hour)) { at += (60 - local.minute) * minute; continue; }
    if (!fields.minutes.has(local.minute)) { at += minute; continue; }
    return at;
  }
  return undefined;
}

/** The moment a clock in this time zone shows a time such as 2026-12-24T09:00. One with its own zone, such as a Z at the end, is that moment. */
export function momentOf(text: string, timeZone: string): number {
  const written = text.trim().replace(" ", "T");
  const parts = /^(\d{4})-(\d\d)-(\d\d)T(\d\d):(\d\d)(?::\d\d(?:\.\d+)?)?(Z|[+-]\d\d:?\d\d)?$/i.exec(written);
  const plain = parts && Date.parse(`${written.slice(0, 16)}Z`);
  // A day that does not exist would otherwise become another one.
  if (!parts || plain === null || Number.isNaN(plain) || new Date(plain).toISOString().slice(0, 16) !== written.slice(0, 16).toUpperCase()) throw new UserError("invalid", `"${text}" is not a time. Write it like 2026-12-24T09:00.`);
  if (parts[6]) return Date.parse(written);
  const shown = (at: number) => { const local = localParts(at, timeZone); return Date.UTC(local.year, local.month - 1, local.day, local.hour, local.minute); };
  // The second look is for a change of the clocks in between. A time that they skip becomes one just beside it.
  const near = plain - (shown(plain) - plain);
  return near - (shown(near) - plain);
}

import { type EventInstance, expandRecurringEvent, parseICS, type VEvent } from "node-ical";
import { instant } from "../notices/quiet.ts";
import { linesOf, parameterOf, readLine } from "./content-lines.ts";
import { objectsIn } from "./dav-answer.ts";

export type CalendarEvent = {
  /** Where it lies and in which version, when a calendar server gave it. */
  address: string | null; version: string | null;
  title: string; place: string; notes: string;
  wholeDay: boolean;
  /** Moments as `2027-03-28T07:00:00.000Z`. Of whole days the first and the last one, as `2027-03-28`. */
  start: string; end: string;
  /** When it begins, in milliseconds. A whole day begins with the person's midnight. */ at: number;
  repeats: boolean; guests: boolean; cancelled: boolean;
};
export type CalendarRange = {
  /** For times that name no zone, and for where a day begins. */
  timeZone: string;
  /** The first and the last day. Without them every event is given as it is written, and none is repeated. */
  from?: string; to?: string;
  /** Only events with this in their title, place or notes. */
  search?: string;
};
export type ReadCalendar = {
  /** The earliest ones, in their order. */
  events: CalendarEvent[];
  /** There are later ones that are not in `events`. */ more: boolean;
  /** An event repeats so often that not all of its times are here. */ cut: boolean;
  /** So many could not be read. */ unread: number;
  /** An event takes place on single further days, which are not here. */ otherDays: boolean;
  /** An event names a time zone that nobody here knows. Its times were taken for those of the person's zone. */ strangeZone: boolean;
};

export const mostEvents = 200;
const mostTimes = 2000, day = 86_400_000;
const longest = { title: 300, place: 300, notes: 5000 };

const zones = new Map<string, boolean>();
/** Whether the library can tell what a zone means. One it cannot place would silently count as that of this server. */
function isKnown(zone: string): boolean {
  let known = zones.get(zone);
  if (known === undefined) {
    const start = eventsOf(parseICS(["BEGIN:VCALENDAR", "BEGIN:VEVENT", "UID:a", `DTSTART;TZID="${zone}":20270101T120000`, "END:VEVENT", "END:VCALENDAR"].join("\r\n")))[0]?.start;
    known = start?.tz !== undefined && (/^(?:UTC|GMT)?[+-]\d{1,2}(?::?\d\d)?$/i.test(start.tz) || isZone(start.tz));
    zones.set(zone, known);
  }
  return known;
}
function isZone(timeZone: string): boolean { try { new Intl.DateTimeFormat("en-US", { timeZone }); return true; } catch { return false; } }

const withTime = new Set(["DTSTART", "DTEND", "EXDATE", "RECURRENCE-ID"]);
/** Gives the person's zone to every time that names none, or one that nobody knows. */
function placed(line: string, timeZone: string, strange: () => void): string {
  const { name, parameters, value } = readLine(line);
  if (!withTime.has(name)) return line;
  if (!/\dT\d/i.test(value) || /Z\s*$/i.test(value)) return line;
  const zone = parameterOf(parameters, "TZID");
  if (zone !== undefined) { if (isKnown(zone)) return line; strange(); }
  return `${name}${parameters.replace(/;TZID=(?:"[^"]*"|[^;]*)/gi, "")};TZID=${timeZone}:${value}`;
}

const eventsOf = (calendar: ReturnType<typeof parseICS>): VEvent[] => Object.values(calendar).filter((each): each is VEvent => each?.type === "VEVENT");
/** A value can come with parameters, or more than once. */
function textOf(value: unknown): string {
  const [first] = [value].flat() as unknown[];
  const text = typeof first === "object" && first !== null ? (first as { val?: unknown }).val : first;
  return text === undefined || text === null ? "" : String(text).trim();
}
const cutTo = (text: string, most: number): string => (text.length > most ? `${text.slice(0, most).replace(/[\ud800-\udbff]$/, "")}…` : text);
/** The library gives a day as its midnight on this computer. */
const dateOf = (at: Date): string => new Date(Date.UTC(at.getFullYear(), at.getMonth(), at.getDate())).toISOString().slice(0, 10);
const noon = (date: string): Date => { const [year, month, number] = date.split("-").map(Number) as [number, number, number]; return new Date(year, month - 1, number, 12); };
const midnight = (date: string, timeZone: string): number => instant(Date.parse(`${date}T00:00:00Z`), timeZone);

type Times = { times: EventInstance[]; cut: boolean };
function timesOf(event: VEvent, from: Date, to: Date): Times {
  const until = (end: Date) => expandRecurringEvent(event, { from, to: end, expandOngoing: true });
  if (!event.rrule) return { times: until(to), cut: false };
  try {
    const times = until(to);
    if (times.length <= mostTimes) return { times, cut: false };
  } catch { /* The library gives up on a rule with too many steps. The first ones can still be had. */ }
  let last = new Date(from.getTime() - 1);
  for (let count = 0; count < mostTimes; count++) {
    const next = event.rrule.after(last, false);
    if (!next || next > to) break;
    last = next;
  }
  return { times: last < from ? [] : until(last).slice(0, mostTimes), cut: true };
}

export function readCalendar(text: string, { timeZone, from, to, search = "" }: CalendarRange): ReadCalendar {
  const found: CalendarEvent[] = [];
  let cut = false, unread = 0, otherDays = false, strangeZone = false;
  const wanted = search.toLowerCase();
  const begins = from === undefined ? -Infinity : midnight(from, timeZone);
  const ends = to === undefined ? Infinity : midnight(new Date(Date.parse(`${to}T00:00:00Z`) + day).toISOString().slice(0, 10), timeZone);

  const add = (event: VEvent, address: string | null, version: string | null) => {
    if (!(event.start instanceof Date) || Number.isNaN(event.start.getTime())) { unread++; return; }
    const wholeDay = event.datetype === "date" || event.start.dateOnly === true;
    const more = event as VEvent & { rdate?: unknown };
    const repeats = Boolean(event.rrule ?? more.rdate ?? event.recurrenceid ?? event.recurrences);
    let times: Pick<EventInstance, "start" | "end" | "event">[];
    if (from === undefined || to === undefined) times = [{ start: event.start, end: event.end ?? event.start, event }];
    else {
      const all = timesOf(event, wholeDay ? noon(from) : new Date(begins), wholeDay ? noon(to) : new Date(ends - 1));
      times = all.times;
      cut ||= all.cut;
    }
    if (more.rdate !== undefined && event.start.getTime() < ends) otherDays = true;
    for (const { start, end, event: own } of times) {
      const [title, place, notes] = [textOf(own.summary) || textOf(event.summary), textOf(own.location), textOf(own.description)];
      if (wanted && ![title, place, notes].some((each) => each.toLowerCase().includes(wanted))) continue;
      const first = wholeDay ? dateOf(start) : start.toISOString();
      const last = wholeDay ? [first, dateOf(new Date(end.getFullYear(), end.getMonth(), end.getDate() - 1, 12))].sort()[1] as string : new Date(Math.max(start.getTime(), end.getTime())).toISOString();
      if (from !== undefined && to !== undefined) {
        const isInside = wholeDay ? first <= to && last >= from : start.getTime() < ends && (Date.parse(last) > begins || start.getTime() >= begins);
        if (!isInside) continue;
      }
      found.push({
        address, version, title: cutTo(title, longest.title), place: cutTo(place, longest.place), notes: cutTo(notes, longest.notes), wholeDay, start: first, end: last, at: wholeDay ? midnight(first, timeZone) : start.getTime(),
        repeats, guests: (own.attendee ?? event.attendee) !== undefined, cancelled: own.status === "CANCELLED",
      });
    }
  };

  for (const { address, version, data } of objectsIn(text)) {
    try {
      const events = eventsOf(parseICS(linesOf(data).map((line) => placed(line, timeZone, () => { strangeZone = true; })).join("\r\n")));
      for (const event of events) try { add(event, address, version); } catch { unread++; }
    } catch { unread++; }
  }
  const sorted = found.sort((one, other) => one.at - other.at);
  return { events: sorted.slice(0, mostEvents), more: sorted.length > mostEvents, cut, unread, otherDays, strangeZone };
}

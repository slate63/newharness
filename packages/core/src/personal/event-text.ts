import { asValue, linesOf, readLine, writeLines } from "./content-lines.ts";

/** Days as `2027-03-28`, the last one included, or moments in milliseconds. */
export type EventTime = { wholeDay: true; first: string; last: string } | { wholeDay: false; start: number; end: number };
export type EventChange = { title?: string | undefined; time?: EventTime | undefined; /** Empty takes it away. */ place?: string | undefined; notes?: string | undefined };

const day = 86_400_000;
const stamp = (at: number) => `${new Date(at).toISOString().slice(0, 19).replace(/[-:]/g, "")}Z`;
/** A calendar names the day after the last one as the end. */
const dayAfter = (date: string) => new Date(Date.parse(`${date}T00:00:00Z`) + day).toISOString().slice(0, 10);
const asDate = (date: string) => date.replaceAll("-", "");
const timeLines = (time: EventTime): string[] => (time.wholeDay
  ? [`DTSTART;VALUE=DATE:${asDate(time.first)}`, `DTEND;VALUE=DATE:${asDate(dayAfter(time.last))}`]
  : [`DTSTART:${stamp(time.start)}`, `DTEND:${stamp(time.end)}`]);

/** An event without guests, in a file of its own. Moments are written as UTC, so no definition of a time zone has to come with it. */
export function newEvent(id: string, { title, time, place, notes }: EventChange & { title: string; time: EventTime }, now: number): string {
  return writeLines([
    "BEGIN:VCALENDAR", "VERSION:2.0", "PRODID:-//NewHarness//NewHarness//EN", "BEGIN:VEVENT", `UID:${id}`, `DTSTAMP:${stamp(now)}`, ...timeLines(time), `SUMMARY:${asValue(title)}`,
    ...(place ? [`LOCATION:${asValue(place)}`] : []), ...(notes ? [`DESCRIPTION:${asValue(notes)}`] : []), "END:VEVENT", "END:VCALENDAR",
  ]);
}

/** Where each event stands, without what lies inside it, such as an alarm: that one may name people of its own. */
function eventsIn(lines: readonly string[]): { begin: number; end: number; own: number[] }[] {
  const events: { begin: number; end: number; own: number[] }[] = [];
  const open: string[] = [];
  lines.forEach((line, index) => {
    const { name, value } = readLine(line);
    const kind = value.trim().toUpperCase();
    if (name === "BEGIN") { open.push(kind); if (kind === "VEVENT") events.push({ begin: index, end: lines.length, own: [] }); return; }
    if (name === "END") { if (open.pop() === "VEVENT") (events.at(-1) as { end: number }).end = index; return; }
    if (open.at(-1) === "VEVENT") events.at(-1)?.own.push(index);
  });
  return events;
}
const repeating = new Set(["RRULE", "RDATE", "EXRULE", "RECURRENCE-ID"]);

/** Why an event is left alone. Its calendar server tells guests about every change by itself, and nobody would have agreed to that. */
export function untouchable(text: string): "guests" | "repeats" | "no event" | null {
  const lines = linesOf(text);
  const events = eventsIn(lines);
  const names = new Set(events.flatMap(({ own }) => own.map((index) => readLine(lines[index] as string).name)));
  if (names.has("ATTENDEE")) return "guests";
  if (events.length > 1 || [...names].some((name) => repeating.has(name))) return "repeats";
  return events.length ? null : "no event";
}

/** The same file with one event changed. Everything this app does not know, such as alarms and colours, stays as it is. */
export function changedEvent(text: string, { title, time, place, notes }: EventChange, now: number): string {
  const lines = linesOf(text);
  const [event] = eventsIn(lines);
  if (!event) throw new Error("There is no event in this file.");
  const sequence = Number(event.own.map((index) => readLine(lines[index] as string)).find(({ name }) => name === "SEQUENCE")?.value ?? 0);
  const given: [string[], string[]][] = [
    [["DTSTAMP"], [`DTSTAMP:${stamp(now)}`]], [["LAST-MODIFIED"], [`LAST-MODIFIED:${stamp(now)}`]], [["SEQUENCE"], [`SEQUENCE:${Number.isSafeInteger(sequence) && sequence >= 0 ? sequence + 1 : 1}`]],
    ...(title === undefined ? [] : [[["SUMMARY"], [`SUMMARY:${asValue(title)}`]] as [string[], string[]]]),
    ...(time === undefined ? [] : [[["DTSTART", "DTEND", "DURATION"], timeLines(time)] as [string[], string[]]]),
    // Some programs keep a second copy of these, which would go on showing the old one.
    ...(place === undefined ? [] : [[["LOCATION", "X-APPLE-STRUCTURED-LOCATION", "GEO"], place ? [`LOCATION:${asValue(place)}`] : []] as [string[], string[]]]),
    ...(notes === undefined ? [] : [[["DESCRIPTION", "X-ALT-DESC"], notes ? [`DESCRIPTION:${asValue(notes)}`] : []] as [string[], string[]]]),
  ];
  const replaced = new Set(given.flatMap(([names]) => names));
  const going = new Set(event.own.filter((index) => replaced.has(readLine(lines[index] as string).name)));
  return writeLines(lines.flatMap((line, index) => (index === event.begin ? [line, ...given.flatMap(([, written]) => written)] : going.has(index) ? [] : [line])));
}

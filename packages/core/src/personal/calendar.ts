import type { CallToolResult } from "@modelcontextprotocol/server";
import { z } from "zod";
import { visible } from "../built-in/words.ts";
import { UserError } from "../errors.ts";
import { momentOf } from "../jobs/cron.ts";
import { isDay } from "../memory/text.ts";
import { wall } from "../notices/quiet.ts";
import { newId } from "../storage/ids.ts";
import type { AccountTool, AccountTalk, OpenAccount } from "./account-server.ts";
import { check, type Collection, collectionsOf, idOf, isSeen, type Place, placeOf, report } from "./dav-objects.ts";
import { changedEvent, type EventTime, newEvent, untouchable } from "./event-text.ts";
import { inThread } from "./in-thread.ts";
import { type CalendarEvent, mostEvents, type ReadCalendar } from "./read-calendar.ts";

const day = 86_400_000;
const most = { days: 366, calendars: 50, atOnce: 4, /** Notes in a list with many events, and in one with few. */ notes: 500, allNotes: 5000, few: 5, eventBytes: 1024 * 1024 };
const part = "Calendar";
const gone = "That event is no longer there. List the events again.";
const changed = "This event was changed elsewhere. Look at it again first.";
const refusals = {
  guests: "This event has guests. Change it in your calendar program, so that you see who is told.",
  repeats: "This event repeats. Change it in your calendar program.",
  "no event": "That is not an event.",
};

const said = (text: string): CallToolResult => ({ content: [{ type: "text", text }] });
/** What others wrote, on one line, so that it cannot pass for a line of the list. */
const line = (text: string): string => visible(text.replace(/\s+/g, " ").trim());
const dayOf = (at: number) => new Date(at).toISOString().slice(0, 10);

type Span = Pick<CalendarEvent, "wholeDay" | "start" | "end">;
function shown({ wholeDay, start, end }: Span, timeZone: string): string {
  if (wholeDay) return start === end ? `${start}, whole day` : `${start} to ${end}, whole days`;
  const [from, to] = [start, end].map((at) => new Date(wall(Date.parse(at), timeZone)).toISOString().slice(0, 16).replace("T", " ")) as [string, string];
  return from === to ? from : `${from} to ${to.slice(0, 10) === from.slice(0, 10) ? to.slice(11) : to}`;
}
const spanOf = (time: EventTime): Span => (time.wholeDay ? { wholeDay: true, start: time.first, end: time.last } : { wholeDay: false, start: new Date(time.start).toISOString(), end: new Date(time.end).toISOString() });

const homeOf = ({ transport }: OpenAccount): string => transport.calendar?.url ?? "";

/** The time a person means. Without an end, an event that is there already keeps its length. */
function timeFrom(start: string | undefined, end: string | undefined, now: Span | null, timeZone: string): EventTime | undefined {
  if (start === undefined && end === undefined) return undefined;
  const wholeDay = isDay((start ?? end ?? "").trim());
  if (start !== undefined && end !== undefined && isDay(end.trim()) !== wholeDay) throw new UserError("invalid", "Give start and end both as days, or both with a time.");
  if (now && now.wholeDay !== wholeDay && (start === undefined || end === undefined)) throw new UserError("invalid", "Give both start and end to turn whole days into times, or times into whole days.");
  const read = (text: string): number => (wholeDay ? Date.parse(`${text.trim()}T00:00:00Z`) : momentOf(text, timeZone));
  const [oldStart, oldEnd] = now ? [Date.parse(now.start), Date.parse(now.end)] : [0, 0];
  const from = start === undefined ? oldStart : read(start);
  const to = end === undefined ? from + oldEnd - oldStart : read(end);
  if (to < from) throw new UserError("invalid", "The end is before the start.");
  return wholeDay ? { wholeDay, first: dayOf(from), last: dayOf(to) } : { wholeDay, start: from, end: to };
}

const utc = (at: number) => `${new Date(at).toISOString().slice(0, 19).replace(/[-:]/g, "")}Z`;
/** Asks for a day more on both sides: a server judges days and times without a zone by a zone of its own. What is too much is left out here. */
const query = (from: string, to: string) => `<c:calendar-query xmlns:d="DAV:" xmlns:c="urn:ietf:params:xml:ns:caldav"><d:prop><d:getetag/><c:calendar-data/></d:prop><c:filter><c:comp-filter name="VCALENDAR"><c:comp-filter name="VEVENT"><c:time-range start="${utc(Date.parse(`${from}T00:00:00Z`) - day)}" end="${utc(Date.parse(`${to}T00:00:00Z`) + 2 * day)}"/></c:comp-filter></c:comp-filter></c:filter></c:calendar-query>`;

type Listed = { calendar: Collection | null; read: ReadCalendar } | { calendar: Collection; problem: string };
async function lookThrough(account: OpenAccount, range: { from: string; to: string; search?: string }, signal: AbortSignal): Promise<Listed[]> {
  const how = { ...range, timeZone: account.timeZone };
  if (account.transport.calendar?.link) return [{ calendar: null, read: await inThread("calendar", await account.linkedCalendar(), how) }];
  const dav = account.dav("calendar");
  const calendars = await collectionsOf(dav, "calendar");
  if (calendars.length > most.calendars) throw new UserError("refused", `This account has more than ${most.calendars} calendars, which is more than can be looked through.`);
  const listed: Listed[] = [];
  for (let at = 0; at < calendars.length; at += most.atOnce) {
    signal.throwIfAborted();
    listed.push(...await Promise.all(calendars.slice(at, at + most.atOnce).map(async (calendar): Promise<Listed> => {
      // One calendar that fails does not take the others along.
      try { return { calendar, read: await inThread("calendar", await report(dav, calendar, query(range.from, range.to), part), how) }; } catch (error) {
        if (!(error instanceof Error) || !("code" in error)) throw error;
        return { calendar, problem: error.message };
      }
    })));
  }
  return listed;
}

type Found = { place: Place; text: string; version: string; event: CalendarEvent };
/** The event with this id as it is now, if it may be changed from here. */
async function find(account: OpenAccount, id: string): Promise<Found> {
  const dav = account.dav("calendar");
  const place = placeOf(await collectionsOf(dav, "calendar"), id, homeOf(account));
  if (!place) throw new UserError("not-found", "There is no event with that id. Use an id from list_events.");
  const answer = await dav.request("GET", place.url, { limitBytes: most.eventBytes });
  check(answer, part, { gone });
  const text = answer.body.toString();
  const reason = untouchable(text);
  if (reason) throw new UserError("refused", refusals[reason]);
  const version = answer.headers.get("etag");
  if (!version) throw new UserError("unavailable", "The calendar server does not say which version of the event this is, so it was left as it is.");
  if (!isSeen(place, version)) throw new UserError("conflict", changed);
  const [event] = (await inThread("calendar", text, { timeZone: account.timeZone })).events;
  if (!event) throw new UserError("unavailable", "This event cannot be read, so it was left as it is.");
  return { place, text, version, event };
}
/** Stores an event and gives its new id. `condition` keeps it from replacing what nobody looked at. */
async function store(account: OpenAccount, collection: Collection, url: string, text: string, condition: Record<string, string>, { signal }: AccountTalk): Promise<string> {
  signal.throwIfAborted();
  const dav = account.dav("calendar");
  const answer = await dav.request("PUT", url, { headers: { "content-type": "text/calendar; charset=utf-8", ...condition }, body: text });
  check(answer, part, { gone, changed });
  // A server that changed something while storing it leaves the version out.
  const version = answer.headers.get("etag") ?? await dav.request("GET", url, { limitBytes: most.eventBytes }).then(({ status, headers }) => (status === 200 ? headers.get("etag") : null), () => null);
  return idOf(collection, url, version, homeOf(account));
}

const eventId = z.string().min(1).max(3000).describe("From list_events.");
const start = z.string().max(40), end = z.string().max(40), title = z.string().trim().min(1).max(500), place = z.string().max(1000), notes = z.string().max(20_000);
const date = z.string().refine(isDay, "Write a day like 2027-03-28.");
const oneLine = (text: string) => text.replace(/\s+/g, " ").trim();
const tool = <Shape extends z.ZodObject>(own: Omit<AccountTool, "part" | "parameters" | "run"> & { parameters: Shape; run: (args: z.output<Shape>, account: OpenAccount, talk: AccountTalk) => Promise<CallToolResult> }): AccountTool => ({ ...own, part: "calendar" }) as unknown as AccountTool;

const listEvents = tool({
  name: "list_events", description: "Lists events of the user's calendars in a range of days.", looks: true, quiet: true, asksItself: false,
  parameters: z.object({ from: date.describe("First day, YYYY-MM-DD."), to: date.describe("Last day, YYYY-MM-DD."), text: z.string().max(200).optional().describe("Only events with this in title, place or notes.") }),
  run: async ({ from, to, text }, account, { signal }) => {
    if (to < from) throw new UserError("invalid", "The last day is before the first.");
    if ((Date.parse(to) - Date.parse(from)) / day >= most.days) throw new UserError("invalid", `Ask for at most ${most.days} days at once.`);
    const listed = await lookThrough(account, { from, to, ...(text?.trim() && { search: text.trim() }) }, signal);
    const read = listed.flatMap((each) => ("read" in each ? [each] : []));
    const problems = listed.flatMap((each) => ("problem" in each ? [`${line(each.calendar.name)} could not be read. ${each.problem}`] : []));
    if (problems.length && !read.length) throw new UserError("unavailable", problems.join("\n"));
    const found = read.flatMap(({ calendar, read: { events } }) => events.map((event) => ({ calendar, event }))).sort((one, other) => one.event.at - other.event.at);
    const kept = found.slice(0, mostEvents);
    const notesUpTo = kept.length <= most.few ? most.allNotes : most.notes;
    const rows = kept.map(({ calendar, event }) => {
      const { title: name, place: where, notes: about, address, version } = event;
      const marks = [event.cancelled && "cancelled", event.repeats && "repeats", event.guests && "has guests"].filter(Boolean);
      return [
        `- ${shown(event, account.timeZone)}: ${line(name) || "(no title)"}${marks.length ? ` (${marks.join(", ")})` : ""}`,
        ...(calendar ? [`  calendar: ${line(calendar.name)}`] : []), ...(where ? [`  place: ${line(where)}`] : []),
        ...(about ? [`  notes: ${line(about.length > notesUpTo ? `${about.slice(0, notesUpTo)}…` : about)}`] : []),
        ...(calendar && address !== null ? [`  id: ${idOf(calendar, address, version, homeOf(account))}`] : []),
      ].join("\n");
    });
    const has = (what: "more" | "cut" | "otherDays" | "strangeZone") => read.some(({ read: each }) => each[what]);
    const unread = read.reduce((sum, { read: each }) => sum + each.unread, 0);
    return said([
      rows.length ? `Times are those of ${account.timeZone}.` : `No events from ${from} to ${to}${text?.trim() ? " with that text" : ""}.`, ...rows,
      ...(found.length > kept.length || has("more") ? [`There are more than ${mostEvents} events. These are the first. Ask for fewer days.`] : []),
      ...(has("cut") ? ["An event repeats so often that not all of its times are listed."] : []),
      ...(has("otherDays") ? ["Some events also take place on single further days that are not listed."] : []),
      ...(has("strangeZone") ? [`Some events name a time zone that is not known here. Their times were taken for those of ${account.timeZone}.`] : []),
      ...(unread ? [unread === 1 ? "One event could not be read." : `${unread} events could not be read.`] : []), ...problems,
    ].join("\n"));
  },
});

const addEvent = tool({
  name: "add_event", description: "Adds an event without guests to the user's calendar.", looks: false, quiet: false, asksItself: false,
  parameters: z.object({
    title, start: start.describe("YYYY-MM-DD HH:MM in the user's time zone, or a day for whole days."), end: end.describe("As start. Of whole days the last one."),
    calendar: z.string().max(300).optional().describe("Its name. Needed when there are several."), place: place.optional(), notes: notes.optional(),
  }),
  run: async (args, account, talk) => {
    const time = timeFrom(args.start, args.end, null, account.timeZone) as EventTime;
    const calendars = await collectionsOf(account.dav("calendar"), "calendar");
    const wanted = args.calendar === undefined ? undefined : oneLine(args.calendar).toLowerCase();
    const calendar = wanted === undefined ? (calendars.length === 1 ? calendars[0] : undefined) : calendars.find(({ name }) => oneLine(name).toLowerCase() === wanted);
    if (!calendars.length) throw new UserError("unavailable", "This account has no calendar for events.");
    if (!calendar) throw new UserError("invalid", `${wanted === undefined ? "Say which calendar" : "There is no calendar with that name"}. There are: ${calendars.slice(0, most.calendars).map(({ name }) => line(name)).join(", ")}.`);
    const uid = newId(), name = oneLine(args.title);
    const id = await store(account, calendar, `${calendar.url}${uid}.ics`, newEvent(uid, { title: name, time, place: args.place?.trim(), notes: args.notes?.trim() }, Date.now()), { "if-none-match": "*" }, talk);
    return said(`Added to ${line(calendar.name)}: ${shown(spanOf(time), account.timeZone)} (${account.timeZone}): ${line(name)}\nid: ${id}`);
  },
});

const changeEvent = tool({
  name: "change_event", description: "Changes an event. Give only what changes.", looks: false, quiet: false, asksItself: false,
  parameters: z.object({
    id: eventId, title: title.optional(), start: start.optional().describe("YYYY-MM-DD HH:MM in the user's time zone, or a day. Without end, the event keeps its length."), end: end.optional().describe("As start. Of whole days the last one."),
    calendar: z.string().max(300).optional().describe("Only the one it is in. Events cannot be moved to another."), place: place.optional().describe("Empty to remove it."), notes: notes.optional().describe("Empty to remove them. Replaces all of them."),
  }),
  run: async ({ id, calendar, ...args }, account, talk) => {
    const nothing = Object.values(args).every((value) => value === undefined);
    if (nothing && calendar === undefined) throw new UserError("invalid", "Say what is to change.");
    const { place: where, text, version, event } = await find(account, id);
    if (calendar !== undefined && oneLine(calendar).toLowerCase() !== oneLine(where.collection.name).toLowerCase()) throw new UserError("refused", "An event cannot be moved to another calendar from here. Move it in your calendar program.");
    if (nothing) throw new UserError("invalid", "It is in that calendar already. Say what else is to change.");
    const time = timeFrom(args.start, args.end, event, account.timeZone);
    const name = args.title === undefined ? undefined : oneLine(args.title);
    const next = await store(account, where.collection, where.url, changedEvent(text, { title: name, time, place: args.place?.trim(), notes: args.notes?.trim() }, Date.now()), { "if-match": version }, talk);
    return said(`Changed: ${shown(time ? spanOf(time) : event, account.timeZone)} (${account.timeZone}): ${line(name ?? event.title) || "(no title)"}\nid: ${next}`);
  },
});

const deleteEvent = tool({
  name: "delete_event", description: "Deletes an event. The user decides.", looks: false, quiet: false, asksItself: true,
  parameters: z.object({ id: eventId }),
  run: async ({ id }, account, talk) => {
    const { place: where, version, event } = await find(account, id);
    const answer = await talk.ask({
      kind: "permission", tool: "call_tool", title: "Delete this event?", subject: [line(event.title) || "(no title)", `${shown(event, account.timeZone)} (${account.timeZone})`, `Calendar: ${line(where.collection.name)}`].join("\n"), subjectKind: "text",
      reason: "It cannot be brought back from here.", rule: null, destructive: true,
    });
    if (answer.kind !== "permission" || !answer.allow) return { ...said(`The user did not allow this.${answer.kind === "permission" && answer.feedback ? ` They said: ${answer.feedback}` : ""}`), isError: true };
    talk.signal.throwIfAborted();
    // Only the version that stood on the card.
    check(await account.dav("calendar").request("DELETE", where.url, { headers: { "if-match": version } }), part, { gone, changed });
    return said(`Deleted: ${line(event.title) || "(no title)"}`);
  },
});

export const calendarTools: AccountTool[] = [listEvents, addEvent, changeEvent, deleteEvent];

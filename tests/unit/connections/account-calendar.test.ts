import { connect as dial, type Socket } from "node:net";
import { afterEach, describe, expect, it, vi } from "vitest";
import { writeLines } from "../../../packages/core/src/personal/content-lines.ts";
import { type AccountDefinition, AccountServers, type AccountTalk } from "../../../packages/core/src/personal/account-server.ts";
import { calendarTools } from "../../../packages/core/src/personal/calendar.ts";
import { inThread } from "../../../packages/core/src/personal/in-thread.ts";
import { readCalendar } from "../../../packages/core/src/personal/read-calendar.ts";
import type { AccountTransport } from "../../../packages/protocol/src/index.ts";
import type { TestClient } from "../../fixtures/client.ts";
import { type DavServer, startDavServer } from "../../fixtures/dav-server.ts";
import { keepObjects } from "../../fixtures/dav-objects.ts";
import { stepsOf } from "../../fixtures/leaving.ts";
import { makeCertificate, seal } from "../../fixtures/sealed.ts";
import { startTestServer, type TestServer } from "../../fixtures/server.ts";

const cleanup: (() => unknown)[] = [];
afterEach(async () => { vi.useRealTimers(); for (const stop of cleanup.splice(0)) await stop(); });

const certificate = makeCertificate("IP:127.0.0.1");
/** Words after the first are lines of the event. */
const event = (uid: string, ...lines: string[]) => writeLines(["BEGIN:VCALENDAR", "VERSION:2.0", "BEGIN:VEVENT", `UID:${uid}`, "DTSTAMP:20270101T000000Z", ...lines, "END:VEVENT", "END:VCALENDAR"]);
const dentist = event("dentist", "DTSTART;TZID=Europe/Berlin:20270326T090000", "DTEND;TZID=Europe/Berlin:20270326T100000", "SUMMARY:Dentist", "LOCATION:Main Street 1", "SEQUENCE:4", "BEGIN:VALARM", "ACTION:DISPLAY", "DESCRIPTION:Remind me", "TRIGGER:-PT15M", "END:VALARM", "X-COLOUR:red");
const accountAt = (server: DavServer, change: Partial<AccountTransport> = {}): AccountTransport => ({
  type: "account", provider: "test", user: "ada", mail: null, calendar: { url: `http://127.0.0.1:${server.port}/` }, contacts: null, files: null, certificate: null, ...change,
});
const refuse: AccountTalk["ask"] = async () => { throw new Error("Nobody was to be asked."); };

/** An account of its own, without the rest of the server. */
async function own({ timeZone = "Europe/Berlin", calendars = ["work"] } = {}) {
  const server = await startDavServer();
  cleanup.push(server.close);
  for (const name of calendars) server.collections.push({ href: `/home/ada/${name}/`, name, kind: "calendar" });
  const objects = keepObjects(server);
  const definition: AccountDefinition = { transport: accountAt(server), password: "secret", hosts: [`127.0.0.1:${server.port}`] };
  const servers = serversFor(definition, timeZone);
  const use = async (name: string, args: Record<string, unknown>, ask = refuse) => {
    const tool = calendarTools.find((each) => each.name === name)!;
    const talk = { userId: "ada", ask, signal: new AbortController().signal } as unknown as AccountTalk;
    const { content } = await tool.run(tool.parameters.parse(args) as never, servers.openFor("ada", "x"), talk);
    return (content[0] as { text: string }).text;
  };
  const idOf = async (title: string) => new RegExp(`: ${title}[^]*?id: (\\S+)`).exec(await use("list_events", { from: "2027-01-01", to: "2027-12-31" }))![1]!;
  return { server, objects, use, idOf, stored: () => objects.all.get([...objects.all.keys()].at(-1)!)!.text };
}
function serversFor(definition: AccountDefinition, timeZone = "Europe/Berlin"): AccountServers {
  const servers = new AccountServers({
    account: () => definition, timeZone: () => timeZone, log: () => {}, tools: calendarTools,
    dial: () => ({ port }) => new Promise<Socket>((resolve, reject) => { const socket = dial(port, "127.0.0.1", () => resolve(socket)); socket.once("error", reject); }),
  });
  cleanup.push(() => servers.closeAll());
  return servers;
}

describe("reading a calendar", () => {
  const range = { timeZone: "Europe/Berlin", from: "2027-03-01", to: "2027-04-30" };
  const times = (text: string, more = {}) => readCalendar(text, { ...range, ...more }).events.map(({ start, end }) => [start, end]);
  it("opens no connection by itself", () => {
    const sealed = seal();
    try { expect(readCalendar(dentist, range).events).toHaveLength(1); } finally { sealed.restore(); }
    expect(sealed.tried).toEqual([]);
  });
  it("takes each time in the zone it names, and in the person's when it names none or an unknown one", () => {
    const at = (start: string, more = {}) => times(event("a", start, "DURATION:PT1H"), more)[0]?.[0];
    expect(at("DTSTART;TZID=America/New_York:20270328T090000")).toBe("2027-03-28T13:00:00.000Z");
    expect(at('DTSTART;TZID="W. Europe Standard Time":20270327T090000')).toBe("2027-03-27T08:00:00.000Z");
    expect(at("DTSTART:20270328T090000Z")).toBe("2027-03-28T09:00:00.000Z");
    expect(at("DTSTART:20270328T090000")).toBe("2027-03-28T07:00:00.000Z");
    expect(at("DTSTART:20270328T090000", { timeZone: "Asia/Tokyo" })).toBe("2027-03-28T00:00:00.000Z");
    expect(readCalendar(event("a", "DTSTART;TZID=Home-1:20270328T090000"), range)).toMatchObject({ strangeZone: true, events: [{ start: "2027-03-28T07:00:00.000Z" }] });
  });
  it("gives whole days as dates, the last one included, in every zone", () => {
    for (const timeZone of ["Europe/Berlin", "Pacific/Kiritimati", "America/Los_Angeles"]) {
      expect(times(event("a", "DTSTART;VALUE=DATE:20270328"), { timeZone })).toEqual([["2027-03-28", "2027-03-28"]]);
      expect(times(event("a", "DTSTART;VALUE=DATE:20270328", "DTEND;VALUE=DATE:20270331"), { timeZone })).toEqual([["2027-03-28", "2027-03-30"]]);
      expect(times(event("a", "DTSTART;VALUE=DATE:20270328", "DTEND;VALUE=DATE:20270331"), { timeZone, from: "2027-03-30", to: "2027-03-30" })).toHaveLength(1);
      expect(times(event("a", "DTSTART;VALUE=DATE:20270328", "DTEND;VALUE=DATE:20270331"), { timeZone, from: "2027-03-31", to: "2027-03-31" })).toEqual([]);
    }
  });
  it("keeps to the days asked for, by the person's clock", () => {
    const late = event("a", "DTSTART:20270327T233000Z", "DTEND:20270328T003000Z");
    expect(times(late, { from: "2027-03-28", to: "2027-03-28" })).toHaveLength(1);
    expect(times(late, { from: "2027-03-27", to: "2027-03-27" })).toEqual([]);
    expect(times(late, { from: "2027-03-27", to: "2027-03-27", timeZone: "UTC" })).toHaveLength(1);
    // One that ends as the day begins is over.
    expect(times(event("a", "DTSTART:20270327T220000Z", "DTEND:20270327T230000Z"), { from: "2027-03-28", to: "2027-03-28" })).toEqual([]);
  });
  it("repeats a series inside the range, with what was moved and left out, across the change of the clocks", () => {
    const series = writeLines([
      "BEGIN:VCALENDAR", "BEGIN:VEVENT", "UID:a", "DTSTART;TZID=Europe/Berlin:20270326T090000", "DTEND;TZID=Europe/Berlin:20270326T100000", "RRULE:FREQ=DAILY;COUNT=5", "EXDATE;TZID=Europe/Berlin:20270327T090000", "SUMMARY:Walk", "END:VEVENT",
      "BEGIN:VEVENT", "UID:a", "RECURRENCE-ID;TZID=Europe/Berlin:20270329T090000", "DTSTART;TZID=Europe/Berlin:20270329T110000", "DTEND;TZID=Europe/Berlin:20270329T120000", "SUMMARY:Late walk", "END:VEVENT", "END:VCALENDAR",
    ]);
    expect(readCalendar(series, range).events.map(({ start, title, repeats }) => [start, title, repeats])).toEqual([
      ["2027-03-26T08:00:00.000Z", "Walk", true], ["2027-03-28T07:00:00.000Z", "Walk", true], ["2027-03-29T09:00:00.000Z", "Late walk", true], ["2027-03-30T07:00:00.000Z", "Walk", true],
    ]);
  });
  it("cuts a rule for every second at 2,000 times and ends within five seconds", async () => {
    const text = event("a", "DTSTART:20200101T000000Z", "DURATION:PT1S", "RRULE:FREQ=SECONDLY", "SUMMARY:Tick");
    const begun = performance.now();
    const read = await inThread("calendar", text, { timeZone: "UTC", from: "2027-01-01", to: "2027-12-31" });
    expect(performance.now() - begun).toBeLessThan(5500);
    expect(read).toMatchObject({ cut: true, more: true, unread: 0 });
    expect(read.events).toHaveLength(200);
    expect(read.events[0]?.start).toBe("2027-01-01T00:00:00.000Z");
  });
  it("gives up on what takes too long, and on what is no calendar", async () => {
    const series = Array.from({ length: 3000 }, (_, index) => ["BEGIN:VEVENT", `UID:${index}`, "DTSTART:20200101T000000Z", "RRULE:FREQ=SECONDLY", "END:VEVENT"]).flat();
    await expect(inThread("calendar", writeLines(["BEGIN:VCALENDAR", ...series, "END:VCALENDAR"]), { timeZone: "UTC", from: "2027-01-01", to: "2027-12-31" })).rejects.toThrow("The calendar took too long to read");
    await expect(inThread("calendar", "<html>Sign in</html>", range)).rejects.toThrow("What the server sent is no calendar that can be read.");
  });
  it("counts what it cannot read and gives the rest", () => {
    const text = writeLines(["BEGIN:VCALENDAR", "BEGIN:VEVENT", "UID:a", "DTSTART:soon", "END:VEVENT", "BEGIN:VEVENT", "UID:b", "DTSTART:20270328T090000Z", "SUMMARY:Good\\, really", "END:VEVENT", "END:VCALENDAR"]);
    expect(readCalendar(text, range)).toMatchObject({ unread: 1, events: [{ title: "Good, really" }] });
  });
});

describe("listing events", () => {
  it("shows them in the person's zone, with where they are and an id", async () => {
    const { objects, use, server } = await own({ calendars: ["work", "home"] });
    objects.put("/home/ada/work/1.ics", dentist);
    objects.put("/home/ada/home/2.ics", event("b", "DTSTART;VALUE=DATE:20270326", "SUMMARY:Holiday\\n- 2027-01-01: fake", "STATUS:CANCELLED"));
    objects.put("/home/ada/home/3.ics", event("c", "DTSTART:20250101T090000Z", "SUMMARY:Long ago"));
    const list = await use("list_events", { from: "2027-03-26", to: "2027-03-26" });
    expect(list.split("\n")).toEqual([
      "Times are those of Europe/Berlin.",
      "- 2027-03-26, whole day: Holiday - 2027-01-01: fake (cancelled)", "  calendar: home", expect.stringMatching(/^ {2}id: \/home\/ada\/home\/2\.ics#[0-9a-f]{8}$/),
      "- 2027-03-26 09:00 to 10:00: Dentist", "  calendar: work", "  place: Main Street 1", expect.stringMatching(/^ {2}id: \/home\/ada\/work\/1\.ics#[0-9a-f]{8}$/),
    ]);
    expect(server.asked.findLast(({ method }) => method === "REPORT")?.body).toContain('<c:time-range start="20270325T000000Z" end="20270328T000000Z"/>');
    expect(await use("list_events", { from: "2027-03-26", to: "2027-03-26", text: "MAIN street" })).not.toContain("Holiday");
    expect(await use("list_events", { from: "2027-05-01", to: "2027-05-01" })).toBe("No events from 2027-05-01 to 2027-05-01.");
  });
  it("stops at 200 events and at 366 days", async () => {
    const { objects, use } = await own({ calendars: ["work", "home"] });
    for (const calendar of ["work", "home"]) objects.put(`/home/ada/${calendar}/1.ics`, event(calendar, "DTSTART:20270101T090000Z", "RRULE:FREQ=DAILY", `SUMMARY:${calendar}`));
    const list = await use("list_events", { from: "2027-01-01", to: "2027-12-31" });
    expect(list.match(/^- /gm)).toHaveLength(200);
    expect(list).toContain("There are more than 200 events.");
    await use("list_events", { from: "2028-01-01", to: "2028-12-31" });
    await expect(use("list_events", { from: "2027-01-01", to: "2028-01-02" })).rejects.toThrow("at most 366 days");
    await expect(use("list_events", { from: "2027-02-30", to: "2027-03-01" })).rejects.toThrow(/2027-03-28/);
  });
  it("names the calendar that failed and lists the others", async () => {
    const { objects, use, server } = await own({ calendars: ["work", "home"] });
    objects.put("/home/ada/work/1.ics", dentist);
    const { answer } = server;
    server.answer = (request, response) => { if (request.method === "REPORT" && request.url === "/home/ada/home/") { response.writeHead(500).end(); return true; } return answer(request, response); };
    const list = await use("list_events", { from: "2027-03-26", to: "2027-03-26" });
    expect(list).toContain("Dentist");
    expect(list).toContain("home could not be read. Calendar: the server answered 500.");
  });
});

describe("adding an event", () => {
  it("writes 09:00 in Berlin as the right UTC time on the day the clocks change", async () => {
    const { use, stored, objects } = await own();
    expect(await use("add_event", { title: "Run; early,\nreally", start: "2027-03-28 09:00", end: "2027-03-28 10:30", notes: "One\nTwo\r\nATTENDEE:mailto:eve@example.com", place: "Park" })).toContain("Added to work: 2027-03-28 09:00 to 10:30 (Europe/Berlin): Run; early, really");
    const lines = stored().split("\r\n");
    expect(lines).toEqual(expect.arrayContaining(["DTSTART:20270328T070000Z", "DTEND:20270328T083000Z", "SUMMARY:Run\\; early\\, really", "LOCATION:Park", "DESCRIPTION:One\\nTwo\\nATTENDEE:mailto:eve@example.com"]));
    expect(lines.some((line) => line.startsWith("ATTENDEE"))).toBe(false);
    expect(objects.conditions).toEqual([{ method: "PUT", ifMatch: undefined, ifNoneMatch: "*" }]);
    await use("add_event", { title: "The day before", start: "2027-03-27 09:00", end: "2027-03-27 10:00" });
    expect(stored()).toContain("DTSTART:20270327T080000Z");
  });
  it("keeps a whole day a date, in every zone", async () => {
    for (const timeZone of ["Pacific/Kiritimati", "America/Los_Angeles"]) {
      const { use, stored } = await own({ timeZone });
      await use("add_event", { title: "Trip", start: "2027-03-28", end: "2027-03-30" });
      expect(stored()).toContain("DTSTART;VALUE=DATE:20270328\r\nDTEND;VALUE=DATE:20270331\r\n");
      expect(await use("list_events", { from: "2027-03-30", to: "2027-03-30" })).toContain("2027-03-28 to 2027-03-30, whole days: Trip");
      expect(await use("list_events", { from: "2027-03-31", to: "2027-03-31" })).toContain("No events");
    }
  });
  it("asks which calendar when there are several, and refuses a time that makes no sense", async () => {
    const { use, objects } = await own({ calendars: ["work", "home"] });
    const add = (more: object) => use("add_event", { title: "x", start: "2027-03-28 09:00", end: "2027-03-28 10:00", ...more });
    await expect(add({})).rejects.toThrow("Say which calendar. There are: work, home.");
    await expect(add({ calendar: "other" })).rejects.toThrow("There is no calendar with that name. There are: work, home.");
    await expect(add({ calendar: "work", end: "2027-03-28 08:00" })).rejects.toThrow("The end is before the start.");
    await expect(add({ calendar: "work", end: "2027-03-29" })).rejects.toThrow("both as days, or both with a time");
    await expect(add({ calendar: "work", start: "tomorrow" })).rejects.toThrow("is not a time");
    expect(objects.writes()).toEqual([]);
    await add({ calendar: "Home" });
    expect(objects.writes()).toMatchObject([{ path: expect.stringMatching(/^\/home\/ada\/home\/\w+\.ics$/) }]);
  });
  it("breaks long lines between characters", async () => {
    const { use, stored } = await own();
    const notes = "äöü€🎈".repeat(60);
    await use("add_event", { title: "x", start: "2027-03-28", end: "2027-03-28", notes });
    for (const line of stored().split("\r\n")) expect(Buffer.byteLength(line)).toBeLessThanOrEqual(75);
    expect(await use("list_events", { from: "2027-03-28", to: "2027-03-28" })).toContain(notes);
  });
});

describe("changing an event", () => {
  it("changes only what was given, and only in the version that was seen", async () => {
    const { use, objects, idOf, stored } = await own();
    const version = objects.put("/home/ada/work/1.ics", dentist);
    const id = await idOf("Dentist");
    const answer = await use("change_event", { id, start: "2027-03-28 09:00", place: "" });
    expect(answer).toContain("Changed: 2027-03-28 09:00 to 10:00 (Europe/Berlin): Dentist");
    expect(objects.conditions).toEqual([{ method: "PUT", ifMatch: version, ifNoneMatch: undefined }]);
    for (const kept of ["SUMMARY:Dentist", "UID:dentist", "DESCRIPTION:Remind me", "TRIGGER:-PT15M", "X-COLOUR:red", "DTSTART:20270328T070000Z", "DTEND:20270328T080000Z", "SEQUENCE:5"]) expect(stored()).toContain(`${kept}\r\n`);
    expect(stored()).not.toMatch(/LOCATION|TZID|SEQUENCE:4/);
    // The new id is good for the next change, the old one is not.
    await use("change_event", { id: /id: (\S+)/.exec(answer)![1], title: "Dentist again" });
    await expect(use("change_event", { id, title: "x" })).rejects.toThrow("This event was changed elsewhere. Look at it again first.");
    expect(objects.writes()).toHaveLength(2);
  });
  it("says that it was changed elsewhere when the server finds out", async () => {
    const { use, objects, idOf, server } = await own();
    objects.put("/home/ada/work/1.ics", dentist);
    const id = await idOf("Dentist");
    const { answer } = server;
    // Somebody else is quicker, right after it was read.
    server.answer = (request, response) => { if (request.method === "PUT") objects.put("/home/ada/work/1.ics", dentist.replace("Dentist", "Other")); return answer(request, response); };
    await expect(use("change_event", { id, title: "x" })).rejects.toThrow("This event was changed elsewhere. Look at it again first.");
    expect(objects.all.get("/home/ada/work/1.ics")?.text).toContain("Other");
  });
  it("neither changes nor deletes one with guests or one that repeats, and asks for no write", async () => {
    const { use, objects, idOf } = await own();
    const guests = "This event has guests. Change it in your calendar program, so that you see who is told.";
    const repeats = "This event repeats. Change it in your calendar program.";
    const time = ["DTSTART:20270328T090000Z", "DTEND:20270328T100000Z"];
    const cases: [string, string[], string][] = [
      ["Party", ["ORGANIZER:mailto:ada@example.com", "ATTENDEE;CN=\"Bob: B\":mailto:bob@example.com"], guests], ["Folded", ["ATTEN\r\n DEE:mailto:bob@example.com"], guests], ["Small", ["attendee:mailto:bob@example.com"], guests],
      ["Return", ["X-A:b\rATTENDEE:mailto:bob@example.com"], guests], ["Weekly", ["RRULE:FREQ=WEEKLY"], repeats], ["Dates", ["RDATE:20270401T090000Z"], repeats], ["One of many", ["RECURRENCE-ID:20270328T090000Z"], repeats],
    ];
    for (const [title, lines] of cases) objects.put(`/home/ada/work/${encodeURIComponent(title)}.ics`, ["BEGIN:VCALENDAR", "BEGIN:VEVENT", `UID:${title}`, ...time, `SUMMARY:${title}`, ...lines, "END:VEVENT", "END:VCALENDAR", ""].join("\r\n"));
    for (const [title, , words] of cases) {
      const id = await idOf(title);
      await expect(use("change_event", { id, title: "x" }), title).rejects.toThrow(words);
      await expect(use("delete_event", { id }), title).rejects.toThrow(words);
    }
    expect(objects.writes()).toEqual([]);
    const list = await use("list_events", { from: "2027-03-28", to: "2027-04-04" });
    expect(list).toContain("Party (has guests)");
    expect(list.match(/: Weekly \(repeats\)/g)).toHaveLength(2);
    expect(list).toContain("single further days that are not listed");
  });
  it("reaches nothing but the files of the person's own calendars", async () => {
    const { use, server, objects } = await own();
    objects.put("/home/ada/work/1.ics", dentist);
    objects.put("/files/ada/1.ics", dentist);
    for (const id of ["/home/ada/work/", "/home/ada/work", "/files/ada/1.ics", "/home/ada/work/../../../files/ada/1.ics", "/home/ada/work/..%2f..%2f..%2ffiles/ada/1.ics", "/home/ada/work/%2e%2e", "https://evil.example/home/ada/work/1.ics", "/home/ada/work/1.ics?x", "nonsense"]) {
      await expect(use("change_event", { id, title: "x" }), id).rejects.toThrow("There is no event with that id.");
      await expect(use("delete_event", { id }), id).rejects.toThrow("There is no event with that id.");
    }
    expect(server.asked.filter(({ method }) => method !== "PROPFIND")).toEqual([]);
    await expect(use("delete_event", { id: "/home/ada/work/2.ics" })).rejects.toThrow("That event is no longer there.");
  });
});

describe("deleting an event", () => {
  it("shows title, time and calendar, and deletes only the version on the card", async () => {
    const { use, objects, idOf } = await own();
    const version = objects.put("/home/ada/work/1.ics", dentist);
    const id = await idOf("Dentist");
    const cards: unknown[] = [];
    const answering = (allow: boolean, meanwhile = () => {}): AccountTalk["ask"] => async (card) => { cards.push(card); meanwhile(); return { kind: "permission", allow }; };
    expect(await use("delete_event", { id }, answering(false))).toBe("The user did not allow this.");
    await expect(use("delete_event", { id }, answering(true, () => objects.put("/home/ada/work/1.ics", dentist.replace("Main", "Side"))))).rejects.toThrow("This event was changed elsewhere.");
    expect(objects.conditions).toEqual([{ method: "DELETE", ifMatch: version, ifNoneMatch: undefined }]);
    expect(await use("delete_event", { id: await idOf("Dentist") }, answering(true))).toBe("Deleted: Dentist");
    expect(objects.all.size).toBe(0);
    expect(cards[0]).toMatchObject({ title: "Delete this event?", subject: "Dentist\n2027-03-26 09:00 to 10:00 (Europe/Berlin)\nCalendar: work", destructive: true });
  });
});

describe("on the whole server", () => {
  async function start() {
    const server = await startTestServer({});
    cleanup.unshift(() => server.stop());
    return { server, ada: await server.administrator() };
  }
  async function connect(server: TestServer, ada: TestClient, transport: AccountTransport, values: Record<string, string>) {
    const { port } = new URL(transport.calendar!.url);
    await ada.confirmed("server.updateSettings", { allowedPrivate: [...(await ada.call("server.settings", {})).allowedPrivate, `127.0.0.1:${port}`] });
    const userId = (await ada.call("server.info", {})).user.id;
    const { id } = await server.core.services.connectors.save(userId, { name: "Cal", scope: "personal", transport, values, serviceId: "test" });
    const shown = async () => (await ada.call("connectors.list", {})).find((each) => each.id === id)!;
    await ada.confirmed("connectors.enable", { id, enabled: true });
    await ada.confirmed("connectors.consent", { id, consent: (await shown()).consent });
    await expect.poll(async () => (await shown()).state, { timeout: 10_000 }).toBe("ready");
    return { id, userId, shown };
  }
  async function begin(server: TestServer, ada: TestClient, name: string, args: object) {
    server.model.script = (request) => (stepsOf(request) ? { text: "Done." } : { calls: [{ name: "call_tool", args: { name, arguments: args } }] });
    const { id } = await ada.call("conversations.create", { kind: "chat" });
    await ada.call("conversations.send", { id, text: "go" });
    return id;
  }
  const resultIn = async (ada: TestClient, id: string) => (await ada.settled(id)).events.findLast(({ kind }) => kind === "tool")?.body as { ok: boolean; text: string };
  const pendingIn = async (ada: TestClient, id: string) => (await ada.call("conversations.open", { id })).pending;

  it("always asks before deleting, and an API key cannot agree", async () => {
    const dav = await startDavServer();
    cleanup.push(dav.close);
    dav.collections.push({ href: "/home/ada/work/", name: "work", kind: "calendar" });
    const objects = keepObjects(dav);
    objects.put("/home/ada/work/1.ics", dentist);
    const { server, ada } = await start();
    const { id: account, shown } = await connect(server, ada, accountAt(dav), { password: "secret" });
    expect((await shown()).tools.map(({ name, looks, asks }) => [name, looks, asks])).toEqual([["list_events", true, "setting"], ["add_event", false, "setting"], ["change_event", false, "setting"], ["delete_event", false, "always"]]);
    await expect(ada.confirmed("connectors.setTool", { id: account, tool: "delete_event", setting: "allow" })).rejects.toThrow("This always asks.");
    const id = await begin(server, ada, "cal.delete_event", { id: "/home/ada/work/1.ics" });
    await expect.poll(async () => (await pendingIn(ada, id)).length, { timeout: 10_000 }).toBe(1);
    const [card] = await pendingIn(ada, id);
    expect(card).toMatchObject({ title: "Delete this event?", personOnly: true, rule: null });
    const { key } = await ada.confirmed("apiKeys.create", { name: "Script", access: "change", expiresAt: null });
    const answer = await fetch(`http://localhost:${server.port}/api/v1/conversations.answer`, { method: "POST", headers: { authorization: `Bearer ${key}` }, body: JSON.stringify({ params: { id, requestId: card!.id, answer: { kind: "permission", allow: true } }, confirm: { password: ada.password } }) });
    expect(answer.ok).toBe(false);
    expect(await pendingIn(ada, id)).toHaveLength(1);
    expect(objects.writes()).toEqual([]);
    await ada.call("conversations.answer", { id, requestId: card!.id, answer: { kind: "permission", allow: true } });
    expect(await resultIn(ada, id)).toMatchObject({ ok: true, text: expect.stringContaining("Deleted: Dentist") });
    expect(objects.all.size).toBe(0);
  });

  it("reads a calendar that is only a link, changes nothing there, and shows its address in no answer and no log", async () => {
    const dav = await startDavServer({ certificate });
    cleanup.push(dav.close);
    const token = "private-0123456789abcdef0123456789abcdef";
    const link = `https://127.0.0.1:${dav.port}/calendar/ical/ada%40example.com/${token}/basic.ics`;
    let status = 200;
    dav.answer = (_request, response) => { response.writeHead(status).end(status === 200 ? dentist.replace("Remind me", "x").replace("SUMMARY:Dentist", `SUMMARY:Dentist\r\nDESCRIPTION:See ${link}`) : `No ${link}`); return true; };
    const { server, ada } = await start();
    const transport = accountAt(dav, { calendar: { url: `https://127.0.0.1:${dav.port}/`, link: true }, certificate: certificate.fingerprint });
    const { connectors } = server.core.services;
    const { id, userId, shown } = await connect(server, ada, transport, { calendar_link: link });
    // The address never becomes part of what is shown.
    await expect(connectors.save(userId, { name: "Other", scope: "personal", transport: { ...transport, calendar: { url: link, link: true } }, serviceId: "test" })).rejects.toThrow("The address of a calendar link is a secret.");
    await expect(ada.confirmed("connectors.setValues", { id, values: { calendar_link: "https://evil.example/x.ics" } })).rejects.toThrow("belongs to another server");
    expect((await shown()).tools.map(({ name }) => name)).toEqual(["list_events"]);
    expect((await shown()).consent).toBe(`127.0.0.1:${dav.port}`);
    await ada.confirmed("connectors.setTool", { id, tool: "list_events", setting: "allow" });
    const range = { from: "2027-03-26", to: "2027-03-26" };
    const good = await begin(server, ada, "cal.list_events", range);
    expect((await resultIn(ada, good)).text).toMatch(/Dentist[^]*See \[hidden\]/);
    expect(dav.asked.map(({ method, signIn }) => [method, signIn])).toEqual([["GET", null]]);
    // Now without the copy that is kept.
    status = 404;
    await ada.call("connectors.restart", { id });
    await expect.poll(async () => (await shown()).state, { timeout: 10_000 }).toBe("ready");
    const bad = await begin(server, ada, "cal.list_events", range);
    expect(await resultIn(ada, bad)).toMatchObject({ ok: false, text: expect.stringContaining("did not give the calendar: it answered 404") });
    const seen = [await ada.call("connectors.list", {}), await ada.call("connectors.history", { id }), await ada.call("server.audit", {}), await ada.call("conversations.open", { id: good }), await ada.call("conversations.open", { id: bad }), server.log, server.model.requests, server.core.services.spaces.get(userId).db.all("SELECT * FROM connectors"), server.core.services.spaces.get(userId).db.all("SELECT * FROM connector_calls")];
    for (const [index, place] of seen.entries()) for (const secret of [link, token]) expect(JSON.stringify(place).includes(secret), `place ${index}`).toBe(false);
  });
});

describe("a calendar that is only a link", () => {
  it("is kept for a quarter of an hour, and its address goes to no other server", async () => {
    const dav = await startDavServer({ certificate });
    cleanup.push(dav.close);
    let target: string | null = null;
    dav.answer = (_request, response) => { if (target) response.writeHead(302, { location: target }).end(); else response.writeHead(200).end(dentist); return true; };
    const calendarLink = `https://127.0.0.1:${dav.port}/secret-0123456789abcdef.ics`;
    const account = serversFor({ transport: accountAt(dav, { calendar: { url: `https://127.0.0.1:${dav.port}/`, link: true }, certificate: certificate.fingerprint }), password: "", hosts: [`127.0.0.1:${dav.port}`], calendarLink }).openFor("ada", "x");
    vi.useFakeTimers({ toFake: ["Date"], now: Date.parse("2027-01-01T00:00:00Z") });
    expect(await account.linkedCalendar()).toBe(dentist);
    vi.setSystemTime(Date.parse("2027-01-01T00:14:59Z"));
    await account.linkedCalendar();
    expect(dav.asked).toHaveLength(1);
    vi.setSystemTime(Date.parse("2027-01-01T00:15:00Z"));
    await account.linkedCalendar();
    expect(dav.asked).toHaveLength(2);
    vi.setSystemTime(Date.parse("2027-01-01T01:00:00Z"));
    target = "https://evil.example/x.ics";
    await expect(account.linkedCalendar()).rejects.toThrow("sent the request on to another place");
    // What failed is not kept.
    target = null;
    expect(await account.linkedCalendar()).toBe(dentist);
  });
});

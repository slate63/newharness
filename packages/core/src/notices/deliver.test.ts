import type { Params } from "@newharness/protocol";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createHarness } from "../../../../tests/fixtures/harness.ts";
import { Accounts } from "../accounts/accounts.ts";
import { writeAddress } from "../address/store.ts";
import type { Services } from "../server/services.ts";
import { newId, sha256 } from "../storage/ids.ts";
import { FileSecretStore } from "../storage/secrets.ts";
import { readServerSettings, writeServerSettings, writeServerValue } from "../storage/settings.ts";
import type { UserSpace } from "../users/space.ts";
import type { Channel, Message, Sent } from "./channel.ts";
import { Delivery, type Waiting } from "./deliver.ts";
import { deviceHandlers } from "./device-handlers.ts";
import { NoticeDevices, pauseAll } from "./devices.ts";
import type { AwayNotice, Notice } from "./notices.ts";

const seconds = (count: number) => vi.advanceTimersByTimeAsync(count * 1000);
const minutes = (count: number) => seconds(count * 60);
const nothing = { title: "NewHarness", body: "Something is waiting for you." };
const more = { title: "NewHarness", body: "More is waiting. Open the app." };
const failure: Sent = { ok: false, status: 500, problem: "It did not work: the server at ntfy.sh:443 answered 500." };
type Change = Omit<Params<"notices.updateDevice">, "id">;

describe("what is sent to a device", () => {
  let h: Awaited<ReturnType<typeof createHarness>>, s: Services, devices: NoticeDevices, delivery: Delivery, space: UserSpace, userId: string;
  let calls: { to: string; message: Message }[];
  let answer: (message: Message, signal: AbortSignal) => Promise<Sent> | Sent;
  const channel: Channel = { kind: "ntfy", send: async (to, message, signal) => { calls.push({ to: to.id, message }); return answer(message, signal); } };
  const make = () => new Delivery(s, devices, new Map([["ntfy", channel]]));
  const said = () => calls.map(({ message: { title, body } }) => ({ title, body }));
  const rows = () => s.db.all("SELECT * FROM notice_waiting ORDER BY id").map((row) => ({ due: Number(row.due_at), body: String(row.body), waiting: JSON.parse(String(row.body)) as Waiting }));
  const device = (change: Change = {}, of = userId) => {
    const user = s.accounts.user(of);
    if (!user) throw new Error("Nobody is there.");
    return devices.add({ user, sessionId: "s1", origin: "http://nas:8080" }, { kind: "ntfy", name: "Phone", url: "https://ntfy.sh" }).then(({ device: { id } }) => { devices.update(of, id, change); return id; });
  };
  const conversation = (over: object = {}) => h.create({ title: "Kitchen plan", ...over }, space).id;
  /** As it happens on a server: by the one who decides whether a person is told. */
  const tell = (conversationId: string | undefined, over: Partial<Notice> = {}) => {
    h.engine.notices.tell(space, { kind: "question", ...(conversationId ? { conversationId } : {}), title: "Kitchen plan", state: "It has a question for you.", text: "Red or blue?", ...over });
  };
  /** As if the server had been started again. */
  const restart = async (meanwhile = 0) => {
    delivery.close();
    await minutes(meanwhile);
    vi.setSystemTime(Date.now() + 1);
    delivery = make();
    delivery.start();
    await seconds(0);
  };

  beforeEach(async () => {
    h = await createHarness();
    const secrets = new FileSecretStore(h.dir);
    const accounts = new Accounts(h.server, secrets);
    const config = { log: (line: string) => h.log.push(line), origin: "http://localhost:8080", homeNetwork: true };
    s = { config, db: h.server, secrets, accounts, spaces: h.spaces, bus: h.bus, engine: h.engine, settings: () => readServerSettings(h.server) } as unknown as Services;
    writeServerValue(h.server, "notices", { push: false, hosts: [{ host: "ntfy.sh:443", home: false }] });
    ({ id: userId } = await accounts.create("ada", "correct horse battery", "administrator"));
    space = h.spaces.get(userId);
    devices = new NoticeDevices(s);
    calls = [];
    answer = () => ({ ok: true });
    vi.useFakeTimers({ now: new Date("2027-01-10T10:00:00Z"), toFake: ["Date", "setTimeout", "clearTimeout"] });
    h.engine.notices.connect(s);
    delivery = make();
    delivery.start();
  });
  afterEach(() => { delivery.close(); h.engine.notices.close(); vi.useRealTimers(); h.spaces.close(); h.tables.close(); });

  it("goes out after 15 seconds, once", async () => {
    const [id, there] = [await device({ text: "title" }), conversation()];
    tell(there);
    await seconds(14);
    expect(calls).toEqual([]);
    await seconds(1);
    expect(calls).toEqual([{ to: id, message: {
      title: "Kitchen plan", body: "It has a question for you.", link: `http://nas:8080/#/c/${there}`, kind: "question", conversationId: there, mark: sha256(there).slice(0, 32), at: "2027-01-10T10:00:15.000Z",
    } }]);
    expect(devices.list(userId, "")[0]).toMatchObject({ lastOkAt: "2027-01-10T10:00:15.000Z", problem: "" });
    await minutes(120);
    expect(calls).toHaveLength(1);
    expect(rows()).toEqual([]);
  });
  it("is nothing when somebody looked or answered, or when the conversation is deleted", async () => {
    await device();
    const [answered, deleted] = [conversation(), conversation()];
    tell(answered);
    tell(deleted);
    await seconds(10);
    h.engine.notices.seen(space, answered);
    space.deleteConversation(deleted);
    await seconds(10);
    expect([calls, rows()]).toEqual([[], []]);
  });
  it("is asked again before another try", async () => {
    await device();
    const there = conversation();
    answer = () => failure;
    tell(there);
    await seconds(15);
    h.engine.notices.seen(space, there);
    await minutes(60);
    expect(calls).toHaveLength(1);
  });

  it("says as much as was chosen for each device", async () => {
    const ids = [await device(), await device({ text: "title" }), await device({ text: "text" })];
    tell(conversation(), { kind: "job", state: "The job failed: connect 192.168.1.9 refused", text: "" });
    await seconds(15);
    expect(ids.map((id) => calls.filter(({ to }) => to === id).map(({ message: { title, body } }) => ({ title, body })))).toEqual([
      [nothing], [{ title: "Kitchen plan", body: "The job failed." }], [{ title: "Kitchen plan", body: "The job failed: connect 192.168.1.9 refused" }],
    ]);
  });
  it("is never a word of an incognito conversation, not even in the tables", async () => {
    await device({ text: "text" });
    tell(conversation({ incognito: true, title: "Zanzibar" }), { title: "Zanzibar", state: "It failed: zanzibar", text: "zanzibar" });
    expect(rows().map(({ waiting }) => waiting)).toEqual([expect.objectContaining({ private: true, words: { nothing } })]);
    expect(rows()[0]?.body).not.toMatch(/zanzibar|a conversation needs you/i);
    await seconds(15);
    expect(said()).toEqual([nothing]);
  });
  it("is the lower of what was chosen when it came and what is chosen now", async () => {
    const id = await device({ text: "text" });
    tell(conversation(), { text: "zanzibar" });
    devices.update(userId, id, { text: "title" });
    expect(rows()[0]?.body).not.toContain("zanzibar");
    devices.update(userId, id, { text: "nothing" });
    expect(rows()[0]?.waiting.words).toEqual({ nothing });
    // Choosing more again does not bring them back.
    devices.update(userId, id, { text: "text" });
    await seconds(15);
    devices.update(userId, id, { text: "nothing" });
    tell(conversation());
    devices.update(userId, id, { text: "text" });
    await seconds(15);
    expect(said()).toEqual([nothing, nothing]);
  });
  it("is no more than the device may say, whatever words wait for it", async () => {
    const id = await device({ text: "text" });
    const now = (text: string) => { s.db.run("UPDATE notice_devices SET body = replace(body, '\"text\":\"text\"', ?) WHERE id = ?", `"text":"${text}"`, id); };
    tell(conversation());
    now("nothing");
    expect(rows()[0]?.waiting.words.text).toBeDefined();
    await seconds(15);
    expect(said()).toEqual([nothing]);
  });
  it("does not get words back that were taken away while it was on its way", async () => {
    const id = await device({ text: "text" });
    answer = async () => { await new Promise((resolve) => { setTimeout(resolve, 5000); }); return failure; };
    tell(conversation(), { text: "zanzibar" });
    await seconds(16);
    devices.update(userId, id, { text: "nothing" });
    await seconds(5);
    expect(rows().map(({ waiting }) => [waiting.tries, waiting.words])).toEqual([[1, { nothing }]]);
  });

  it("leads to the right place, and each piece of news has a mark of its own", async () => {
    await device();
    tell(undefined, { kind: "server" });
    tell(undefined, { kind: "schedule" });
    await seconds(15);
    expect(calls.map(({ message: { kind, link, conversationId } }) => [kind, link, conversationId]).toSorted()).toEqual([["schedule", "http://nas:8080/", null], ["server", "http://nas:8080/#/settings/address", null]]);
    expect(new Set(calls.map(({ message }) => message.mark)).size).toBe(2);
    for (const { message } of calls) expect(message.mark).toMatch(/^[0-9a-f]{32}$/);
    // Once the server has an address with a certificate, that one.
    writeAddress(s.db, { current: { url: "https://ada.duckdns.org:8080", way: "name" } });
    const here = conversation();
    tell(here);
    await seconds(15);
    expect(calls.at(-1)?.message.link).toBe(`https://ada.duckdns.org:8080/#/c/${here}`);
    // One set where the server is started counts before that.
    Object.assign(s.config, { origin: "https://chat.example.org", homeNetwork: false });
    const there = conversation();
    tell(there);
    await seconds(15);
    expect(calls.at(-1)?.message.link).toBe(`https://chat.example.org/#/c/${there}`);
  });
  it("is only of the kinds that were chosen, also when they change meanwhile", async () => {
    const id = await device({ kinds: ["question", "job"] });
    tell(conversation(), { kind: "schedule" });
    expect(rows()).toEqual([]);
    tell(conversation(), { kind: "job" });
    devices.update(userId, id, { kinds: ["question"] });
    await seconds(15);
    expect(calls).toEqual([]);
  });
  it("goes to the person's own devices only", async () => {
    const { id: bob } = await s.accounts.create("bob", "correct horse battery", "member");
    await device({}, bob);
    tell(conversation());
    await seconds(15);
    expect([calls, rows()]).toEqual([[], []]);
  });

  describe("in quiet hours", () => {
    const quiet = { from: "22:00", to: "07:00", timeZone: "Europe/Berlin" };
    beforeEach(() => { vi.setSystemTime(new Date("2027-01-10T23:00:00Z")); });

    it("waits, and one line says at the end what is still open", async () => {
      const id = await device({ text: "text", quiet });
      const open = conversation();
      for (let count = 0; count < 5; count++) { tell(count === 0 ? open : conversation(), { text: "zanzibar" }); await minutes(5); }
      expect(rows().map(({ due, waiting }) => [new Date(due).toISOString(), waiting.words])).toEqual(Array.from({ length: 5 }, () => ["2027-01-11T06:00:00.000Z", {}]));
      h.engine.notices.seen(space, open);
      vi.setSystemTime(new Date("2027-01-11T05:59:00Z"));
      delivery.wake();
      await seconds(59);
      expect(calls).toEqual([]);
      await seconds(1);
      expect(calls).toEqual([{ to: id, message: expect.objectContaining({ title: "NewHarness", body: "4 things happened during your quiet hours.", link: "http://nas:8080/", conversationId: null }) }]);
      await minutes(120);
      expect(calls).toHaveLength(1);
    });
    it("leads to the conversation when it was only one", async () => {
      await device({ quiet });
      const there = conversation();
      tell(there);
      await minutes(7 * 60);
      expect(calls.map(({ message: { body, link } }) => [body, link])).toEqual([["1 thing happened during your quiet hours.", `http://nas:8080/#/c/${there}`]]);
    });
    it("is told when they are switched off, and longer kept when they are made longer", async () => {
      const id = await device({ quiet });
      tell(conversation());
      await minutes(1);
      devices.update(userId, id, { quiet: { ...quiet, to: "08:00" } });
      delivery.wake();
      await minutes(7 * 60);
      expect(calls).toEqual([]);
      devices.update(userId, id, { quiet: null });
      delivery.wake();
      await seconds(0);
      expect(said()).toEqual([{ title: "NewHarness", body: "1 thing happened during your quiet hours." }]);
    });
    it("is tried again as one line", async () => {
      await device({ quiet });
      tell(conversation());
      tell(conversation());
      answer = () => failure;
      await minutes(7 * 60);
      answer = () => ({ ok: true });
      await minutes(5);
      expect(said()).toEqual(Array.from({ length: 2 }, () => ({ title: "NewHarness", body: "2 things happened during your quiet hours." })));
    });
    it("comes at once when it is a test", async () => {
      const id = await device({ quiet });
      expect(await delivery.test(id)).toEqual({ ok: true });
      expect(calls[0]?.message).toMatchObject({ title: "NewHarness", body: "This is a test.", kind: "test", link: "http://nas:8080/" });
    });
  });

  it("is thirty messages in an hour, then one that there is more, then nothing until there is room", async () => {
    await device({ text: "title" });
    const other = await device({ kinds: ["job"] });
    for (let count = 0; count < 30; count++) tell(conversation());
    await seconds(15);
    expect(calls).toHaveLength(30);
    await minutes(10);
    tell(conversation());
    await seconds(15);
    expect(said().slice(30)).toEqual([more]);
    expect(calls[30]?.message).toMatchObject({ link: "http://nas:8080/", conversationId: null });
    tell(conversation());
    await seconds(15);
    expect(calls).toHaveLength(31);
    // Another device has room of its own.
    tell(conversation(), { kind: "job" });
    await seconds(15);
    expect(calls.slice(31).map(({ to }) => to)).toEqual([other]);
    await minutes(50);
    tell(conversation());
    await seconds(15);
    expect(said().at(-1)).toEqual({ title: "Kitchen plan", body: "It has a question for you." });
  });

  describe("when it fails", () => {
    it("is tried again after 1, 5 and 30 minutes, and then no more", async () => {
      const id = await device();
      answer = () => failure;
      tell(conversation());
      const after = async (wait: number) => { await seconds(wait - 1); const before = calls.length; await seconds(1); return [before, calls.length]; };
      expect([await after(15), await after(60), await after(300), await after(1800)]).toEqual([[0, 1], [1, 2], [2, 3], [3, 4]]);
      expect([devices.row(id)?.failures, rows()]).toEqual([4, []]);
      await minutes(180);
      expect(calls).toHaveLength(4);
    });
    it("pauses the device after five failures, and a test that works ends that", async () => {
      const id = await device();
      answer = () => failure;
      for (let count = 0; count < 7; count++) tell(conversation());
      await seconds(15);
      expect(calls).toHaveLength(5);
      expect(rows()).toEqual([]);
      expect(devices.list(userId, "")[0]).toMatchObject({ paused: true, problem: failure.problem });
      tell(conversation());
      expect(rows()).toEqual([]);
      expect(await delivery.test(id)).toEqual(failure);
      expect(devices.row(id)?.paused).toBe("failures");
      answer = () => ({ ok: true });
      expect(await delivery.test(id)).toEqual({ ok: true });
      expect(devices.list(userId, "")[0]).toMatchObject({ paused: false, problem: "" });
      tell(conversation());
      await seconds(15);
      expect(calls).toHaveLength(8);
    });
    it("sends nothing to a paused device, even when something still waits for it", async () => {
      const id = await device();
      tell(conversation());
      s.db.run("UPDATE notice_devices SET paused = 'sessions-ended' WHERE id = ?", id);
      await seconds(15);
      expect([calls, rows()]).toEqual([[], []]);
    });
    it("pauses at once where another try cannot help", async () => {
      const id = await device();
      answer = () => ({ ok: false, status: null, problem: "This mail account is gone. Choose another.", pause: true });
      tell(conversation());
      tell(conversation());
      await minutes(120);
      expect(calls).toHaveLength(1);
      expect(rows()).toEqual([]);
      expect(devices.list(userId, "")[0]).toMatchObject({ paused: true, problem: "This mail account is gone. Choose another." });
      answer = () => ({ ok: true });
      await delivery.test(id);
      expect(devices.row(id)?.paused).toBeNull();
    });
    it("leaves nothing behind for later when a test pauses the device", async () => {
      const id = await device();
      tell(conversation());
      answer = () => ({ ok: false, status: null, problem: "Gone.", pause: true });
      await delivery.test(id);
      expect(rows()).toEqual([]);
      answer = () => ({ ok: true });
      await delivery.test(id);
      await minutes(1);
      expect(calls.map(({ message }) => message.kind)).toEqual(["test", "test"]);
    });
    it("ends after ten seconds, and holds up no other device", async () => {
      const [slow, quick] = [await device(), await device()];
      answer = (_message, signal) => (calls.at(-1)?.to === slow ? new Promise<Sent>(() => { signal.addEventListener("abort", () => { h.log.push("given up"); }); }) : { ok: true });
      tell(conversation());
      await seconds(24);
      expect(calls.map(({ to }) => to).toSorted()).toEqual([slow, quick].toSorted());
      expect([devices.row(slow)?.failures, h.log]).toEqual([0, []]);
      await seconds(1);
      expect([devices.row(slow)?.failures, h.log]).toEqual([1, ["given up"]]);
    });
    it("says nothing of an address that an error names", async () => {
      await device();
      answer = () => { throw new TypeError("https://ntfy.sh/zanzibar"); };
      tell(conversation());
      await seconds(15);
      expect(devices.list(userId, "")[0]?.problem).toBe("It did not work. The administrator can see the details in the log.");
      expect(h.log).toEqual(["Notifications: ntfy failed: TypeError"]);
    });
    it("removes a device that is there no more", async () => {
      await device();
      answer = () => ({ ok: false, status: 410, problem: "", gone: true });
      tell(conversation());
      await seconds(15);
      expect([devices.of(userId), rows()]).toEqual([[], []]);
    });
  });

  describe("after the server was started again", () => {
    it("is what was due meanwhile", async () => {
      await device();
      tell(conversation());
      await restart(60);
      expect(said()).toEqual([nothing]);
    });
    it("is not a reply that was read, nor anything of a conversation that somebody looks at or that is gone", async () => {
      await device({ text: "title" });
      const [read, unread, looked, incognito, deleted] = [conversation(), conversation({ title: "Not read" }), conversation(), conversation({ incognito: true }), conversation()];
      for (const id of [read, unread, looked, incognito, deleted]) tell(id, { kind: id === looked || id === deleted ? "question" : "reply", title: space.conversation(id).title });
      space.deleteConversation(deleted);
      space.storeFor(unread).update(unread, { unread: true });
      const open = new Set<string>();
      h.bus.add({ userId, sessionId: "s1", open, send: () => undefined });
      h.bus.looks(open, true, looked);
      expect(rows()).toHaveLength(5);
      await restart(1);
      expect(said()).toEqual([{ title: "Not read", body: "It has a question for you." }]);
      expect(rows()).toEqual([]);
    });
    it("is also what was on its way when the server stopped", async () => {
      await device();
      answer = () => new Promise<Sent>(() => undefined);
      tell(conversation());
      await seconds(16);
      answer = () => ({ ok: true });
      await restart();
      expect(calls).toHaveLength(2);
      expect(devices.of(userId)[0]?.failures).toBe(0);
    });
  });

  it("is no failure of a test that the server stopped during it", async () => {
    const id = await device();
    answer = () => new Promise<Sent>(() => undefined);
    const test = delivery.test(id);
    delivery.close();
    expect(await test).toMatchObject({ ok: false });
    expect(devices.row(id)?.failures).toBe(0);
  });
  it("is nothing in offline mode, which is no failure", async () => {
    const id = await device();
    writeServerSettings(s.db, { offline: true });
    for (let count = 0; count < 5; count++) tell(conversation());
    await seconds(15);
    expect([calls, rows(), devices.row(id)?.failures]).toEqual([[], [], 0]);
    expect(await delivery.test(id)).toMatchObject({ ok: false, problem: "Offline mode is on." });
    expect(devices.list(userId, "")[0]).toMatchObject({ paused: false, problem: "" });
    writeServerSettings(s.db, { offline: false });
    // One that fails because of it, while it was on its way, is none either.
    answer = () => { writeServerSettings(s.db, { offline: true }); return failure; };
    tell(conversation());
    await seconds(15);
    expect([rows(), devices.row(id)?.failures]).toEqual([[], 0]);
    writeServerSettings(s.db, { offline: false });
    answer = () => ({ ok: true });
    tell(conversation());
    await seconds(15);
    expect(calls).toHaveLength(2);
  });
  it("is nothing for an account that is disabled, or that has yet to add the second factor", async () => {
    const id = await device();
    writeServerSettings(s.db, { requireSecondFactor: true });
    tell(conversation());
    await seconds(15);
    writeServerSettings(s.db, { requireSecondFactor: false });
    s.db.run("UPDATE users SET disabled = 1 WHERE id = ?", userId);
    tell(conversation());
    await seconds(15);
    expect(await delivery.test(id)).toMatchObject({ ok: false, problem: "This account is not in use any more." });
    expect([calls, rows(), devices.row(id)?.failures]).toEqual([[], [], 0]);
  });

  it("begins again after all sessions ended only with a test from a signed-in browser", async () => {
    const id = await device();
    const user = s.accounts.user(userId);
    const run = deviceHandlers(devices, delivery)["notices.test"]?.run;
    if (!run) throw new Error("There is nothing to test with.");
    const by = (kind: "key" | "assistant" | "session") => run({ id }, { user, sessionId: "s1", by: { kind } } as never, s);
    const alive = vi.spyOn(s.accounts, "sessionAlive").mockReturnValue(true);
    const paused = () => devices.row(id)?.paused;
    pauseAll(s.db, userId);
    tell(conversation());
    expect(rows()).toEqual([]);
    for (const kind of ["key", "assistant"] as const) { expect(await by(kind)).toEqual({ sent: true, problem: "" }); expect(paused(), kind).toBe("sessions-ended"); }
    answer = () => failure;
    expect(await by("session")).toEqual({ sent: false, problem: failure.problem });
    expect(paused()).toBe("sessions-ended");
    // The session ended while the test was on its way.
    answer = () => { alive.mockReturnValue(false); return { ok: true }; };
    await by("session");
    expect(paused()).toBe("sessions-ended");
    alive.mockReturnValue(true);
    answer = () => ({ ok: true });
    await by("session");
    expect(devices.list(userId, "")[0]).toMatchObject({ paused: false, problem: "" });
    // All sessions ended while a test was on its way that had begun before.
    answer = () => { pauseAll(s.db, userId); return { ok: true }; };
    await by("session");
    expect(paused()).toBe("sessions-ended");
  });
  it("goes on after a row that nobody can read", async () => {
    const id = await device();
    s.db.run("INSERT INTO notice_waiting VALUES (?, ?, ?, ?)", newId(), id, Date.now(), "{");
    delivery.wake();
    await seconds(0);
    expect(rows).not.toThrow();
    tell(conversation());
    await seconds(15);
    expect(calls).toHaveLength(1);
  });
  it("is heard no more once it is closed", async () => {
    await device();
    delivery.close();
    const news: Notice = { kind: "question", conversationId: conversation(), title: "x", state: "y", text: "" };
    h.engine.notices.tell(space, news);
    expect(rows()).toEqual([]);
    delivery.take(space, { ...news, id: newId(), private: false } satisfies AwayNotice);
    await minutes(1);
    expect(calls).toEqual([]);
  });
});

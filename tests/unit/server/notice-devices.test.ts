import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { strFromU8, unzipSync } from "../../../packages/core/node_modules/fflate/esm/browser.js";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Accounts } from "../../../packages/core/src/accounts/accounts.ts";
import { dropSecondFactor } from "../../../packages/core/src/accounts/reset.ts";
import { type Channel, type Message, sendTo, type Sent } from "../../../packages/core/src/notices/channel.ts";
import { Delivery } from "../../../packages/core/src/notices/deliver.ts";
import { deviceHandlers } from "../../../packages/core/src/notices/device-handlers.ts";
import { NoticeDevices, noticeServer, pauseAll } from "../../../packages/core/src/notices/devices.ts";
import { Store } from "../../../packages/core/src/storage/database.ts";
import { newId } from "../../../packages/core/src/storage/ids.ts";
import { FileSecretStore } from "../../../packages/core/src/storage/secrets.ts";
import { writeServerSettings, writeServerValue } from "../../../packages/core/src/storage/settings.ts";
import { decide, type Purpose } from "../../../packages/nethelper/src/index.ts";
import type { MethodName, Params } from "../../../packages/protocol/src/index.ts";
import { member } from "../../fixtures/assistant.ts";
import type { TestClient } from "../../fixtures/client.ts";
import { FakeWeb } from "../../fixtures/fake-web.ts";
import { startTestServer, type TestServer } from "../../fixtures/server.ts";

const nas = "http://192.168.1.20:8090";
const nasHost = "192.168.1.20:8090";
const pausedWords = "Paused because all sessions were ended. Press Test to go on.";
type New = Params<"notices.addDevice">;
type Hosts = Params<"notices.setServer">["hosts"];
const ntfy = (more: object = {}): New => ({ kind: "ntfy", name: "Phone", url: nas, ...more });
const webhook = (more: object = {}): New => ({ kind: "webhook", name: "Gotify", url: `${nas}/message?token=zanzibar-secret`, ...more });

describe("devices for notifications", () => {
  let server: TestServer, ada: TestClient, bob: TestClient;
  let bobId: string;
  const s = () => server.core.services;
  const allow = (hosts: Hosts, push = false) => ada.confirmed("notices.setServer", { push, hosts });
  const clear = async () => {
    for (const client of [ada, bob]) for (const { id } of (await client.call("notices.devices", {})).devices) await client.call("notices.removeDevice", { id });
  };
  const device = async (client: TestClient, id: string) => (await client.call("notices.devices", {})).devices.find((each) => each.id === id);
  const waits = (deviceId: string) => { const id = newId(); s().db.run("INSERT INTO notice_waiting VALUES (?, ?, ?, ?)", id, deviceId, 1, "{}"); return () => s().db.get("SELECT 1 AS one FROM notice_waiting WHERE id = ?", id) !== undefined; };
  const audit = async () => (await ada.call("server.audit", {})).map(({ user, action, detail }) => ({ user, action, detail }));
  beforeAll(async () => {
    // A test of a device really sends. Nothing answers here, and nothing leaves this computer.
    server = await startTestServer({ web: new FakeWeb() });
    ada = await server.administrator();
    bob = await member(server, ada);
    bobId = (await bob.call("server.info", {})).user.id;
  }, 60_000);
  afterAll(() => server.stop());

  it("have nowhere to go at first, and an administrator allows one host with its port", async () => {
    expect(await ada.call("notices.server", {})).toEqual({ push: false, hosts: [] });
    expect(await bob.call("notices.devices", {})).toEqual({ devices: [], pushKey: null, blocked: "This is not available yet." });
    await expect(bob.confirmed("notices.addDevice", ntfy())).rejects.toMatchObject({ code: "refused", message: `${nasHost} is not on the administrator's list for notifications. Ask them to add it.` });
    await expect(ada.confirmed("notices.addDevice", ntfy())).rejects.toThrow(`${nasHost} is not on the list for notifications. Tick "Allow this server to send notifications to ${nasHost}" to add it.`);
    const before = s().settings().allowedPrivate;
    await expect(allow([{ host: nasHost, home: false }])).rejects.toThrow(`${nasHost} is a private address. Tick "This is in my home network" to let the server reach it.`);
    expect(noticeServer(s().db).hosts).toEqual([]);
    await expect(ada.call("notices.setServer", { push: false, hosts: [] })).rejects.toMatchObject({ code: "password-required" });

    await allow([{ host: nasHost, home: true }]);
    const { device: made, topic } = await bob.confirmed("notices.addDevice", ntfy());
    expect(made).toEqual({
      id: made.id, kind: "ntfy", name: "Phone", here: false, kinds: ["reply", "question", "approval", "job", "schedule", "research", "pull"], text: "nothing", quiet: null,
      address: nasHost, paused: false, lastOkAt: null, problem: "",
    });
    expect(topic).toMatch(/^[a-z0-9]{24}$/);
    const answers = [await bob.call("notices.devices", {}), await bob.call("notices.updateDevice", { id: made.id, name: "Bob's phone" }), await bob.call("notices.test", { id: made.id }), bob.events, await audit()];
    expect(JSON.stringify(answers)).not.toContain(topic);
    expect(s().db.all("SELECT * FROM notice_devices").map((row) => JSON.stringify(row)).join()).not.toContain(topic);
    expect(s().settings().allowedPrivate).toEqual(before);
    await clear();
  });

  it("open a host for notifications and for nothing else", async () => {
    await allow([{ host: nasHost, home: true }, { host: "ntfy.sh", home: false }]);
    await expect(bob.confirmed("models.saveConnection", { name: "x", kind: "openai", address: nas, scope: "personal", enabled: true })).rejects.toMatchObject({ code: "refused" });
    const ask = (purpose: Purpose, host: string, port: number, address = host) => decide(s().network.current(), { purpose, user: bobId, host, port }, [address]).allowed;
    expect(ask("notify", "192.168.1.20", 8090)).toBe(true);
    expect(ask("notify", "192.168.1.20", 8091)).toBe(false);
    for (const purpose of ["model", "connector", "web", "git"] as const) expect(ask(purpose, "192.168.1.20", 8090), purpose).toBe(false);
    await expect(bob.confirmed("notices.addDevice", ntfy({ url: "http://192.168.1.20:8091" }))).rejects.toThrow(/192\.168\.1\.20:8091 is not on the administrator's list/);
    // A public name that leads home is refused without the tick, also when the address is listed for models.
    expect(ask("notify", "ntfy.sh", 443, "159.203.148.75")).toBe(true);
    expect(ask("notify", "ntfy.sh", 443, "192.168.1.20")).toBe(false);
    expect(decide({ ...s().network.current(), allowedPrivate: ["ntfy.sh:443"] }, { purpose: "notify", user: bobId, host: "ntfy.sh", port: 443 }, ["192.168.1.20"]).allowed).toBe(false);
  });

  it("know the push services of the browser makers only while they are switched on", async () => {
    const ask = (host: string) => decide(s().network.current(), { purpose: "notify", user: bobId, host, port: 443 }, ["142.250.1.1"]).allowed;
    const services = ["fcm.googleapis.com", "updates.push.services.mozilla.com", "web.push.apple.com", "wns2-am3p.notify.windows.com"];
    await allow([]);
    expect(services.filter(ask)).toEqual([]);
    await allow([], true);
    expect(services.filter(ask)).toEqual(services);
    expect(ask("example.org")).toBe(false);
    await allow([]);
  });

  it("take a host as it is usually written, and refuse what is more or less than one", async () => {
    await allow([{ host: "ntfy.sh", home: false }, { host: "http://Push.Example.org", home: false }, { host: "https://a.example:8443/", home: false }, { host: "[fd00::1]:81", home: true }, { host: "ntfy.sh:443", home: false }, { host: "nas", home: true }, { host: "fd00::2", home: true }]);
    expect((await ada.call("notices.server", {})).hosts).toEqual([
      { host: "ntfy.sh:443", home: false }, { host: "push.example.org:80", home: false }, { host: "a.example:8443", home: false }, { host: "[fd00::1]:81", home: true }, { host: "nas:443", home: true }, { host: "[fd00::2]:443", home: true },
    ]);
    for (const host of ["*.example.org", "*", "http://a@b.example", "a:b@c.example", "a.example/path", "a.example?x", "ftp://a.example", "a b.example", "", "a.example:0", "a.example:99999"]) {
      await expect(allow([{ host, home: true }]), host).rejects.toMatchObject({ code: "invalid" });
    }
    for (const host of ["nas", "nas.local", "10.0.0.5", "[fd00::1]", "127.0.0.1:80", "x.home.arpa"]) await expect(allow([{ host, home: false }]), host).rejects.toThrow(/is a private address\. Tick "This is in my home network"/);
    expect((await ada.call("notices.server", {})).hosts).toHaveLength(6);
  });

  it("let an administrator allow the host in the same step, and nobody else", async () => {
    await allow([]);
    await expect(bob.confirmed("notices.addDevice", ntfy({ allow: { home: true } }))).rejects.toMatchObject({ code: "refused" });
    expect(noticeServer(s().db).hosts).toEqual([]);
    await expect(ada.confirmed("notices.addDevice", ntfy({ allow: { home: false } }))).rejects.toThrow(/Tick "This is in my home network"/);
    // One that cannot be saved leaves nothing open.
    await expect(ada.confirmed("notices.addDevice", webhook({ allow: { home: true }, header: { name: "Host", value: "x" } }))).rejects.toThrow("The header Host is set by the server itself.");
    expect(noticeServer(s().db).hosts).toEqual([]);
    const { device: made, topic } = await ada.confirmed("notices.addDevice", ntfy({ allow: { home: true }, topic: "my_topic" }));
    expect(topic).toBe("my_topic");
    expect(made.kinds).toContain("server");
    expect(noticeServer(s().db).hosts).toEqual([{ host: nasHost, home: true }]);
    expect(s().network.current().privateFor.notify).toEqual([nasHost]);
    expect(await audit()).toEqual(expect.arrayContaining([
      { user: "ada", action: "allowed a host for notifications", detail: `${nasHost}, home network` }, { user: "ada", action: "added a device for notifications", detail: `ntfy, ${nasHost}` },
    ]));
    await clear();
    expect((await audit())[0]).toEqual({ user: "ada", action: "removed a device for notifications", detail: `ntfy, ${nasHost}` });
  });

  it("are refused with an address or a header that cannot be used", async () => {
    await allow([{ host: nasHost, home: true }]);
    for (const url of ["192.168.1.20:8090", "ftp://192.168.1.20:8090", `http://ada:pw@${nasHost}`, "nonsense"]) await expect(bob.confirmed("notices.addDevice", webhook({ url })), url).rejects.toMatchObject({ code: "invalid" });
    await expect(bob.confirmed("notices.addDevice", ntfy({ url: `${nas}/my-topic` }))).rejects.toThrow(/without the topic/);
    const header = (name: string, value: string) => bob.confirmed("notices.addDevice", webhook({ header: { name, value } }));
    await expect(header("Host", "x")).rejects.toThrow("The header Host is set by the server itself.");
    await expect(header("content-type", "x")).rejects.toThrow("The header content-type is set by the server itself.");
    await expect(header("x-key", "a\r\nb")).rejects.toThrow('"x-key" is not a usable header.');
    await expect(header("x key", "a")).rejects.toThrow('"x key" is not a usable header.');
    const refused = await bob.confirmed("notices.addDevice", ntfy({ token: "tk_\nzanzibar" })).catch((error: Error) => error.message);
    expect(refused).toMatch(/token has a line break/);
    expect(refused).not.toContain("zanzibar");
    expect((await bob.call("notices.devices", {})).devices).toEqual([]);

    const { device: made, topic } = await bob.confirmed("notices.addDevice", webhook({ header: { name: "X-Gotify-Key", value: " zanzibar-key " } }));
    expect(topic).toBeNull();
    expect(made.address).toBe(nasHost);
    expect(s().secrets.get(bobId, `notice-${made.id}`)).toContain("zanzibar-secret");
    expect(JSON.stringify([await bob.call("notices.devices", {}), s().db.all("SELECT * FROM notice_devices")])).not.toContain("zanzibar");
    await clear();
    expect(s().secrets.get(bobId, `notice-${made.id}`)).toBeUndefined();
  });

  it("say that push and e-mail are not there yet", async () => {
    await expect(ada.call("notices.addDevice", { kind: "push", name: "Here", endpoint: "https://fcm.googleapis.com/x", p256dh: "a", auth: "b" })).rejects.toMatchObject({ code: "unavailable", message: "This is not available yet." });
    await expect(ada.confirmed("notices.addDevice", { kind: "email", name: "Mail", account: "x" })).rejects.toThrow("This is not available yet.");
  });

  it("need the password when they are added and when they come to say more", async () => {
    await allow([{ host: nasHost, home: true }]);
    for (const input of [ntfy(), webhook(), { kind: "push", name: "x", text: "title", endpoint: "https://fcm.googleapis.com/x", p256dh: "a", auth: "b" } as const]) await expect(bob.call("notices.addDevice", input), input.kind).rejects.toMatchObject({ code: "password-required" });
    const { device: { id } } = await bob.confirmed("notices.addDevice", webhook());
    for (const text of ["title", "text"] as const) await expect(bob.call("notices.updateDevice", { id, text })).rejects.toMatchObject({ code: "password-required" });
    expect((await device(bob, id))?.text).toBe("nothing");
    expect((await bob.confirmed("notices.updateDevice", { id, text: "text" })).text).toBe("text");
    expect((await bob.call("notices.updateDevice", { id, text: "text", name: "Same" }))).toMatchObject({ text: "text", name: "Same" });
    expect((await bob.call("notices.updateDevice", { id, text: "title" })).text).toBe("title");
    await clear();
  });

  it("are changed one thing at a time, and hear of the server only for an administrator", async () => {
    await allow([{ host: nasHost, home: true }]);
    const { device: { id } } = await bob.confirmed("notices.addDevice", webhook());
    const quiet = { from: "22:00", to: "07:00", timeZone: "Europe/Berlin" };
    expect(await bob.call("notices.updateDevice", { id, quiet })).toMatchObject({ name: "Gotify", quiet });
    expect(await bob.call("notices.updateDevice", { id, kinds: ["job", "reply", "job"] })).toMatchObject({ kinds: ["reply", "job"], quiet });
    expect((await bob.call("notices.updateDevice", { id, quiet: null })).quiet).toBeNull();
    await expect(bob.call("notices.updateDevice", { id, quiet: { ...quiet, timeZone: "Europe/Nowhere" } })).rejects.toThrow("This server does not know that time zone.");
    await expect(bob.call("notices.updateDevice", { id, kinds: ["server"] })).rejects.toMatchObject({ code: "refused" });
    await ada.confirmed("users.update", { id: bobId, role: "administrator" });
    expect((await bob.call("notices.updateDevice", { id, kinds: ["reply", "server"] })).kinds).toEqual(["reply", "server"]);
    await ada.confirmed("users.update", { id: bobId, role: "member" });
    expect((await device(bob, id))?.kinds).toEqual(["reply"]);
    expect(new NoticeDevices(s()).row(id)?.kinds).toEqual(["reply"]);
    await expect.poll(() => bob.events.some((event) => event.type === "notices.devices-changed")).toBe(true);
    expect(ada.events.filter((event) => event.type === "notices.devices-changed" && JSON.stringify(event).includes(id))).toEqual([]);
    await clear();
  });

  it("are ten for each person at most", async () => {
    await allow([{ host: nasHost, home: true }]);
    const { db, secrets } = s();
    const first = (await bob.confirmed("notices.addDevice", ntfy())).device.id;
    for (let index = 1; index < 10; index++) db.run("INSERT INTO notice_devices (id, user_id, kind, name, body, created_at) SELECT ?, user_id, kind, name, body, created_at FROM notice_devices WHERE id = ?", newId(), first);
    const kept = secrets.get(bobId, `notice-${first}`);
    await expect(bob.confirmed("notices.addDevice", ntfy())).rejects.toThrow("10 devices is the most. Remove one first.");
    expect(secrets.get(bobId, `notice-${first}`)).toBe(kept);
    expect((await ada.confirmed("notices.addDevice", ntfy())).device.kind).toBe("ntfy");
    await clear();
  });

  it("belong to one person: nobody else sees, changes, tests or removes them", async () => {
    await allow([{ host: nasHost, home: true }]);
    const { device: { id } } = await ada.confirmed("notices.addDevice", ntfy({ name: "Zanzibar" }));
    expect(JSON.stringify(await bob.call("notices.devices", {}))).not.toMatch(/zanzibar/i);
    for (const [method, params] of [["notices.updateDevice", { id, name: "x" }], ["notices.updateDevice", { id, text: "text" }], ["notices.removeDevice", { id }], ["notices.test", { id }]] as const) await expect(bob.confirmed(method, params), method).rejects.toMatchObject({ code: "not-found" });
    for (const [method, params] of [["notices.server", {}], ["notices.setServer", { push: true, hosts: [] }]] as [MethodName, object][]) await expect(bob.raw(method, params, { password: bob.password }), method).rejects.toMatchObject({ code: "refused" });
    expect((await device(ada, id))?.name).toBe("Zanzibar");
    await clear();
  });

  it("are paused when all sessions end, and no program ends that", async () => {
    await allow([{ host: nasHost, home: true }]);
    const { device: { id } } = await ada.confirmed("notices.addDevice", webhook());
    const { device: { id: bobs } } = await bob.confirmed("notices.addDevice", webhook());
    const [waiting, bobsWaiting] = [waits(id), waits(bobs)];
    await ada.confirmed("account.changePassword", { password: "another good password" });
    ada.password = "another good password";
    expect(await device(ada, id)).toMatchObject({ paused: true, problem: pausedWords });
    expect([waiting(), bobsWaiting()]).toEqual([false, true]);
    expect((await device(bob, bobs))?.paused).toBe(false);

    const { key } = await ada.confirmed("apiKeys.create", { name: "k", access: "change" });
    const byKey = async (method: MethodName, params: object) => {
      const answer = await fetch(`http://localhost:${server.port}/api/v1/${method}`, { method: "POST", headers: { authorization: `Bearer ${key}` }, body: JSON.stringify({ params, confirm: { password: ada.password } }) });
      return { status: answer.status, ...((await answer.json()) as { result?: unknown; error?: { message: string } }) };
    };
    expect(await byKey("notices.test", { id })).toMatchObject({ status: 200, result: { sent: false } });
    // Also when it would work.
    new NoticeDevices(s()).result(id, { ok: true });
    expect((await byKey("notices.devices", {})).result).toMatchObject({ devices: [{ id, paused: true, problem: pausedWords }] });
    for (const [method, params] of [["notices.addDevice", ntfy()], ["notices.updateDevice", { id, name: "x" }], ["notices.removeDevice", { id }], ["notices.setServer", { push: true, hosts: [] }]] as const) {
      expect(await byKey(method, params), method).toMatchObject({ status: 403, error: { message: expect.stringContaining("An API key cannot do this.") } });
    }
    await clear();
  });

  it("cannot be added by someone whose sessions ended while the password was looked at", async () => {
    await allow([{ host: nasHost, home: true }]);
    const { accounts, db } = s();
    const carol = await member(server, ada, "carol");
    const { id } = (await carol.call("server.info", {})).user;
    const confirm = accounts.confirm.bind(accounts);
    accounts.confirm = async (user, given) => { await confirm(user, given); accounts.endAllSessions(id); };
    await carol.confirmed("notices.addDevice", webhook()).catch(() => undefined);
    accounts.confirm = confirm;
    expect(db.all("SELECT id FROM notice_devices WHERE user_id = ?", id)).toEqual([]);
  });

  it("are sent nothing once the account is disabled, or while it still has to add a second factor", async () => {
    await allow([{ host: nasHost, home: true }]);
    const { device: { id } } = await bob.confirmed("notices.addDevice", webhook());
    const row = new NoticeDevices(s()).row(id);
    if (!row) throw new Error("The device is not there.");
    const sent: string[] = [];
    const channel: Channel = { kind: "webhook", send: (to, message) => { sent.push(`${to.id} ${message.title}`); return Promise.resolve({ ok: true }); } };
    const message: Message = { title: "Hello", body: "", link: "", kind: "test", conversationId: null, mark: "", at: "" };
    const send = () => sendTo(s(), channel, row, message, AbortSignal.timeout(1000));
    expect(await send()).toEqual({ ok: true });
    // A test goes the same way, and what came of it stands with the device.
    const user = s().accounts.user(bobId);
    const test = deviceHandlers(new NoticeDevices(s()), new Delivery(s(), new NoticeDevices(s()), new Map([["webhook", channel]])))["notices.test"];
    if (!user || !test) throw new Error("There is nothing to test with.");
    expect(await test.run({ id }, { user, sessionId: "", by: { kind: "session" } } as never, s())).toEqual({ sent: true, problem: "" });
    expect(sent.splice(1)).toEqual([`${id} NewHarness`]);
    const works = channel.send;
    channel.send = () => Promise.resolve({ ok: false, status: 401, problem: "It answered 401." });
    expect(await test.run({ id }, { user, sessionId: "", by: { kind: "session" } } as never, s())).toEqual({ sent: false, problem: "It answered 401." });
    expect(new NoticeDevices(s()).list(bobId, "")[0]).toMatchObject({ lastOkAt: expect.any(String), problem: "It answered 401." });
    channel.send = works;

    writeServerSettings(s().db, { requireSecondFactor: true });
    expect(await send()).toBeUndefined();
    writeServerSettings(s().db, { requireSecondFactor: false });
    s().accounts.setDisabled(bobId, true);
    expect(await send()).toBeUndefined();
    s().accounts.setDisabled(bobId, false);
    expect(sent).toEqual([`${id} Hello`]);
    await bob.signIn("signin", { username: "bob", password: bob.password });
    await bob.connect();
    await clear();
  });

  it("are told of what nobody at a page has seen", async () => {
    await allow([{ host: nasHost, home: true }]);
    const { device: { id } } = await bob.confirmed("notices.addDevice", webhook());
    s().engine.notices.tell(s().spaces.get(bobId), { kind: "schedule", title: "Zanzibar", state: "It could not start.", text: "" });
    const waiting = s().db.all("SELECT device_id, body FROM notice_waiting").map((row) => [row.device_id, String(row.body)]);
    expect(waiting).toEqual([[id, expect.stringContaining("Something is waiting for you.")]]);
    expect(waiting[0]?.[1]).not.toContain("Zanzibar");
    await clear();
  });

  it("go with the account, and are not part of the export", async () => {
    await allow([{ host: nasHost, home: true }]);
    const dora = await member(server, ada, "dora");
    const { id } = (await dora.call("server.info", {})).user;
    const { device: made } = await dora.confirmed("notices.addDevice", webhook({ name: "Zanzibar" }));
    waits(made.id);
    const { ticket } = await dora.confirmed("account.export", {});
    const archive = await fetch(`http://localhost:${server.port}/api/download/${ticket}`, { headers: { cookie: dora.cookie } });
    const files = unzipSync(new Uint8Array(await archive.arrayBuffer()));
    expect(Object.keys(files)).toContain("account.json");
    expect(Object.entries(files).filter(([name, bytes]) => /notice/.test(name) || /zanzibar/i.test(strFromU8(bytes))).map(([name]) => name)).toEqual([]);
    expect(s().secrets.get(id, `notice-${made.id}`)).toBeDefined();
    await ada.confirmed("users.delete", { id, username: "dora" });
    expect(s().db.all("SELECT * FROM notice_devices")).toEqual([]);
    expect(s().db.all("SELECT * FROM notice_waiting")).toEqual([]);
    expect(s().secrets.get(id, `notice-${made.id}`)).toBeUndefined();
  });
});

let stores = 0;
/** The devices themselves, without a server. */
async function plain() {
  const dir = mkdtempSync(join(tmpdir(), "nh-nd-"));
  const database = { kind: "embedded" as const, folder: null, prefix: `devices${process.pid}x${stores++}_` };
  const db = new Store(database).server;
  const secrets = new FileSecretStore(dir);
  const accounts = new Accounts(db, secrets);
  const told: string[] = [];
  const devices = new NoticeDevices({ db, secrets, accounts, bus: { toUser: (userId: string) => { told.push(userId); } } as never });
  const person = async (name: string, sessionId: string) => ({ user: await accounts.create(name, "correct horse battery", "member"), sessionId, origin: "http://nas:8080" });
  const [ada, bob] = [await person("ada", "s1"), await person("bob", "s2")];
  writeServerValue(db, "notices", { push: true, hosts: [{ host: "ntfy.sh:443", home: false }] });
  return { dir, database, db, secrets, accounts, devices, told, ada, bob };
}
const push = (endpoint = "https://fcm.googleapis.com/send/zanzibar"): New => ({ kind: "push", name: "This browser", endpoint, p256dh: "key", auth: "auth" });

describe("the list of devices", () => {
  it("moves the address of a browser to whoever switched push on there last", async () => {
    const { db, secrets, devices, accounts, told, ada, bob } = await plain();
    const { device: first } = await devices.add(ada, push());
    expect(devices.list(ada.user.id, "s1")[0]).toMatchObject({ here: true, address: "fcm.googleapis.com:443" });
    expect(devices.list(ada.user.id, "s9")[0]?.here).toBe(false);
    expect(devices.row(first.id)).toMatchObject({ userId: ada.user.id, sessionId: "s1", origin: "http://nas:8080", secret: { endpoint: "https://fcm.googleapis.com/send/zanzibar", p256dh: "key", auth: "auth" } });
    told.length = 0;
    const { device: second } = await devices.add(bob, push());
    expect([devices.of(ada.user.id), devices.of(bob.user.id).map(({ id }) => id)]).toEqual([[], [second.id]]);
    expect([secrets.get(ada.user.id, `notice-${first.id}`), secrets.get(bob.user.id, `notice-${second.id}`)]).toEqual([undefined, expect.stringContaining("zanzibar")]);
    expect(told.toSorted()).toEqual([ada.user.id, bob.user.id].toSorted());
    expect(accounts.auditLog().map(({ user, action }) => `${user} ${action}`)).toEqual(["bob added a device for notifications", "ada removed a device for notifications", "ada added a device for notifications"]);
    // Someone who has no room takes nothing away.
    await devices.add(ada, push("https://fcm.googleapis.com/send/other"));
    for (let index = 0; index < 9; index++) await devices.add(bob, { kind: "ntfy", name: `n${index}`, url: "https://ntfy.sh" });
    await expect(devices.add(bob, push("https://fcm.googleapis.com/send/other"))).rejects.toThrow(/10 devices/);
    expect(devices.of(ada.user.id)).toHaveLength(1);
    expect(devices.ofKind("push").map(({ userId }) => userId).toSorted()).toEqual([ada.user.id, bob.user.id].toSorted());
    expect(JSON.stringify(db.all("SELECT * FROM notice_devices"))).not.toContain("send/other");
  });

  it("takes a push address only of a service that is switched on", async () => {
    const { db, devices, ada } = await plain();
    for (const endpoint of ["https://evil.example/send/x", "http://fcm.googleapis.com/send/x", "https://fcm.googleapis.com:8443/x"]) await expect(devices.add(ada, push(endpoint)), endpoint).rejects.toThrow();
    writeServerValue(db, "notices", { push: false, hosts: [] });
    await expect(devices.add(ada, push())).rejects.toThrow("The administrator has not switched this on.");
  });

  it("pauses a device after five failures in a row, or at once when another try cannot help", async () => {
    const { db, devices, ada } = await plain();
    const { device: { id } } = await devices.add(ada, { kind: "ntfy", name: "n", url: "https://ntfy.sh" });
    const now = () => devices.list(ada.user.id, "s1")[0];
    const failed: Sent = { ok: false, status: 500, problem: "It did not work: the server at ntfy.sh:443 answered 500." };
    for (let index = 0; index < 4; index++) devices.result(id, failed);
    expect(now()).toMatchObject({ paused: false, problem: failed.problem });
    devices.result(id, { ok: true });
    expect(now()).toMatchObject({ paused: false, problem: "", lastOkAt: expect.stringMatching(/^\d{4}-.*Z$/) });
    for (let index = 0; index < 5; index++) { expect(now()?.paused).toBe(false); devices.result(id, failed); }
    expect(now()).toMatchObject({ paused: true, problem: failed.problem });
    expect(devices.row(id)).toMatchObject({ paused: "failures", failures: 5 });
    devices.result(id, { ok: true });
    expect(devices.row(id)).toMatchObject({ paused: null, failures: 0 });
    devices.result(id, { ...failed, pause: true });
    expect(devices.row(id)).toMatchObject({ paused: "failures", failures: 1 });
    // What was on its way when all sessions ended changes nothing about that.
    pauseAll(db, ada.user.id);
    for (const sent of [failed, { ok: true }, { ...failed, pause: true }] as Sent[]) { devices.result(id, sent); expect(now()).toMatchObject({ paused: true, problem: pausedWords }); }
    devices.result(id, { ...failed, gone: true });
    expect(devices.of(ada.user.id)).toEqual([]);
    // It was removed while a message was on its way.
    expect(() => devices.result(id, { ok: true })).not.toThrow();
  });

  it("is paused by the command that drops a second factor, which runs beside the server, but for the browsers", async () => {
    const { dir, database, devices, ada, bob } = await plain();
    await devices.add(ada, { kind: "ntfy", name: "n", url: "https://ntfy.sh" });
    await devices.add(ada, push());
    await devices.add(bob, { kind: "ntfy", name: "n", url: "https://ntfy.sh" });
    expect(dropSecondFactor(dir, database, "ada")).toBe(true);
    expect(Object.fromEntries(devices.of(ada.user.id).map(({ kind, paused }) => [kind, paused]))).toEqual({ ntfy: "sessions-ended", push: null });
    expect(devices.of(bob.user.id)[0]?.paused).toBeNull();
  });
});

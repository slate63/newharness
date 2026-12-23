import { createServer, connect as dialPlain, type AddressInfo, type Socket } from "node:net";
import { afterEach, describe, expect, it, vi } from "vitest";
import { type ServiceEntry, services } from "../../../packages/core/src/connectors/services.ts";
import { type AccountDefinition, AccountServers } from "../../../packages/core/src/personal/account-server.ts";
import { accountFrom, furtherHosts } from "../../../packages/core/src/personal/account-values.ts";
import { tryAccount } from "../../../packages/core/src/personal/try-account.ts";
import { type AccountTransport, accountHosts, methodAccess } from "../../../packages/protocol/src/index.ts";
import { TestClient } from "../../fixtures/client.ts";
import { type DavServer, startDavServer } from "../../fixtures/dav-server.ts";
import { type MailServerOptions, startMailServer } from "../../fixtures/mail-server.ts";
import { makeCertificate } from "../../fixtures/sealed.ts";
import { startTestServer, type TestServer } from "../../fixtures/server.ts";

const cleanup: (() => unknown)[] = [];
afterEach(async () => { vi.useRealTimers(); for (const stop of cleanup.splice(0).reverse()) await stop(); });

const certificate = makeCertificate("DNS:mail.test,IP:127.0.0.1");
const password = "app-heron-4711";
const mailServer = async (options: Partial<MailServerOptions> = {}) => { const made = await startMailServer({ certificate, security: "tls", user: "ada", password, ...options }); cleanup.push(made.close); return made; };
const davServer = async (options: Parameters<typeof startDavServer>[0] = {}) => { const made = await startDavServer({ password, ...options }); cleanup.push(made.close); return made; };
const at = (port: number) => `127.0.0.1:${port}`;

/** No service is contacted: every address a test gives is one of this computer. */
async function home() {
  const server = await startTestServer({ env: { NH_UNTRIED_SERVICES: "1" } });
  cleanup.push(() => server.stop());
  const ada = await server.administrator();
  const { code } = await ada.confirmed("users.invite", { role: "member" });
  const bob = new TestClient(server.port);
  expect((await bob.signIn("invitation", { code, username: "bob", password: bob.password })).state).toBe("signed-in");
  await bob.connect();
  return { server, ada, bob };
}
const input = (values: Record<string, string>, more: object = {}) => ({ serviceId: "other-account", name: "Home", scope: "personal" as const, way: "app-password", access: "change" as const, readWithoutAsking: false, values, ...more });
const accounts = async (client: TestClient) => (await client.call("connectors.list", {})).filter((each) => each.transport.type === "account");
const lists = async (ada: TestClient) => { const { allowedPrivate, hostList } = await ada.call("server.settings", {}); return { allowedPrivate, hostList }; };
const openHosts = ({ core }: TestServer) => { const { hosts, privateFor } = core.services.network.current(); return [hosts.connector ?? [], privateFor.connector ?? []]; };

describe("adding an account", () => {
  it("saves the parts that work and says what is wrong with the others", async () => {
    const [mail, contacts] = [await mailServer(), await davServer({ password: "another" })];
    const { server, ada } = await home();
    const values = { user: "ada", password, from: "ada@example.com", imap: at(mail.imap), smtp: at(mail.smtp), contacts: `http://${at(contacts.port)}`, certificate: certificate.fingerprint };
    const added = await ada.confirmed("connectors.addService", input(values, { allowPrivate: true, readWithoutAsking: true }));
    expect(added.parts).toEqual([{ part: "mail", works: true, text: "Mail works." }, { part: "contacts", works: false, text: "Contacts: the password was refused. Use an app password, not your usual one." }]);
    expect(added.certificate).toBeNull();
    expect(added.connector?.transport).toMatchObject({ provider: "other-account", mail: { imap: at(mail.imap), smtp: at(mail.smtp) }, contacts: null, certificate: certificate.fingerprint });
    // The server of the part that is not there stays closed.
    expect((await lists(ada)).allowedPrivate).toEqual(expect.arrayContaining([at(mail.imap), at(mail.smtp)]));
    expect((await lists(ada)).allowedPrivate).not.toContain(at(contacts.port));
    expect(openHosts(server)).toEqual([[at(mail.imap), at(mail.smtp)], []]);
    await expect.poll(async () => (await accounts(ada))[0]?.state, { timeout: 10_000 }).toBe("ready");
    const tools = Object.fromEntries((await accounts(ada))[0]?.tools.map(({ name, setting }) => [name, setting]) ?? []);
    expect(tools).toMatchObject({ search_mail: "allow", draft_mail: "allow", send_mail: "ask", move_mail: "ask" });
    expect(tools).not.toHaveProperty("find_contact");
    expect(JSON.stringify([added, await accounts(ada)])).not.toContain(password);
    expect(server.log.join("\n")).not.toContain(password);
  });
  it("saves nothing and leaves no host open when nothing works", async () => {
    const [mail, files] = [await mailServer({ password: "another" }), await davServer({ password: "another" })];
    const { server, ada } = await home();
    const before = [await lists(ada), openHosts(server)];
    let during: string[][] = [];
    files.answer = () => { during = openHosts(server); return false; };
    const values = { user: "ada", password, from: "ada@example.com", imap: at(mail.imap), files: `http://${at(files.port)}`, certificate: certificate.fingerprint };
    const answer = await ada.confirmed("connectors.addService", input(values, { allowPrivate: true }));
    expect(answer).toMatchObject({ connector: null, certificate: null, parts: [{ part: "mail", works: false }, { part: "files", works: false }] });
    expect(during).toEqual([[at(mail.imap), at(files.port)], [at(mail.imap), at(files.port)]]);
    expect([await lists(ada), openHosts(server)]).toEqual(before);
    expect(await accounts(ada)).toEqual([]);
  });
  it("shows a certificate of a server at home before anything is sent to it", async () => {
    const mail = await mailServer();
    const { ada } = await home();
    const values = { user: "ada", password, from: "ada@example.com", imap: at(mail.imap), smtp: at(mail.smtp) };
    const answer = await ada.confirmed("connectors.addService", input(values, { allowPrivate: true }));
    expect(answer).toMatchObject({ connector: null, certificate: { host: "127.0.0.1", sha256: certificate.fingerprint } });
    expect([mail.seen, await accounts(ada)]).toEqual([[], []]);
    const agreed = await ada.confirmed("connectors.addService", input({ ...values, certificate: answer.certificate?.sha256 as string }, { allowPrivate: true }));
    expect(agreed.connector?.transport).toMatchObject({ certificate: certificate.fingerprint });
    // Another one than the agreed one is no new question.
    const other = await ada.confirmed("connectors.addService", input({ ...values, certificate: "ab".repeat(32) }, { allowPrivate: true, name: "Other" }));
    expect(other).toMatchObject({ connector: null, certificate: null, parts: [{ text: "Mail: 127.0.0.1 shows another certificate than the one you agreed to. An account can have one such certificate." }] });
  });
  it("reaches a private address only when an administrator lists it", async () => {
    const files = await davServer();
    const { ada, bob } = await home();
    const values = { user: "ada", password, files: `http://${at(files.port)}` };
    await expect(ada.confirmed("connectors.addService", input(values))).rejects.toMatchObject({ code: "refused", message: "127.0.0.1 is a private address. Tick \"Let the server reach this private address\" to go on." });
    await expect(bob.confirmed("connectors.addService", input(values))).rejects.toMatchObject({ code: "refused", message: "127.0.0.1 is on this server's private network. Ask the administrator to list it as allowed." });
    await expect(bob.confirmed("connectors.addService", input(values, { allowPrivate: true }))).rejects.toMatchObject({ code: "refused", message: "Only an administrator can do this." });
    await ada.confirmed("server.updateSettings", { allowedPrivate: [...(await lists(ada)).allowedPrivate, at(files.port)] });
    await expect(bob.confirmed("connectors.addService", input(values))).rejects.toMatchObject({ message: "Your administrator has to allow 127.0.0.1 first." });
    expect(files.asked).toEqual([]);
    await ada.confirmed("server.updateSettings", { hostList: [at(files.port)] });
    expect((await bob.confirmed("connectors.addService", input(values))).parts).toEqual([{ part: "files", works: true, text: "Files work." }]);
    expect([await accounts(ada), (await accounts(bob)).length]).toEqual([[], 1]);
  });
  it("is refused before anybody is contacted when it could not be saved", async () => {
    const files = await davServer();
    const { ada } = await home();
    const values = { user: "ada", password, files: `http://${at(files.port)}` };
    const refusal = async (change: object, more: Record<string, string> = {}) => ada.confirmed("connectors.addService", input({ ...values, ...more }, { allowPrivate: true, ...change })).then(() => "", (error: Error) => error.message);
    expect(await refusal({ scope: "shared" })).toBe("An account is always yours alone.");
    expect(await refusal({ way: "key" })).toMatch(/cannot be connected in that way/);
    expect(await refusal({}, { files: "http://cloud.example.com" })).toMatch(/not in your home network/);
    expect(await refusal({}, { imap: "mail.example.com" })).toMatch(/mail address is missing/);
    expect(await refusal({}, { password: "a\nb" })).toMatch(/line break/);
    expect(await refusal({}, { key: "x" })).toMatch(/does not use/);
    expect(files.asked).toEqual([]);
    expect((await ada.confirmed("connectors.addService", input(values, { allowPrivate: true }))).connector).not.toBeNull();
    const asked = files.asked.length;
    expect(await refusal({})).toBe("Another MCP server has that name.");
    expect(files.asked).toHaveLength(asked);
  });
});

/** Tries an account whose servers all lie on this computer, whatever they are called. */
async function trial(change: Partial<AccountTransport>, { limitMs, calendarLink }: { limitMs?: number; calendarLink?: string } = {}) {
  const sockets = new Set<Socket>();
  const dial = ({ port }: { port: number }) => new Promise<Socket>((resolve, reject) => { const socket = dialPlain(port, "127.0.0.1", () => resolve(socket)); sockets.add(socket.once("error", reject)); });
  const servers = new AccountServers({ account: () => { throw new Error("nothing is saved"); }, dial: () => dial, timeZone: () => "UTC", log: () => {}, tools: [] });
  const transport: AccountTransport = { type: "account", provider: "test", user: "ada", mail: null, calendar: null, contacts: null, files: null, certificate: null, ...change };
  const definition: AccountDefinition = { transport, password, hosts: accountHosts(transport), ...(calendarLink !== undefined && { calendarLink }) };
  const tried = await tryAccount((each) => servers.openTrial("ada", each), definition, limitMs);
  return { ...tried, sockets };
}
const mailAt = (host: string, { imap, smtp }: { imap: number; smtp: number }) => ({ imap: `${host}:${imap}`, smtp: `${host}:${smtp}`, smtpSecurity: "tls" as const, from: "ada@example.com" });

describe("trying an account", () => {
  it("does not wait for a part that is silent", async () => {
    const silent = createServer((socket) => { socket.on("error", () => {}).resume(); });
    await new Promise<void>((resolve) => { silent.listen(0, "127.0.0.1", resolve); });
    const files = await davServer();
    const { parts, transport, sockets } = await trial({ contacts: { url: `http://127.0.0.1:${(silent.address() as AddressInfo).port}/` }, files: { url: `http://${at(files.port)}/` } }, { limitMs: 1500 });
    expect(parts).toEqual([{ part: "contacts", works: false, text: "Contacts: 127.0.0.1 did not answer in time." }, { part: "files", works: true, text: "Files work." }]);
    expect(transport).toMatchObject({ contacts: null, files: {} });
    await expect.poll(() => [...sockets].every((socket) => socket.destroyed)).toBe(true);
    await new Promise((resolve) => { silent.close(resolve); });
  });
  it("never asks about the certificate of a public server", async () => {
    const mail = await mailServer();
    const { certificate: question, transport, parts } = await trial({ mail: mailAt("mail.example.com", mail) });
    expect([question, transport, mail.seen]).toEqual([null, null, []]);
    expect(parts[0]?.text).toBe("Mail: nobody this server trusts vouches for the certificate of mail.example.com.");
  });
  it("keeps mail that can be read when it cannot be sent", async () => {
    const mail = await mailServer();
    const { transport, parts } = await trial({ mail: mailAt("127.0.0.1", { imap: mail.imap, smtp: 1 }), certificate: certificate.fingerprint });
    expect(parts[0]).toMatchObject({ works: true, text: expect.stringMatching(/^Mail can be read, but not sent: 127\.0\.0\.1 could not be reached/) as string });
    expect(transport?.mail).toMatchObject({ smtp: null });
  });
  it("counts calendars, and says when there are none", async () => {
    const dav = await davServer();
    dav.collections = ["work", "home"].map((name) => ({ href: `/home/ada/${name}/`, name, kind: "calendar" as const }));
    const url = `http://${at(dav.port)}/`;
    const { parts } = await trial({ calendar: { url }, contacts: { url } });
    expect(parts.map(({ text }) => text)).toEqual(["Calendar: 2 calendars.", "Contacts: this account has no address book."]);
  });
  it("reads a calendar that is only a link, and does not repeat its address", async () => {
    const dav = await davServer({ certificate });
    const calendarLink = `https://${at(dav.port)}/private-0123456789abcdef/basic.ics`;
    const own = { calendar: { url: `https://${at(dav.port)}/`, link: true as const }, certificate: certificate.fingerprint };
    dav.answer = (_request, response) => { response.end("<html>Sign in</html>"); return true; };
    expect((await trial(own, { calendarLink })).parts).toEqual([{ part: "calendar", works: false, text: "Calendar: there is no calendar at this address." }]);
    dav.answer = (_request, response) => { response.end("BEGIN:VCALENDAR\r\nEND:VCALENDAR\r\n"); return true; };
    const { parts, transport } = await trial(own, { calendarLink });
    expect(parts[0]).toMatchObject({ works: true });
    expect(JSON.stringify([parts, transport])).not.toContain("0123456789abcdef");
    expect(dav.asked.every(({ signIn }) => signIn === null)).toBe(true);
  });
});

describe("the servers of a provider", () => {
  const from = (id: string, values: Record<string, string>) => { const entry = services.find((each) => each.id === id) as ServiceEntry; return accountFrom(entry, entry.ways[0] as ServiceEntry["ways"][number], values); };
  it("come from the list", () => {
    const { transport, hosts } = from("icloud", { user: "ada@icloud.com", password: "abcd-efgh" });
    expect(transport).toMatchObject({ user: "ada@icloud.com", mail: { user: "ada", from: "ada@icloud.com", smtpSecurity: "starttls" } });
    expect(hosts).toEqual(["imap.mail.me.com:993", "smtp.mail.me.com:587", "caldav.icloud.com:443", "contacts.icloud.com:443", "*.icloud.com:443"]);
    const entry = services.find(({ id }) => id === "icloud") as ServiceEntry;
    expect(furtherHosts(entry, { ...transport, calendar: null, contacts: null })).toEqual([]);
    expect(() => from("icloud", { user: "ada", password: "x", imap: "evil.example.com" })).toThrow("does not use");
  });
  it("take an app password as the page shows it, and a calendar link only of that provider", () => {
    const values = { user: "ada@gmail.com", password: "abcd efgh\u00a0ijkl mnop" };
    expect(from("gmail-account", values)).toMatchObject({ password: "abcdefghijklmnop", transport: { calendar: null } });
    const calendar_link = "https://calendar.google.com/calendar/ical/ada/private-1/basic.ics";
    expect(from("gmail-account", { ...values, calendar_link })).toMatchObject({ calendarLink: calendar_link, transport: { calendar: { url: "https://calendar.google.com/", link: true } } });
    expect(() => from("gmail-account", { ...values, calendar_link: "https://example.com/a.ics" })).toThrow("not the address of a calendar");
    expect(from("outlook-calendar", { calendar_link: "webcal://outlook.live.com/owa/calendar/1/calendar.ics" })).toMatchObject({ password: "", transport: { mail: null, calendar: { link: true } } });
  });
  it("are read as people write them for another provider", () => {
    const { transport } = from("other-account", { user: "ada@example.com", password: "two words", imap: "IMAP.example.com", smtp: "smtp.example.com:587", calendar: "cal.example.com/dav" });
    expect(transport).toMatchObject({ mail: { imap: "imap.example.com:993", smtp: "smtp.example.com:587", smtpSecurity: "starttls" }, calendar: { url: "https://cal.example.com/dav/" } });
    expect(from("other-account", { user: "a@b.c", password: "two words", imap: "i.example.com" }).password).toBe("two words");
    for (const values of [{}, { user: "a@b.c", imap: "i.example.com" }, { user: "a@b.c", password: "x", smtp: "s.example.com" }, { user: "a@b.c", password: "x", imap: "i.example.com:0" }, { user: "a@b.c", password: "x", files: "https://a:b@example.com" }] as Record<string, string>[]) expect(() => from("other-account", values), JSON.stringify(values)).toThrow();
  });
});

describe("signing in at a Nextcloud", () => {
  type Cloud = DavServer & { agrees: boolean; polls: number; named: string; page: string };
  async function cloud(): Promise<Cloud> {
    const dav = await davServer(), origin = `http://${at(dav.port)}`;
    const state = Object.assign(dav, { agrees: false, polls: 0, named: origin, page: origin });
    dav.collections = [{ href: "/home/ada/work/", name: "Work", kind: "calendar" }, { href: "/home/ada/people/", name: "People", kind: "addressbook" }];
    dav.answer = ({ url }, response) => {
      const json = (value: object) => { response.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify(value)); return true; };
      if (url === "/index.php/login/v2") return json({ poll: { token: "token-wren", endpoint: `${origin}/index.php/login/v2/poll` }, login: `${state.page}/index.php/login/v2/flow/abc` });
      if (url !== "/index.php/login/v2/poll") return false;
      if (!state.agrees || dav.asked.at(-1)?.body !== "token=token-wren") { response.writeHead(404).end("[]"); return true; }
      state.polls++;
      return json({ server: state.named, loginName: "ada", appPassword: password });
    };
    return state;
  }
  const finish = (waitId: string, more: object = {}) => input({ waitId }, { serviceId: "nextcloud", name: "Cloud", allowPrivate: true, ...more });

  it("connects once the person agreed there", async () => {
    const own = await cloud();
    const { server, ada, bob } = await home();
    const address = at(own.port), before = [await lists(ada), openHosts(server)];
    await expect(ada.confirmed("connectors.nextcloudStart", { address: `http://${address}` })).rejects.toMatchObject({ message: expect.stringContaining("Tick") as string });
    await expect(ada.call("connectors.nextcloudStart", { address: `http://${address}`, allowPrivate: true })).rejects.toMatchObject({ code: "password-required" });
    expect(own.asked).toEqual([]);
    const { url, waitId } = await ada.confirmed("connectors.nextcloudStart", { address: `http://${address}`, allowPrivate: true });
    expect(url).toBe(`http://${address}/index.php/login/v2/flow/abc`);
    await expect(ada.confirmed("connectors.addService", finish(waitId))).rejects.toMatchObject({ message: "Your Nextcloud has not said yes yet. Agree there first, then press Done." });
    expect([await lists(ada), openHosts(server)]).toEqual(before);
    own.agrees = true;
    // Nobody else can end it, and it stays for the person who began.
    await ada.confirmed("server.updateSettings", { hostList: [address] });
    await expect(bob.confirmed("connectors.addService", finish(waitId, { allowPrivate: false }))).rejects.toMatchObject({ code: "not-found" });
    // The password is given out once, so it has to outlast a trial that failed.
    const usual = own.answer;
    own.answer = (request, response) => usual(request, response) || (response.writeHead(503).end(), true);
    expect((await ada.confirmed("connectors.addService", finish(waitId))).connector).toBeNull();
    own.answer = usual;
    const { connector, parts } = await ada.confirmed("connectors.addService", finish(waitId));
    expect(parts.map(({ text }) => text)).toEqual(["Calendar: 1 calendar.", "Contacts: 1 address book.", "Files work."]);
    expect(connector?.transport).toMatchObject({ user: "ada", mail: null, calendar: { url: `http://${address}/remote.php/dav/calendars/ada/` }, contacts: { url: `http://${address}/remote.php/dav/addressbooks/users/ada/` }, files: { url: `http://${address}/remote.php/dav/files/ada/` } });
    expect(own.polls).toBe(1);
    await expect(ada.confirmed("connectors.addService", finish(waitId, { name: "Again" }))).rejects.toMatchObject({ code: "not-found" });
  });
  it("is refused when the server names another one", async () => {
    const own = await cloud();
    const { ada } = await home();
    const start = () => ada.confirmed("connectors.nextcloudStart", { address: `http://${at(own.port)}`, allowPrivate: true });
    own.page = "https://evil.example.com";
    await expect(start()).rejects.toMatchObject({ code: "refused", message: expect.stringContaining("https://evil.example.com") as string });
    own.page = `http://${at(own.port)}`;
    const { waitId } = await start();
    Object.assign(own, { agrees: true, named: "https://evil.example.com" });
    await expect(ada.confirmed("connectors.addService", finish(waitId))).rejects.toMatchObject({ code: "refused", message: expect.stringContaining("https://evil.example.com") as string });
    expect(await accounts(ada)).toEqual([]);
    expect(own.asked.every(({ signIn }) => signIn === null)).toBe(true);
  });
  it("ends after twenty minutes, and only in a browser", async () => {
    expect(methodAccess).toMatchObject({ "connectors.nextcloudStart": "browser" });
    const own = await cloud();
    const { ada } = await home();
    const { waitId } = await ada.confirmed("connectors.nextcloudStart", { address: `http://${at(own.port)}`, allowPrivate: true });
    own.agrees = true;
    vi.useFakeTimers({ toFake: ["Date"], now: Date.now() + 20 * 60_000 + 1 });
    await expect(ada.confirmed("connectors.addService", finish(waitId))).rejects.toMatchObject({ code: "not-found" });
  });
});

import { connect as dial, type Socket } from "node:net";
import { afterEach, describe, expect, it } from "vitest";
import { z } from "zod";
import { strFromU8, unzipSync } from "../../../packages/core/node_modules/fflate/esm/browser.js";
import type { FeatureModule } from "../../../packages/core/src/feature.ts";
import { featureModules } from "../../../packages/core/src/features.ts";
import { isAtHome } from "../../../packages/core/src/personal/account-rules.ts";
import { type AccountDefinition, AccountServers, type AccountTalk, type AccountTool, accountsOf } from "../../../packages/core/src/personal/account-server.ts";
import { personalWith } from "../../../packages/core/src/personal/feature.ts";
import type { AccountTransport, Params, PendingRequest } from "../../../packages/protocol/src/index.ts";
import { TestClient } from "../../fixtures/client.ts";
import { startDavServer } from "../../fixtures/dav-server.ts";
import { stepsOf } from "../../fixtures/leaving.ts";
import { type MailServerOptions, startMailServer } from "../../fixtures/mail-server.ts";
import { makeCertificate } from "../../fixtures/sealed.ts";
import { startTestServer, type TestServer } from "../../fixtures/server.ts";

const cleanup: (() => unknown)[] = [];
afterEach(async () => { for (const stop of cleanup.splice(0)) await stop(); });

const certificate = makeCertificate("DNS:mail.test,IP:127.0.0.1");
const secret = "app-password-äöü/7391";
const nothing = { mail: null, calendar: null, contacts: null, files: null, certificate: null };
const text = (said: string) => ({ content: [{ type: "text" as const, text: said }] });
const tool = (name: string, run: AccountTool["run"], more: Partial<AccountTool> = {}): AccountTool => ({ name, description: `Does ${name}.`, parameters: z.object({}), part: "mail", looks: true, quiet: true, asksItself: false, run, ...more });
const card = { kind: "permission", tool: "call_tool", title: "Send this mail?", subject: "Hello", subjectKind: "text", reason: "", rule: "a.send", destructive: false } as Parameters<AccountTalk["ask"]>[0];
const folders = tool("folders", async (_args, account) => text((await (await account.mailbox()).folders()).map(({ path }) => path).join(", ")));
/** What tells the last call of `send` that it is over. */
let ending: AbortSignal | undefined;
const send = tool("send", async (_args, _account, talk) => { ending = talk.signal; const answer = await talk.ask(card); return text(answer.kind === "permission" && answer.allow ? "Sent." : "Not sent."); }, { looks: false, quiet: false, asksItself: true });
const calendars = tool("calendars", async () => text("none"), { part: "calendar" });

const mailServer = async (options: Partial<MailServerOptions> = {}) => { const server = await startMailServer({ certificate, security: "tls", user: "ada", password: secret, ...options }); cleanup.push(server.close); return server; };
const mailAt = (server: { imap: number; smtp: number }, change: Partial<AccountTransport> = {}): AccountTransport => ({
  type: "account", provider: "test", user: "ada", ...nothing, certificate: certificate.fingerprint,
  mail: { imap: `127.0.0.1:${server.imap}`, smtp: `127.0.0.1:${server.smtp}`, smtpSecurity: "tls", from: "ada@example.com" }, ...change,
});

async function start(tools: AccountTool[] = [folders, send, calendars]) {
  const features: FeatureModule[] = featureModules.map((module) => (module.name === "personal" ? personalWith(tools) : module));
  const server = await startTestServer({ features });
  cleanup.unshift(() => server.stop());
  return { server, ada: await server.administrator() };
}
const allow = async (ada: TestClient, ...hosts: string[]) => ada.confirmed("server.updateSettings", { allowedPrivate: [...(await ada.call("server.settings", {})).allowedPrivate, ...hosts] });
const invite = async (server: TestServer, ada: TestClient) => {
  const { code } = await ada.confirmed("users.invite", { role: "member" });
  const bob = new TestClient(server.port);
  expect((await bob.signIn("invitation", { code, username: "bob", password: bob.password })).state).toBe("signed-in");
  await bob.connect();
  return bob;
};
const idOf = async (client: TestClient) => (await client.call("server.info", {})).user.id;
const stateOf = async (client: TestClient, id: string) => (await client.call("connectors.list", {})).find((each) => each.id === id);
/** As the list of services will do it: no method from outside can. */
async function add(server: TestServer, client: TestClient, transport: AccountTransport, { name = "Mail", password = secret } = {}) {
  const userId = await idOf(client);
  const { id } = await server.core.services.connectors.save(userId, { name, scope: "personal", transport, values: { password }, serviceId: "test" });
  return { id, userId };
}
async function connect(server: TestServer, client: TestClient, transport: AccountTransport, more?: Parameters<typeof add>[3]) {
  const added = await add(server, client, transport, more);
  await client.confirmed("connectors.enable", { id: added.id, enabled: true });
  await client.confirmed("connectors.consent", { id: added.id, consent: (await stateOf(client, added.id))?.consent as string });
  await expect.poll(async () => (await stateOf(client, added.id))?.state, { timeout: 10_000 }).toBe("ready");
  return added;
}
/** Has the model call one tool, and gives the conversation. */
async function begin(server: TestServer, client: TestClient, name: string) {
  server.model.script = (request) => (stepsOf(request) ? { text: "Done." } : { calls: [{ name: "call_tool", args: { name, arguments: {} } }] });
  const { id } = await client.call("conversations.create", { kind: "chat" });
  await client.call("conversations.send", { id, text: "go" });
  return id;
}
const pendingOf = async (client: TestClient, id: string) => (await client.call("conversations.open", { id })).pending;
async function cardIn(client: TestClient, id: string): Promise<Extract<PendingRequest, { kind: "permission" }>> {
  await expect.poll(async () => (await pendingOf(client, id)).length, { timeout: 10_000 }).toBe(1);
  return (await pendingOf(client, id))[0] as Extract<PendingRequest, { kind: "permission" }>;
}
const say = (client: TestClient, id: string, requestId: string, allowed = true) => client.call("conversations.answer", { id, requestId, answer: { kind: "permission", allow: allowed } });
const resultIn = async (client: TestClient, id: string) => (await client.settled(id)).events.findLast((event) => event.kind === "tool")?.body as { ok: boolean; text: string };

/** A download with every file of the archive as text. */
async function download(client: TestClient, ticket: string): Promise<string> {
  const answer = await fetch(`${client.origin}/api/download/${ticket}`, { headers: { cookie: client.cookie } });
  expect(answer.status).toBe(200);
  const bytes = new Uint8Array(await answer.arrayBuffer());
  return bytes[0] === 0x50 ? Object.entries(unzipSync(bytes)).map(([name, file]) => `${name}\n${strFromU8(file)}`).join("\n") : strFromU8(bytes);
}

describe("an account", () => {
  it("starts, lists its tools and answers", async () => {
    const mail = await mailServer();
    const { server, ada } = await start();
    await allow(ada, `127.0.0.1:${mail.imap}`, `127.0.0.1:${mail.smtp}`);
    const { id } = await connect(server, ada, mailAt(mail));
    const shown = await stateOf(ada, id);
    // The calendar tool is not there, because this account has no calendar.
    expect(shown?.tools.map(({ name, looks, asks, setting }) => [name, looks, asks === "always", setting])).toEqual([["folders", true, false, "ask"], ["send", false, true, "ask"]]);
    expect(shown?.consent).toBe(`127.0.0.1:${mail.imap}\n127.0.0.1:${mail.smtp}`);
    const talk = await begin(server, ada, "mail.folders");
    await say(ada, talk, (await cardIn(ada, talk)).id);
    expect(await resultIn(ada, talk)).toMatchObject({ ok: true, text: expect.stringContaining("INBOX") });
  });
  it("is added from the list of services alone, and is never shared", async () => {
    const { server, ada } = await start();
    const transport = mailAt({ imap: 993, smtp: 465 });
    const save = (more: Partial<Params<"connectors.save">>) => ada.confirmed("connectors.save", { name: "Mail", scope: "personal", transport, ...more });
    await expect(save({})).rejects.toMatchObject({ message: "Add accounts from the list of services." });
    await expect(save({ serviceId: "test" } as object)).rejects.toMatchObject({ message: "Add accounts from the list of services." });
    const { id, userId } = await add(server, ada, transport);
    // Neither an account under the hand of the person, nor another kind in its place.
    await expect(save({ id, transport: mailAt({ imap: 1, smtp: 2 }) })).rejects.toMatchObject({ message: "Add accounts from the list of services." });
    await expect(save({ id, transport: { type: "remote", url: "https://example.com/mcp", headers: {}, secretHeaders: [], clientId: "" } })).rejects.toMatchObject({ message: "Add accounts from the list of services." });
    await expect(server.core.services.connectors.save(userId, { name: "Other", scope: "shared", transport, serviceId: "test" })).rejects.toThrow("An account is always yours alone.");
    await expect(ada.confirmed("connectors.setValues", { id, values: { other: "x" } })).rejects.toThrow(/Only the password/);
  });
  it("is one for each person, with a sign-in of its own", async () => {
    const mail = await mailServer();
    const { server, ada } = await start();
    await allow(ada, `127.0.0.1:${mail.imap}`, `127.0.0.1:${mail.smtp}`);
    await ada.confirmed("server.updateSettings", { hostList: [`127.0.0.1:${mail.imap}`, `127.0.0.1:${mail.smtp}`] });
    const bob = await invite(server, ada);
    const [hers, his] = [await connect(server, ada, mailAt(mail)), await connect(server, bob, mailAt(mail))];
    for (const [client, own] of [[ada, hers.id], [bob, his.id]] as const) expect((await client.call("connectors.list", {})).filter((each) => each.transport.type === "account").map((each) => each.id)).toEqual([own]);
    for (const client of [ada, bob]) {
      const talk = await begin(server, client, "mail.folders");
      await say(client, talk, (await cardIn(client, talk)).id);
      expect((await resultIn(client, talk)).ok).toBe(true);
    }
    expect(mail.logins).toHaveLength(2);
    // Nobody reaches the account of another, not even the administrator.
    for (const [client, id, userId] of [[bob, hers.id, his.userId], [ada, his.id, hers.userId]] as const) {
      const tries: Promise<unknown>[] = [
        client.confirmed("connectors.setValues", { id, values: { password: "x" } }), client.confirmed("connectors.enable", { id, enabled: false }), client.confirmed("connectors.delete", { id }),
        client.confirmed("connectors.consent", { id, consent: "x" }), client.call("connectors.restart", { id }), client.confirmed("connectors.setTool", { id, tool: "folders", setting: "allow" }),
        client.call("connectors.history", { id }), client.call("connectors.setAlwaysLoad", { id, alwaysLoad: true }), client.call("connectors.resources", { id }), client.confirmed("connectors.allowHost", { id, host: "127.0.0.1:1" }),
      ];
      for (const result of await Promise.allSettled(tries)) expect(result).toMatchObject({ status: "rejected", reason: { code: "not-found" } });
      expect(() => server.core.services.connectors.account(userId, id)).toThrow("That account is no longer connected.");
      expect(() => accountsOf(server.core.services).openFor(userId, id)).toThrow("That account is no longer connected.");
    }
  });
  it("opens for nobody while it is switched off, not agreed to or removed", async () => {
    const mail = await mailServer();
    const { server, ada } = await start();
    await allow(ada, `127.0.0.1:${mail.imap}`, `127.0.0.1:${mail.smtp}`);
    const { id, userId } = await add(server, ada, mailAt(mail));
    const open = () => accountsOf(server.core.services).openFor(userId, id);
    expect(open).toThrow("This account is switched off.");
    await ada.confirmed("connectors.enable", { id, enabled: true });
    expect(open).toThrow("This account is switched off.");
    await ada.confirmed("connectors.consent", { id, consent: (await stateOf(ada, id))?.consent as string });
    const kept = open();
    expect(await (await kept.mailbox()).folders()).not.toHaveLength(0);
    await ada.confirmed("connectors.enable", { id, enabled: false });
    expect(open).toThrow("This account is switched off.");
    // Also for whoever opened it before.
    await expect(kept.mailbox()).rejects.toThrow("This account is switched off.");
    await ada.confirmed("connectors.delete", { id });
    expect(open).toThrow("That account is no longer connected.");
    expect(mail.logins).toHaveLength(1);
  });
});

describe("a tool that asks itself", () => {
  it("gets no second card, cannot be allowed, and its card is for a person", async () => {
    const { server, ada } = await start();
    await allow(ada, "127.0.0.1:993", "127.0.0.1:465");
    const { id: account } = await connect(server, ada, mailAt({ imap: 993, smtp: 465 }));
    await expect(ada.confirmed("connectors.setTool", { id: account, tool: "send", setting: "allow" })).rejects.toThrow("This always asks.");
    const id = await begin(server, ada, "mail.send");
    const shown = await cardIn(ada, id);
    expect(shown).toMatchObject({ title: "Send this mail?", personOnly: true, rule: null });
    await say(ada, id, shown.id);
    expect(await resultIn(ada, id)).toMatchObject({ ok: true, text: expect.stringContaining("Sent.") });
    await ada.confirmed("connectors.setTool", { id: account, tool: "send", setting: "block" });
    expect((await resultIn(ada, await begin(server, ada, "mail.send"))).ok).toBe(false);
  });
  it("does not hold up another call while its card is open, and loses the card when the account is switched off", async () => {
    const mail = await mailServer();
    const { server, ada } = await start();
    await allow(ada, `127.0.0.1:${mail.imap}`, `127.0.0.1:${mail.smtp}`);
    const { id: account } = await connect(server, ada, mailAt(mail));
    await ada.confirmed("connectors.setTool", { id: account, tool: "folders", setting: "allow" });
    const waiting = await begin(server, ada, "mail.send");
    await cardIn(ada, waiting);
    expect(await resultIn(ada, await begin(server, ada, "mail.folders"))).toMatchObject({ ok: true });
    expect(await pendingOf(ada, waiting)).toHaveLength(1);
    expect(ending?.aborted).toBe(false);
    await ada.confirmed("connectors.enable", { id: account, enabled: false });
    expect((await resultIn(ada, waiting)).ok).toBe(false);
    expect(await pendingOf(ada, waiting)).toEqual([]);
    expect(ending?.aborted).toBe(true);
  });
});

describe("where an account connects", () => {
  it("opens its hosts with their ports, and only once agreed to", async () => {
    const { server, ada } = await start();
    const transport = mailAt({ imap: 993, smtp: 587 }, { certificate: null, mail: { imap: "imap.example.com:993", smtp: "smtp.example.com:587", smtpSecurity: "starttls", from: "a@example.com" }, calendar: { url: "https://dav.example.com/cal/" }, files: { url: "https://cloud.example.com:8443/dav" } });
    const { id, userId } = await add(server, ada, transport);
    const hosts = () => server.core.services.connectors.remoteHosts([userId]);
    await ada.confirmed("connectors.enable", { id, enabled: true });
    expect(hosts()).toEqual([]);
    const consent = (await stateOf(ada, id))?.consent as string;
    expect(consent.split("\n")).toEqual(["imap.example.com:993", "smtp.example.com:587", "dav.example.com:443", "cloud.example.com:8443"]);
    await expect(ada.confirmed("connectors.consent", { id, consent, hosts: ["p1.example.com"] })).rejects.toThrow(/name and port/);
    await ada.confirmed("connectors.consent", { id, consent, hosts: ["*.example.com:443"] });
    expect(new Set(hosts())).toEqual(new Set([...consent.split("\n"), "*.example.com:443"]));
  });
  it("can be agreed to by a member when every host and port is on the administrator's list, and not when one is missing", async () => {
    const { server, ada } = await start();
    const bob = await invite(server, ada);
    const { id } = await add(server, bob, mailAt({ imap: 0, smtp: 0 }, { certificate: null, mail: { imap: "imap.example.com:993", smtp: "smtp.example.com:587", smtpSecurity: "starttls", from: "b@example.com" } }));
    await bob.confirmed("connectors.enable", { id, enabled: true });
    const consent = (await stateOf(bob, id))?.consent as string;
    const list = (hostList: string[]) => ada.confirmed("server.updateSettings", { hostList });
    for (const missing of [["imap.example.com:993"], ["imap.example.com:993", "smtp.example.com:465"], ["smtp.example.com:587"]]) {
      await list(missing);
      await expect(bob.confirmed("connectors.consent", { id, consent })).rejects.toThrow(/not on the administrator's list/);
    }
    await list(["imap.example.com:993", "smtp.example.com:587"]);
    await bob.confirmed("connectors.consent", { id, consent });
  });
  it("never dials a host that this person did not agree to for this account, though it is open for another", async () => {
    const dialled: string[] = [];
    const definitions: Record<string, AccountDefinition> = {
      ada: { transport: mailAt({ imap: 993, smtp: 465 }), password: secret, hosts: ["127.0.0.1:993", "127.0.0.1:465"] },
      // What his account names is not what he agreed to.
      bob: { transport: mailAt({ imap: 993, smtp: 465 }, { calendar: { url: "http://127.0.0.1:80/" } }), password: secret, hosts: ["127.0.0.1:994"] },
    };
    const servers = new AccountServers({ account: (userId) => definitions[userId]!, timeZone: () => "UTC", log: () => {}, tools: [], dial: () => async ({ host, port }) => { dialled.push(`${host}:${port}`); throw new Error("closed"); } });
    const his = servers.openFor("bob", "x");
    expect([his.agreed("127.0.0.1", 993), his.agreed("127.0.0.1", 994)]).toEqual([false, true]);
    await expect(his.mailbox()).rejects.toThrow();
    await expect(his.dav("calendar").collections("calendar")).rejects.toThrow();
    await expect(his.handOver({ from: "b@example.com", to: ["a@example.com"] }, Buffer.from("x"))).rejects.toThrow();
    expect(dialled).toEqual([]);
    await expect(servers.openFor("ada", "x").mailbox()).rejects.toThrow();
    expect(dialled).toEqual(["127.0.0.1:993"]);
  });
});

describe("a certificate that nobody vouches for", () => {
  it("is agreed to only for a server at home, however its address is written", async () => {
    expect(["127.0.0.1", "192.168.1.4", "nas.local", "[fd00::1]", "2130706433"].map(isAtHome)).toEqual([true, true, true, true, true]);
    expect(["mail.example.com", "8.8.8.8", "134744072", "0x8080808", "[2001:4860:4860::8888]"].map(isAtHome)).toEqual([false, false, false, false, false]);
    const { server, ada } = await start();
    const at = (host: string, change: Partial<AccountTransport> = {}) => add(server, ada, mailAt({ imap: 1, smtp: 1 }, { mail: { imap: `${host}:993`, smtp: null, smtpSecurity: "tls", from: "" }, ...change }), { name: `m${Math.random()}` });
    for (const host of ["mail.example.com", "8.8.8.8", "134744072"]) await expect(at(host)).rejects.toThrow(/only from a server in your home network/);
    await expect(at("127.0.0.1", { certificate: "" })).rejects.toThrow(/not the SHA-256/);
    await expect(at("mail.example.com", { certificate: null, files: { url: "http://cloud.example.com/dav" } })).rejects.toThrow(/without encryption/);
    await expect(at("mail.example.com", { certificate: null, files: { url: "https://ada:word@cloud.example.com/dav" } })).rejects.toThrow(/without a name or password/);
    await at("127.0.0.1");
    await at("mail.example.com", { certificate: null });
  });
  it("does not count at the outside servers of an account that also has one at home", async () => {
    const outside = await mailServer();
    const cloud = await startDavServer({ certificate, user: "ada", password: secret });
    cleanup.push(cloud.close);
    const transport = mailAt(outside, { mail: { imap: `mail.test.example:${outside.imap}`, smtp: `mail.test.example:${outside.smtp}`, smtpSecurity: "tls", from: "a@example.com" }, calendar: { url: `https://cloud.example:${cloud.port}/` }, files: { url: "https://192.168.1.4/" } });
    const servers = new AccountServers({
      account: () => ({ transport, password: secret, hosts: [`mail.test.example:${outside.imap}`, `mail.test.example:${outside.smtp}`, `cloud.example:${cloud.port}`] }), timeZone: () => "UTC", log: () => {}, tools: [],
      dial: () => ({ port }) => new Promise<Socket>((resolve, reject) => { const socket = dial(port, "127.0.0.1", () => resolve(socket)); socket.once("error", reject); }),
    });
    cleanup.push(() => servers.closeAll());
    const account = servers.openFor("ada", "x");
    await expect(account.mailbox()).rejects.toMatchObject({ code: "certificate" });
    await expect(account.handOver({ from: "a@example.com", to: ["b@example.com"] }, Buffer.from("x"))).rejects.toMatchObject({ code: "certificate" });
    await expect(account.dav("calendar").collections("calendar")).rejects.toMatchObject({ code: "certificate" });
    expect(JSON.stringify([outside.seen, outside.logins, cloud.asked])).toBe(JSON.stringify([[], [], []]));
  });
});

describe("the password", () => {
  it("is in no answer, log, audit, export or conversation, also when the server repeats it", async () => {
    const sent = [secret, Buffer.from(secret).toString("base64"), Buffer.from(`\0ada\0${secret}`).toString("base64"), encodeURIComponent(secret)];
    const mail = await mailServer({ answersSignIn: { imap: `NO [UNAVAILABLE] later ${sent.join(" ")}`, smtp: `454 later ${sent.join(" ")}` } });
    const hand = tool("hand", async (_args, account) => { await account.handOver({ from: "ada@example.com", to: ["bob@example.com"] }, Buffer.from("Subject: x\r\n\r\nx")); return text("sent"); });
    const odd = tool("odd", async () => { throw new Error(`Broken by ${secret}`); });
    const { server, ada } = await start([folders, hand, odd]);
    const bob = await invite(server, ada);
    await allow(ada, `127.0.0.1:${mail.imap}`, `127.0.0.1:${mail.smtp}`);
    const { id, userId } = await connect(server, ada, mailAt(mail));
    for (const name of ["folders", "hand", "odd"]) await ada.confirmed("connectors.setTool", { id, tool: name, setting: "allow" });
    const talks: string[] = [];
    for (const name of ["folders", "hand", "odd"]) {
      const talk = await begin(server, ada, `mail.${name}`);
      const { ok, text: said } = await resultIn(ada, talk);
      expect(ok).toBe(false);
      // What the server said is passed on, without the password.
      if (name !== "odd") expect(said).toMatch(/later \[hidden\]/);
      talks.push(talk);
    }
    // It did arrive where it belongs, so the server had something to repeat.
    expect(mail.seen.length).toBeGreaterThan(0);
    await ada.confirmed("connectors.setValues", { id, values: { password: secret } });
    const seen = [
      ...await Promise.all(talks.map((talk) => ada.call("conversations.open", { id: talk }))), await ada.call("connectors.list", {}), await bob.call("connectors.list", {}), await ada.call("connectors.history", { id }),
      await ada.call("server.audit", {}), await download(ada, (await ada.confirmed("account.export", {})).ticket), await download(ada, (await ada.confirmed("server.diagnostics", {})).ticket), server.log, server.model.requests, server.core.services.spaces.get(userId).db.all("SELECT * FROM connectors"), server.core.services.spaces.get(userId).db.all("SELECT * FROM connector_calls"),
    ];
    for (const [index, place] of seen.entries()) for (const form of sent) expect(JSON.stringify(place).includes(JSON.stringify(form).slice(1, -1)), `place ${index}`).toBe(false);
    expect(server.log.join("\n")).toContain("Tool odd of an account: Error");
  });
  it("does not show in part either, when what the server says is cut inside it", async () => {
    const mail = await mailServer({ answersSignIn: { imap: `NO [UNAVAILABLE] ${"x".repeat(290)}${secret}`, smtp: "454 later" } });
    const { server, ada } = await start();
    await allow(ada, `127.0.0.1:${mail.imap}`, `127.0.0.1:${mail.smtp}`);
    const { id } = await connect(server, ada, mailAt(mail));
    await ada.confirmed("connectors.setTool", { id, tool: "folders", setting: "allow" });
    const { text: said } = await resultIn(ada, await begin(server, ada, "mail.folders"));
    expect(said).toContain("xxx[hidden]");
    expect(said).not.toContain(secret.slice(0, 4));
  });
  it("is forgotten when the account moves to another server", async () => {
    const { server, ada } = await start();
    const { id, userId } = await add(server, ada, mailAt({ imap: 993, smtp: 465 }));
    expect((await stateOf(ada, id))?.missingValues).toEqual([]);
    await server.core.services.connectors.save(userId, { id, name: "Mail", scope: "personal", transport: mailAt({ imap: 994, smtp: 465 }), serviceId: "test" });
    expect((await stateOf(ada, id))?.missingValues).toEqual(["password"]);
  });
});

describe("the mailbox", () => {
  const own = async (idleMs: number) => {
    const mail = await mailServer();
    const definition: AccountDefinition = { transport: mailAt(mail), password: secret, hosts: [`127.0.0.1:${mail.imap}`] };
    const open = new Set<Socket>();
    const servers = new AccountServers({ account: () => ({ ...definition }), timeZone: () => "UTC", log: () => {}, tools: [], idleMs, dial: () => ({ port }) => new Promise<Socket>((resolve) => { const socket = dial(port, "127.0.0.1", () => { open.add(socket); resolve(socket); }); socket.once("close", () => open.delete(socket)); }) });
    cleanup.push(() => servers.closeAll());
    return { mail, servers, open, definition };
  };
  it("is shared by the calls of one person, closes when nobody uses it, and opens again", async () => {
    const { mail, servers, open } = await own(50);
    const box = await servers.openFor("ada", "x").mailbox();
    await Promise.all([box.folders(), (await servers.openFor("ada", "x").mailbox()).folders()]);
    expect(mail.logins).toHaveLength(1);
    await expect.poll(() => open.size).toBe(0);
    expect(await box.folders()).not.toHaveLength(0);
    expect(mail.logins).toHaveLength(2);
  });
  it("is opened again with a new password, and ends with the account", async () => {
    const { mail, servers, open, definition } = await own(60_000);
    const box = await servers.openFor("ada", "x").mailbox();
    definition.password = "another";
    await expect(box.folders()).rejects.toMatchObject({ code: "password" });
    definition.password = secret;
    await box.folders();
    expect(mail.logins.length).toBeGreaterThanOrEqual(2);
    servers.closeAll("bob");
    expect(open.size).toBe(1);
    servers.closeAll("ada");
    await expect.poll(() => open.size).toBe(0);
  });
});

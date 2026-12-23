import { execFileSync } from "node:child_process";
import { X509Certificate } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { request } from "node:http";
import { request as requestSafely } from "node:https";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { WebSocket } from "ws";
import { addressOf } from "../../../packages/core/src/address/address.ts";
import { readAddress, type SavedAddress, writeAddress } from "../../../packages/core/src/address/store.ts";
import { SERVER_OWNER } from "../../../packages/core/src/storage/secrets.ts";
import type { AddressCheckAnswer, MethodName } from "../../../packages/protocol/src/index.ts";
import { TestClient } from "../../fixtures/client.ts";
import { startTestServer, type TestServer } from "../../fixtures/server.ts";

const front = "https://nas.example.ts.net";
const day = 24 * 3600_000;
const passed = { step: "report", secure: true, socket: true, worker: true };
const changes: [MethodName, object][] = [
  ["address.propose", { way: "front", url: front }], ["address.startCheck", {}], ["address.use", { trustProxy: false }], ["address.setHome", { home: "192.168.1.20" }],
  ["address.renew", {}], ["address.remove", {}], ["address.setPlain", { allowed: true }],
];

/** Two certificates with their keys. Only this computer has seen them. */
const folder = mkdtempSync(join(tmpdir(), "nh-check-"));
const certificates: { certificate: string; key: string }[] = [];
beforeAll(() => {
  for (const name of ["ada.duckdns.org", "new.duckdns.org"]) {
    const [keyFile, file] = [join(folder, `${name}.key`), join(folder, `${name}.pem`)];
    execFileSync("openssl", ["req", "-x509", "-newkey", "rsa:2048", "-nodes", "-days", "2", "-subj", `/CN=${name}`, "-addext", `subjectAltName=DNS:${name}`, "-keyout", keyFile, "-out", file], { stdio: "ignore" });
    certificates.push({ certificate: readFileSync(file, "utf8"), key: readFileSync(keyFile, "utf8") });
  }
});
afterAll(() => rmSync(folder, { recursive: true, force: true }));

let server: TestServer, ada: TestClient, looked: string[], found: string[];
const extra: TestServer[] = [];
/** The names in these tests must not be asked of a real name server. */
const withoutLookup = ({ core }: TestServer) => { core.services.network.lookup = async (name) => { looked.push(name); return found; }; };
beforeEach(async () => {
  [looked, found] = [[], ["192.168.1.20"]];
  server = await startTestServer();
  withoutLookup(server);
  ada = await server.administrator();
});
afterEach(async () => { vi.useRealTimers(); ada.close(); await Promise.all([server, ...extra.splice(0)].map((one) => one.stop())); });

const db = () => server.core.services.db;
const saved = () => readAddress(db());
const status = () => ada.call("address.status", {});
const propose = (url = front) => ada.confirmed("address.propose", { way: "front", url });
const link = async () => (await ada.confirmed("address.startCheck", {})).link;
const tokenOf = (address: string) => address.split("/").at(-1) ?? "";
/** A browser at the proxy in front, which speaks plain http to the server. */
const phone = (url = front) => new TestClient(server.port, url, new URL(url).host);
const post = (client: TestClient, body: object | string, headers: Record<string, string> = {}) => client.http("POST", "/api/address-check", typeof body === "string" ? body : JSON.stringify(body), headers);
const cookieOf = (reply: { headers: Record<string, string | string[] | undefined> }) => String(reply.headers["set-cookie"]?.[0]);
const checksOf = (reply: { body: string }) => (JSON.parse(reply.body) as AddressCheckAnswer).checks;
/** Opens the link as a phone does that finds everything in order. */
async function check(address: string, result: object = passed) {
  const client = phone();
  const token = tokenOf(address);
  client.cookie = cookieOf(await post(client, { token, step: "start" })).split(";")[0] ?? "";
  return post(client, { token, ...result });
}
/** As the network helper passes a request on that came from another address. */
const from = (address: string, body: object, cookie = "") => new Promise<{ status: number; headers: Record<string, string | string[] | undefined>; body: string }>((resolve, reject) => {
  const sent = request({ socketPath: join(server.core.services.config.runDir, "core.sock"), method: "POST", path: "/api/address-check", headers: { host: "nas.example.ts.net", origin: front, "x-nh-request": "1", "x-nh-client": address, "x-nh-scheme": "http", ...(cookie ? { cookie } : {}) } }, async (answer) => {
    let text = "";
    for await (const part of answer) text += String(part);
    resolve({ status: answer.statusCode ?? 0, headers: answer.headers, body: text });
  });
  sent.on("error", reject);
  sent.end(JSON.stringify(body));
});
async function checkFrom(address: string) {
  const token = tokenOf(await link());
  const cookie = cookieOf(await from(address, { token, step: "start" })).split(";")[0];
  return from(address, { token, ...passed }, cookie);
}
const connect = (url: string, headers: Record<string, string>) => new Promise<{ said: string; status: number }>((resolve) => {
  const socket = new WebSocket(`ws://127.0.0.1:${server.port}${url}`, { headers });
  let said = "";
  socket.on("message", (data) => { said += String(data); });
  socket.on("unexpected-response", (_asked, answer) => { answer.resume(); resolve({ said, status: answer.statusCode ?? 0 }); });
  socket.on("close", () => resolve({ said, status: 101 }));
  socket.on("error", () => undefined);
});
/** An address in use whose certificate the server has itself. */
async function inUse(which = 0, change: Partial<SavedAddress> = {}) {
  const { certificate, key } = certificates[which] as (typeof certificates)[number];
  const current: SavedAddress = { url: `https://ada.duckdns.org:${server.port}`, way: "name", certificate, ...change };
  server.core.services.secrets.set(SERVER_OWNER, "address-key", key);
  writeAddress(db(), { current });
  await addressOf(server.core.services).apply();
  return current;
}

describe("the address", () => {
  it("is the administrator's alone, and each change needs the password", async () => {
    const { code } = await ada.confirmed("users.invite", { role: "member" });
    const bob = new TestClient(server.port);
    await bob.signIn("invitation", { code, username: "bob", password: bob.password });
    await bob.connect();
    for (const [method, params] of [["address.status", {}] as const, ...changes]) {
      await expect(bob.raw(method, params, { password: bob.password }), method).rejects.toThrow("Only an administrator can do this.");
    }
    for (const [method, params] of changes) await expect(ada.raw(method, params), method).rejects.toMatchObject({ code: "password-required" });
    const { key } = await ada.confirmed("apiKeys.create", { name: "k", access: "change" });
    const ask = async (method: string, params: object) => (await ada.http("POST", `/api/v1/${method}`, JSON.stringify({ params, confirm: { password: ada.password } }), { authorization: `Bearer ${key}` })).status;
    expect(await ask("address.status", {})).toBe(200);
    for (const [method, params] of changes) expect(await ask(method, params), method).toBe(403);
    await propose();
    await expect.poll(() => ada.events.some(({ type }) => type === "address.changed")).toBe(true);
    expect(bob.events.some(({ type }) => type === "address.changed")).toBe(false);
    bob.close();
  });
  it("is empty on a new server", async () => {
    expect(await status()).toEqual({ here: { url: `http://localhost:${server.port}`, secure: false }, current: null, proposed: null, plain: true, fixedByEnvironment: false, terms: null, fingerprint: null });
    for (const [method, params] of changes.slice(1, -1)) await expect(ada.raw(method, params, { password: ada.password }), method).rejects.toMatchObject({ code: /conflict|invalid|refused/ });
  });
  it("cannot be changed here when it is set where the server is started", async () => {
    const fixed = await startTestServer({ env: { NH_PUBLIC_URL: "https://chat.example", NH_TRUSTED_PROXY: "127.0.0.1/32" } });
    extra.push(fixed);
    const client = new TestClient(fixed.port, "https://chat.example", "chat.example");
    await client.signIn("setup", { code: fixed.setupCode(), username: "ada", password: client.password });
    await client.connect();
    expect(await client.call("address.status", {})).toMatchObject({ here: { url: "https://chat.example", secure: true }, current: null, proposed: null, fixedByEnvironment: true });
    for (const [method, params] of changes) await expect(client.raw(method, params, { password: client.password }), method).rejects.toThrow("This address is set where the container is started.");
    expect((await post(client, { token: "x", step: "start" })).status).toBe(410);
    client.close();
  });
});

describe("a proxy in front", () => {
  it("is tried only at an https name of its own", async () => {
    for (const url of [`${front}/chat`, `${front}/?a=1`, `${front}#a`, "http://nas.example.ts.net", "nas.example.ts.net", "https://192.168.1.20", "https://[fd00::5]", "https://ada:x@nas.example", "https://localhost:9000", "https://a.localhost", "https://nas.example.", "https://*.example", ""]) {
      await expect(propose(url), url).rejects.toMatchObject({ code: "invalid" });
    }
    expect(saved().proposed).toBeNull();
    expect((await propose(` ${front}/ `)).proposed).toEqual({ url: front, way: "front", step: "check", problem: "", checks: [], proxy: null });
    expect((await propose("https://NAS.example:8443")).proposed?.url).toBe("https://nas.example:8443");
  });
  it("cannot be one that people here use without encryption, because they would be shut out", async () => {
    const other = new TestClient(server.port, `http://nas.lan:${server.port}`, `nas.lan:${server.port}`);
    await other.signIn("signin", { username: "ada", password: other.password });
    await other.connect();
    for (const url of [`https://nas.lan:${server.port}`, `https://nas.local:${server.port}`]) await expect(other.confirmed("address.propose", { way: "front", url }), url).rejects.toThrow(/of its own/);
    await other.confirmed("address.propose", { way: "front", url: "https://nas.lan:8443" });
    expect((await other.http("GET", "/api/session")).body).toContain('"signed-in"');
    other.close();
  });
  it("is used once its check has passed, and the address before goes on until then", async () => {
    expect((await phone().http("GET", "/health")).status).toBe(200);
    expect((await phone().http("GET", "/api/session")).status).toBe(421);
    await expect(ada.confirmed("address.startCheck", {})).rejects.toMatchObject({ code: "conflict" });
    await propose();
    expect((await phone().http("GET", "/api/session")).status).toBe(200);
    await expect(ada.confirmed("address.use", { trustProxy: false })).rejects.toThrow(/has not passed/);

    const address = await link();
    expect(address).toMatch(/^https:\/\/nas\.example\.ts\.net\/#\/address-check\/[\w-]{32}$/);
    const reply = await check(address);
    expect([reply.status, checksOf(reply).map(({ id, ok }) => [id, ok])]).toEqual([200, [["lookup", true], ["secure", true], ["socket", true], ["cookie", true], ["worker", true]]]);
    expect(looked).toEqual(["nas.example.ts.net"]);
    expect((await status()).proposed?.checks).toEqual(checksOf(reply));

    expect(await ada.confirmed("address.use", { trustProxy: false })).toMatchObject({ current: { url: front, way: "front", until: null, renewsAt: null, problem: "", home: null }, proposed: null, plain: true });
    expect(addressOf(server.core.services).origin()).toBe(front);
    expect((await ada.http("GET", "/api/session")).body).toContain('"signed-in"');
    // Another one that is tried changes nothing for the one in use, and giving it up neither.
    await propose("https://new.example.ts.net");
    expect((await phone().http("GET", "/api/session")).status).toBe(200);
    expect(await ada.confirmed("address.remove", {})).toMatchObject({ current: { url: front }, proposed: null });
    expect((await phone("https://new.example.ts.net").http("GET", "/api/session")).status).toBe(421);
  });
  it("is dropped after a day, and one that takes its place ends its link", async () => {
    await propose();
    const old = tokenOf(await link());
    await propose("https://new.example.ts.net");
    expect(saved().proposed?.url).toBe("https://new.example.ts.net");
    expect((await post(ada, { token: old, step: "start" })).status).toBe(410);
    await propose();
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(Date.now() + day - 60_000);
    expect((await status()).proposed?.url).toBe(front);
    vi.setSystemTime(Date.now() + 120_000);
    expect((await status()).proposed).toBeNull();
    expect(addressOf(server.core.services).fronts()).toEqual([]);
    await expect(ada.confirmed("address.startCheck", {})).rejects.toMatchObject({ code: "conflict" });
  });
});

describe("the link of a check", () => {
  it("works for ten minutes and one report, and needs no sign-in", async () => {
    await propose();
    const token = tokenOf(await link());
    expect((await check(token)).status).toBe(200);
    const again = await check(token);
    expect([again.status, JSON.parse(again.body)]).toEqual([410, { problem: "This link has ended. Make a new one on the Address page." }]);
    const [first, second] = [tokenOf(await link()), tokenOf(await link())];
    expect([(await post(ada, { token: first, step: "start" })).status, (await post(ada, { token: second, step: "start" })).status]).toEqual([410, 200]);
    const { expiresAt } = await ada.confirmed("address.startCheck", {});
    expect(Math.round((Date.parse(expiresAt) - Date.now()) / 60_000)).toBe(10);
    const late = tokenOf(await link());
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(Date.now() + 10 * 60_000 + 1000);
    expect((await post(ada, { token: late, ...passed })).status).toBe(410);
  });
  it("finds out whether a cookie comes back, and without one the address is not used", async () => {
    await propose();
    const token = tokenOf(await link());
    const started = await post(phone(), { token, step: "start" });
    expect(cookieOf(started)).toMatch(/^__Secure-nh_check=[\w-]+; Path=\/api\/address-check; HttpOnly; Secure; SameSite=Strict; Max-Age=600$/);
    expect(cookieOf(started)).not.toContain(token);
    const reply = await post(phone(), { token, ...passed });
    expect(checksOf(reply).find(({ id }) => id === "cookie")).toMatchObject({ ok: false, problem: expect.stringContaining("cookie") as string });
    await expect(ada.confirmed("address.use", { trustProxy: false })).rejects.toThrow(/has not passed/);
  });
  it("says what failed, and only a name that is not found blocks nothing", async () => {
    found = [];
    await propose();
    for (const [failed, words] of [["secure", /without encryption/], ["socket", /Switch on WebSocket in the proxy/], ["worker", /does not trust this certificate yet/]] as const) {
      const checks = checksOf(await check(await link(), { ...passed, [failed]: false }));
      expect(checks.filter(({ ok }) => !ok).map(({ id }) => id)).toEqual(["lookup", failed]);
      expect(checks.find(({ id }) => id === failed)?.problem).toMatch(words);
      await expect(ada.confirmed("address.use", { trustProxy: false })).rejects.toThrow(/has not passed/);
    }
    expect(checksOf(await check(await link()))[0]).toMatchObject({ id: "lookup", ok: false, problem: expect.stringContaining("Your router may hide names") as string });
    expect((await ada.confirmed("address.use", { trustProxy: false })).current?.url).toBe(front);
  });
  it("forgets what the link before found, so that nobody takes it for an answer of the new one", async () => {
    await propose();
    await check(await link());
    expect((await status()).proposed?.checks).toHaveLength(5);
    await link();
    await expect.poll(async () => (await status()).proposed?.checks.map(({ id }) => id)).toEqual(["lookup"]);
    await expect(ada.confirmed("address.use", { trustProxy: false })).rejects.toThrow(/has not passed/);
  });
  it("counts only at the address that is being tried", async () => {
    await propose();
    const token = tokenOf(await link());
    ada.cookie += `; ${cookieOf(await post(ada, { token, step: "start" })).split(";")[0]}`;
    expect(checksOf(await post(ada, { token, ...passed })).every(({ ok }) => ok)).toBe(true);
    await expect(ada.confirmed("address.use", { trustProxy: false })).rejects.toThrow(/has not passed/);
  });
  it("does not look a name up while the server is offline", async () => {
    await ada.confirmed("server.updateSettings", { offline: true });
    await propose();
    expect(checksOf(await check(await link()))[0]).toMatchObject({ id: "lookup", ok: null });
    expect(looked).toEqual([]);
  });
  it("is refused to other sites, in a large message, and more than ten times a minute", async () => {
    await propose();
    const token = tokenOf(await link());
    const start = { token, step: "start" };
    const client = phone();
    // Another site can waste nothing of the ten.
    for (let i = 0; i < 12; i++) expect((await post(client, start, { origin: "https://evil.example" })).status).toBe(403);
    expect((await post(client, start, { "x-nh-request": "" })).status).toBe(403);
    expect((await client.http("GET", "/api/address-check")).status).toBe(404);
    expect((await post(client, " ".repeat(5000))).status).toBe(413);
    expect((await post(client, "{")).status).toBe(400);
    for (let i = 0; i < 8; i++) expect((await post(client, start)).status).toBe(200);
    const refused = await post(client, start);
    expect([refused.status, refused.headers["retry-after"]]).toEqual([429, "60"]);
    // Somebody elsewhere has ten of their own, and a minute later they are there again.
    expect((await from("192.168.1.9", start)).status).toBe(200);
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(Date.now() + 61_000);
    expect((await post(client, start)).status).toBe(200);
  });
  it("opens one short connection for whoever has the token, and only on the page's own site", async () => {
    await propose();
    const token = tokenOf(await link());
    const own = { host: "nas.example.ts.net", origin: front };
    expect(await connect(`/api/address-check?token=${token}`, own)).toEqual({ said: '{"ok":true}', status: 101 });
    expect((await connect(`/api/address-check?token=${token}`, { ...own, origin: "https://evil.example" })).status).toBe(403);
    for (const wrong of ["?token=x", ""]) expect((await connect(`/api/address-check${wrong}`, own)).status).toBe(410);
    await check(token);
    expect((await connect(`/api/address-check?token=${token}`, own)).status).toBe(410);
  });
});

describe("the word of a proxy on where a request came from", () => {
  it("is not offered when the check came from where the administrator is", async () => {
    await propose();
    expect((await check(await link())).status).toBe(200);
    expect((await status()).proposed?.proxy).toBeNull();
    await expect(ada.confirmed("address.use", { trustProxy: true })).rejects.toMatchObject({ code: "invalid" });
    expect(saved().current).toBeNull();
  });
  it("counts after the administrator ticked it, and not without", async () => {
    const told: string[][] = [];
    const { network } = server.core.services;
    const useAddress = network.useAddress.bind(network);
    network.useAddress = (setting) => { told.push(setting.proxies); return useAddress(setting); };
    await propose();
    await checkFrom("172.17.0.1");
    expect((await status()).proposed?.proxy).toBe("172.17.0.1");
    await ada.confirmed("address.use", { trustProxy: false });
    expect(told.at(-1)).toEqual([]);
    await propose();
    await checkFrom("172.17.0.1");
    await ada.confirmed("address.use", { trustProxy: true });
    expect(told.at(-1)).toEqual(["172.17.0.1"]);
    // From now on the address is that of the phone and not of a proxy, so it is not offered.
    await propose();
    await checkFrom("192.168.1.33");
    expect((await status()).proposed?.proxy).toBeNull();
  });
});

describe("nobody is locked out", () => {
  const refuseOnce = (reason: string) => {
    const { network } = server.core.services;
    const useAddress = network.useAddress.bind(network);
    network.useAddress = async () => { network.useAddress = useAddress; throw new Error(reason); };
  };
  it("when the network helper refuses a proposal, a removal or an address to be used", async () => {
    const current = await inUse();
    const { secrets } = server.core.services;
    const key = secrets.get(SERVER_OWNER, "address-key");
    const before = structuredClone(saved());
    refuseOnce("No.");
    await expect(propose()).rejects.toThrow(/nothing was changed: No\./);
    expect(saved()).toEqual(before);

    // The helper itself finds that this key is of another certificate.
    const [, other] = certificates;
    const checks = (["secure", "socket", "cookie", "worker"] as const).map((id) => ({ id, ok: true, problem: "" }));
    const proposed = { url: `https://new.duckdns.org:${server.port}`, way: "name" as const, certificate: other?.certificate ?? "", at: Date.now(), step: "check" as const, checks };
    writeAddress(db(), { proposed });
    secrets.set(SERVER_OWNER, "address-key-next", key ?? "");
    await expect(ada.confirmed("address.use", { trustProxy: false })).rejects.toThrow(/nothing was changed/);
    expect(saved()).toMatchObject({ current, proposed: { url: proposed.url } });
    expect([secrets.get(SERVER_OWNER, "address-key"), secrets.get(SERVER_OWNER, "address-key-next")]).toEqual([key, key]);
    expect((await new TestClient(server.port, `http://ada.duckdns.org:${server.port}`, `ada.duckdns.org:${server.port}`).http("GET", "/api/session")).status).toBe(200);

    // With its own key it is taken, and the secrets of the address before are gone.
    secrets.set(SERVER_OWNER, "address-key-next", other?.key ?? "");
    secrets.set(SERVER_OWNER, "address-token", "old");
    expect(await ada.confirmed("address.use", { trustProxy: false })).toMatchObject({ current: { url: proposed.url, until: expect.stringMatching(/^\d{4}-/) as string }, proposed: null });
    expect(["address-key", "address-key-next", "address-token"].map((name) => secrets.get(SERVER_OWNER, name))).toEqual([other?.key, undefined, undefined]);
  });
  it("when several changes are made at once and one of them is refused", async () => {
    refuseOnce("No.");
    const urls = ["https://one.example", "https://two.example"];
    const outcomes = await Promise.allSettled(urls.map((url) => propose(url)));
    // The password of each is looked at first, so either may come first and be refused. The other one counts.
    expect(outcomes.map(({ status }) => status).toSorted()).toEqual(["fulfilled", "rejected"]);
    expect(saved().proposed?.url).toBe(urls[outcomes.findIndex(({ status }) => status === "fulfilled")]);
  });
  it("by switching off the plain address, which only a page at the safe one can do", async () => {
    await expect(ada.confirmed("address.setPlain", { allowed: false })).rejects.toThrow(/no address with encryption/i);
    writeAddress(db(), { current: { url: front, way: "front" } });
    await expect(ada.confirmed("address.setPlain", { allowed: false })).rejects.toThrow("The proxy needs this. Close the port at the machine instead.");
    const { url } = await inUse();
    await expect(ada.confirmed("address.setPlain", { allowed: false })).rejects.toThrow(`Open ${url} first`);

    // As the network helper passes on what came over https.
    const { services, close } = await atSafe(url);
    await services("address.propose", { way: "front", url: front });
    await expect(services("address.setPlain", { allowed: false })).rejects.toThrow(/being tried needs this/);
    await services("address.remove", {});
    expect(await services("address.setPlain", { allowed: false })).toMatchObject({ plain: false });
    expect((await ada.http("GET", "/")).body).toContain(`Open ${url} instead.`);
    await expect(services("address.propose", { way: "front", url: front })).rejects.toThrow(/without encryption/);
    expect(await services("address.setPlain", { allowed: true })).toMatchObject({ plain: true });
    expect((await ada.http("GET", "/api/session")).status).toBe(200);
    close();
  });
  it("by a removal: it is answered first, and then the plain address answers again", async () => {
    const { url } = await inUse();
    writeAddress(db(), { plain: false });
    await addressOf(server.core.services).apply();
    expect((await ada.http("GET", "/api/session")).status).toBe(421);
    expect(await ada.confirmed("address.remove", {})).toMatchObject({ current: null, plain: true });
    // The page that asked may stand at that very address.
    expect(saved().current?.url).toBe(url);
    await expect.poll(() => saved(), { timeout: 10_000 }).toEqual({ current: null, proposed: null, plain: true });
    await expect.poll(async () => (await ada.http("GET", "/api/session")).status).toBe(200);
    expect(server.core.services.secrets.get(SERVER_OWNER, "address-key")).toBeUndefined();
  });
});

/** Signs in at a safe address and asks from there. */
async function atSafe(url: string) {
  const { host } = new URL(url);
  const headers = { host, origin: url, "x-nh-request": "1", "x-nh-scheme": "https" };
  const socketPath = join(server.core.services.config.runDir, "core.sock");
  const cookie = await new Promise<string>((resolve, reject) => {
    const sent = request({ socketPath, method: "POST", path: "/api/signin", headers }, (answer) => { answer.resume(); resolve(String(answer.headers["set-cookie"]?.[0]).split(";")[0] ?? ""); });
    sent.on("error", reject);
    sent.end(JSON.stringify({ username: "ada", password: ada.password }));
  });
  const socket = new WebSocket(`ws+unix://${socketPath}:/api/protocol`, { headers: { ...headers, cookie } });
  await new Promise((resolve, reject) => { socket.once("message", resolve); socket.once("error", reject); });
  let next = 1;
  const services = (method: MethodName, params: object) => new Promise<unknown>((resolve, reject) => {
    const id = next++;
    const hear = (data: unknown) => {
      const answer = JSON.parse(String(data)) as { id?: number; result?: unknown; error?: { message: string } };
      if (answer.id !== id) return;
      socket.off("message", hear);
      if (answer.error) reject(new Error(answer.error.message)); else resolve(answer.result);
    };
    socket.on("message", hear);
    socket.send(JSON.stringify({ id, method, params, confirm: { password: ada.password } }));
  });
  return { services, close: () => socket.close() };
}

it("writes each change to the audit log, and the token of the link nowhere", async () => {
  await propose();
  const token = tokenOf(await link());
  await check(token);
  await ada.confirmed("address.use", { trustProxy: false });
  await ada.confirmed("address.setPlain", { allowed: true });
  await ada.confirmed("address.remove", {});
  const log = (await ada.call("server.audit", {})).filter(({ action }) => /address|encryption/.test(action));
  expect(log.map(({ user }) => user)).toEqual(Array(5).fill("ada"));
  expect(log.map(({ detail }) => detail).filter((detail) => detail.split(/[ ,]+/).some((word) => word === front))).toHaveLength(5);
  expect(JSON.stringify([await ada.call("server.audit", {}), server.log, saved()])).not.toContain(token);
});

describe("an authority of one's own", () => {
  it("lets a device that trusts its file reach the server with encryption at each of its names", async () => {
    await ada.confirmed("address.propose", { way: "own", names: ["nas.lan", "192.168.1.20"] });
    const file = await new Promise<Buffer>((resolve, reject) => {
      request({ port: server.port, path: "/certificate.crt" }, async (answer) => { const parts: Buffer[] = []; for await (const part of answer) parts.push(part as Buffer); resolve(Buffer.concat(parts)); }).on("error", reject).end();
    });
    const { fingerprint, proposed } = await status();
    expect(new X509Certificate(file).fingerprint256).toBe(fingerprint);
    expect(proposed).toMatchObject({ url: `https://nas.lan:${server.port}`, way: "own", step: "check" });
    const checks = (["secure", "socket", "cookie", "worker"] as const).map((id) => ({ id, ok: true, problem: "" }));
    writeAddress(db(), { proposed: { ...saved().proposed!, checks } });
    await ada.confirmed("address.use", { trustProxy: false });

    const ca = new X509Certificate(file).toString();
    const reach = (name: string, trusted?: string) => new Promise<number | string>((resolve) => {
      const asked = requestSafely({ host: "127.0.0.1", port: server.port, path: "/health", ...(trusted && { ca: trusted }), headers: { host: `${name}:${server.port}` }, ...(/^[\d.]+$/.test(name) ? {} : { servername: name }), checkServerIdentity: (_host, { raw }) => {
        const certificate = new X509Certificate(raw);
        return (/^[\d.]+$/.test(name) ? certificate.checkIP(name) : certificate.checkHost(name)) ? undefined : new Error("another name");
      }, agent: false }, (answer) => { answer.resume(); resolve(answer.statusCode ?? 0); });
      asked.on("error", (error: NodeJS.ErrnoException) => resolve(error.code ?? error.message));
      asked.end();
    });
    expect([await reach("nas.lan", ca), await reach("192.168.1.20", ca), await reach("other.lan", ca)]).toEqual([200, 200, "another name"]);
    expect(await reach("nas.lan")).toMatch(/UNABLE_TO|SELF_SIGNED/);
  });
});

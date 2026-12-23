import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { request as httpRequest } from "node:http";
import { request as httpsRequest } from "node:https";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Client } from "@modelcontextprotocol/client";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { addressOf } from "../../../packages/core/src/address/address.ts";
import { type AddressState, writeAddress } from "../../../packages/core/src/address/store.ts";
import { BuiltInServer } from "../../../packages/core/src/built-in/server.ts";
import type { Route } from "../../../packages/core/src/server/http.ts";
import { SERVER_OWNER } from "../../../packages/core/src/storage/secrets.ts";
import { onlyCookie, originsOf, sessionCookieName } from "../../../packages/core/src/web/origin.ts";
import { interfaceHeaders } from "../../../packages/core/src/web/policies.ts";
import { TestClient } from "../../fixtures/client.ts";
import { startTestServer, type TestServer } from "../../fixtures/server.ts";

const home = { origin: "http://localhost:8080", panelOrigin: "http://localhost:8080", homeNetwork: true };
const front = "https://nas.example.ts.net";

describe("the origin of a request", () => {
  const at = (headers: Record<string, string>, config: Parameters<typeof originsOf>[0] = home) => originsOf(config, { headers }).origin;
  it("follows the connection on a home network, and the page may connect to it", () => {
    const origins = originsOf(home, { headers: { host: "192.168.1.5:9000", "x-nh-scheme": "https" } });
    expect(origins).toEqual({ origin: "https://192.168.1.5:9000", panelOrigin: "https://192.168.1.5:9000" });
    expect(interfaceHeaders(origins)["content-security-policy"]).toContain("connect-src 'self' wss://192.168.1.5:9000; frame-src https://192.168.1.5:9000/panel/");
    expect(at({ host: "192.168.1.5:9000", "x-nh-scheme": "http" })).toBe("http://192.168.1.5:9000");
    expect(at({ host: "192.168.1.5:9000" })).toBe("http://192.168.1.5:9000");
  });
  it("is that of the proxy in front for its very name and port, and nothing a client says changes another", () => {
    const config = { ...home, fronts: () => [front] };
    for (const host of ["nas.example.ts.net", "nas.example.ts.net:443"]) expect(at({ host, "x-nh-scheme": "http" }, config), host).toBe(front);
    expect(at({ host: "nas.example.ts.net:8080", "x-nh-scheme": "http" }, config)).toBe("http://nas.example.ts.net:8080");
    expect(at({ host: "192.168.1.5:9000", "x-nh-scheme": "http", "x-forwarded-proto": "https", "x-forwarded-host": "nas.example.ts.net" }, config)).toBe("http://192.168.1.5:9000");
  });
  it("stays what was set where the server is started", () => {
    const config = { origin: "https://a.example", panelOrigin: "https://b.example", homeNetwork: false, fronts: () => [front] };
    for (const headers of [{ host: "nas.example.ts.net" }, { host: "a.example", "x-nh-scheme": "http" }]) expect(originsOf(config, { headers })).toEqual({ origin: "https://a.example", panelOrigin: "https://b.example" });
  });
});

describe("the session's cookie", () => {
  it("has a name of its own over https at home, and the old one everywhere else", () => {
    expect([sessionCookieName(home, "https://nas:8080"), sessionCookieName(home, "http://nas:8080"), sessionCookieName({ homeNetwork: false }, "https://a.example")]).toEqual(["__Host-nh_session", "nh_session", "nh_session"]);
  });
  it("counts only when it comes once", () => {
    const read = (cookie: string | undefined, name = "nh_session") => onlyCookie({ headers: cookie === undefined ? {} : { cookie } }, name);
    expect([read("nh_session=a"), read("x=1; nh_session=a;y=2"), read("nh_session=a; __Host-nh_session=b")]).toEqual(["a", "a", "a"]);
    expect(read("nh_session=a; __Host-nh_session=b", "__Host-nh_session")).toBe("b");
    for (const cookie of [undefined, "", "xnh_session=a", "__Host-nh_session=a", "nh_session=a; nh_session=b", "nh_session=a;nh_session=a", "nh_session=a; nh_session="]) expect(read(cookie), cookie).toBeUndefined();
  });
});

type Reply = { status: number; headers: Record<string, string | string[] | undefined>; body: string };
const folder = mkdtempSync(join(tmpdir(), "nh-address-"));
let certificate = "", key = "";
beforeAll(() => {
  const [keyFile, file] = [join(folder, "key"), join(folder, "pem")];
  execFileSync("openssl", ["req", "-x509", "-newkey", "rsa:2048", "-nodes", "-days", "2", "-subj", "/CN=ada", "-addext", "subjectAltName=DNS:ada.duckdns.org,DNS:*.ada.duckdns.org", "-keyout", keyFile, "-out", file], { stdio: "ignore" });
  [certificate, key] = [readFileSync(file, "utf8"), readFileSync(keyFile, "utf8")];
});
afterAll(() => rmSync(folder, { recursive: true, force: true }));

const running: TestServer[] = [];
const start = async (options?: Parameters<typeof startTestServer>[0]) => { const server = await startTestServer(options); running.push(server); return server; };
afterEach(async () => { await Promise.all(running.splice(0).map((server) => server.stop())); });

const body = (client: TestClient) => JSON.stringify({ username: "ada", password: client.password });
/** Asks over http or https at any host, as a browser on a page of that very address does. */
function ask(port: number, address: string, path: string, { method = "GET", cookie = "", sent = "", upgrade = false, headers = {} }: { method?: string; cookie?: string; sent?: string; upgrade?: boolean; headers?: Record<string, string> } = {}): Promise<Reply> {
  const { protocol, host, origin } = new URL(address);
  return new Promise((resolve, reject) => {
    const asked = (protocol === "https:" ? httpsRequest : httpRequest)({
      host: "127.0.0.1", port, path, method, agent: false, ...(protocol === "https:" ? { ca: certificate, servername: new URL(address).hostname } : {}),
      headers: { host, origin, "x-nh-request": "1", ...(cookie ? { cookie } : {}), ...(upgrade ? { connection: "Upgrade", upgrade: "websocket", "sec-websocket-version": "13", "sec-websocket-key": "dGhlIHNhbXBsZSBub25jZQ==" } : {}), ...headers },
    }, async (answer) => {
      let text = "";
      for await (const part of answer) text += String(part);
      resolve({ status: answer.statusCode ?? 0, headers: answer.headers, body: text });
    });
    asked.on("upgrade", (answer, socket) => { socket.destroy(); resolve({ status: answer.statusCode ?? 0, headers: answer.headers, body: "" }); });
    asked.on("error", reject);
    asked.end(sent);
  });
}
const setCookie = (reply: Reply) => String(reply.headers["set-cookie"]?.[0]);
const pair = (reply: Reply) => setCookie(reply).split(";")[0] ?? "";
const state = async (port: number, address: string, cookie: string) => (JSON.parse((await ask(port, address, "/api/session", { cookie })).body) as { state: string }).state;

/** A server with this address in use. */
async function withAddress(change: Partial<AddressState>, server?: TestServer) {
  const at = server ?? await start();
  const { services } = at.core;
  services.secrets.set(SERVER_OWNER, "address-key", key);
  writeAddress(services.db, change);
  await addressOf(services).apply();
  return at;
}

describe("signing in at a safe address", () => {
  it("over http and over https gives two sessions at one host, and ending one keeps the other", async () => {
    const server = await start();
    const client = await server.administrator();
    const { port } = server;
    // Signed in before the server had an address.
    const before = client.cookie;
    const [plain, safe] = [`http://ada.duckdns.org:${port}`, `https://ada.duckdns.org:${port}`];
    expect((await ask(port, plain, "/api/session")).status).toBe(421);
    await withAddress({ current: { url: safe, way: "name", certificate } }, server);
    expect(await state(port, `http://localhost:${port}`, before)).toBe("signed-in");

    const [one, two] = [await ask(port, plain, "/api/signin", { method: "POST", sent: body(client) }), await ask(port, safe, "/api/signin", { method: "POST", sent: body(client) })];
    expect([one.status, two.status]).toEqual([200, 200]);
    expect(setCookie(one)).toMatch(/^nh_session=[\w-]+; Path=\/api; HttpOnly; SameSite=Strict; Max-Age=\d+$/);
    expect(setCookie(two)).toMatch(/^__Host-nh_session=[\w-]+; Path=\/; HttpOnly; Secure; SameSite=Strict; Max-Age=\d+$/);
    // A browser sends both over https.
    const both = `${pair(one)}; ${pair(two)}`;
    expect([await state(port, plain, pair(one)), await state(port, safe, both)]).toEqual(["signed-in", "signed-in"]);
    // Each scheme reads only its own.
    expect([await state(port, safe, pair(one)), await state(port, plain, pair(two))]).toEqual(["signed-out", "signed-out"]);
    // The connection for live updates follows the same rules, and a page of the other scheme is another site.
    const connect = async (address: string, cookie: string, headers = {}) => (await ask(port, address, "/api/protocol", { cookie, upgrade: true, headers })).status;
    expect([await connect(safe, both), await connect(plain, pair(one)), await connect(safe, pair(one)), await connect(safe, both, { origin: plain })]).toEqual([101, 101, 401, 401]);
    expect((await ask(port, safe, "/api/signin", { method: "POST", sent: body(client), headers: { origin: plain } })).status).toBe(403);
    expect((await ask(port, plain, "/api/signin", { method: "POST", sent: body(client), headers: { origin: safe, "x-nh-scheme": "https", "x-forwarded-proto": "https" } })).status).toBe(403);

    const out = await ask(port, safe, "/api/signout", { method: "POST", cookie: both });
    expect(setCookie(out)).toMatch(/^__Host-nh_session=; Path=\/; HttpOnly; Secure; SameSite=Strict; Max-Age=0$/);
    expect([await state(port, safe, both), await state(port, plain, pair(one)), await state(port, `http://localhost:${port}`, before)]).toEqual(["signed-out", "signed-in", "signed-in"]);
    client.close();
  });
  it("works through a proxy in front, and is there again after a restart", async () => {
    const server = await start();
    const client = await server.administrator();
    client.close();
    // The proxy speaks plain http to the server and passes the browser's own words on.
    const through = (port: number, path: string, options: Parameters<typeof ask>[3] = {}) => ask(port, "http://nas.example.ts.net", path, { ...options, headers: { origin: front, ...options.headers } });
    expect((await through(server.port, "/api/session")).status).toBe(421);
    await withAddress({ current: { url: front, way: "front" } }, server);
    const made = await through(server.port, "/api/signin", { method: "POST", sent: body(client) });
    expect(made.status).toBe(200);
    expect(setCookie(made)).toMatch(/^__Host-nh_session=.*; Path=\/; HttpOnly; Secure;/);
    expect((await through(server.port, "/api/protocol", { cookie: pair(made), upgrade: true })).status).toBe(101);
    expect((await through(server.port, "/api/signin", { method: "POST", sent: body(client), headers: { origin: "https://evil.example" } })).status).toBe(403);

    await server.stop();
    running.length = 0;
    const again = await start({ dir: server.dir, model: server.model, modelPort: server.modelPort });
    await expect.poll(async () => (await through(again.port, "/api/session", { cookie: pair(made) })).body).toContain('"signed-in"');
  });
  it("counts as signed out when the cookie comes twice", async () => {
    const server = await start();
    const client = await server.administrator();
    const address = `http://localhost:${server.port}`;
    expect(await state(server.port, address, `other=1; ${client.cookie}`)).toBe("signed-in");
    for (const cookie of [`${client.cookie}; nh_session=planted`, `nh_session=planted; ${client.cookie}`]) {
      expect(await state(server.port, address, cookie)).toBe("signed-out");
      expect((await ask(server.port, address, "/api/protocol", { cookie, upgrade: true })).status).toBe(401);
    }
    client.close();
  });
  it("keeps the cookie and its name on a server whose address is set where it is started", async () => {
    const server = await start({ env: { NH_PUBLIC_URL: "https://chat.example", NH_TRUSTED_PROXY: "127.0.0.1/32" } });
    const { port } = server;
    const through = (path: string, options: Parameters<typeof ask>[3] = {}) => ask(port, "http://chat.example", path, { ...options, headers: { origin: "https://chat.example" } });
    const made = await through("/api/setup", { method: "POST", sent: JSON.stringify({ code: server.setupCode(), username: "ada", password: "correct horse battery" }) });
    expect(setCookie(made)).toMatch(/^nh_session=[\w-]+; Path=\/api; HttpOnly; Secure; SameSite=Strict; Max-Age=\d+$/);
    expect((await through("/api/session", { cookie: pair(made) })).body).toContain('"signed-in"');
    expect((await through("/api/protocol", { cookie: pair(made), upgrade: true })).status).toBe(101);
    expect((await through("/api/session", { cookie: `${pair(made)}; nh_session=planted` })).body).toContain('"signed-out"');
    expect(addressOf(server.core.services).origin()).toBe("https://chat.example");
  });
});

describe("a host below the server's name", () => {
  it("belongs to one feature alone, whose answers stay without cookies and in a sandbox", async () => {
    const server = await start();
    const client = await server.administrator();
    const { port } = server;
    const safe = `https://ada.duckdns.org:${port}`;
    await withAddress({ current: { url: safe, way: "name", certificate } }, server);
    const signed = pair(await ask(port, safe, "/api/signin", { method: "POST", sent: body(client) }));
    const address = addressOf(server.core.services);
    expect(address.hostFor("app")).toBeNull();
    const seen: unknown[] = [];
    const planted = "nh_session=x; Domain=ada.duckdns.org; Path=/";
    const route: Route = async (_request, response, url, signedIn) => {
      seen.push(signedIn());
      if (url.pathname === "/object") response.appendHeader("Set-Cookie", planted).writeHead(200, "Fine", { "Set-Cookie": [planted, planted], "Content-Security-Policy": "default-src 'self'", "clear-site-data": "\"cookies\"" }).end("object");
      else if (url.pathname === "/list") response.writeHead(201, ["set-cookie", planted, "x-one", "1", "x-one", "2", "content-security-policy", "default-src 'self'"] as never).end("list");
      else if (url.pathname === "/set") { response.setHeader("set-cookie", planted); response.end("set"); }
      else if (url.pathname === "/broken") throw new Error("The route is broken.");
      else return false;
      return true;
    };
    const back = address.serve("app", route);
    const app = address.hostFor("app") ?? "";
    expect(app).toBe(`https://app.ada.duckdns.org:${port}`);
    await expect.poll(async () => (await ask(port, app, "/object")).status).toBe(200);

    const sandbox = "sandbox allow-scripts allow-forms";
    const [object, list, set] = [await ask(port, app, "/object", { cookie: signed }), await ask(port, app, "/list"), await ask(port, app, "/set")];
    expect([object, list, set].map(({ status, body: text }) => [status, text])).toEqual([[200, "object"], [201, "list"], [200, "set"]]);
    for (const { headers } of [object, list, set]) expect([headers["set-cookie"], headers["clear-site-data"]]).toEqual([undefined, undefined]);
    expect([object, list, set].map(({ headers }) => headers["content-security-policy"])).toEqual([`default-src 'self', ${sandbox}`, `default-src 'self', ${sandbox}`, sandbox]);
    expect(list.headers["x-one"]).toBe("1, 2");

    // Neither the interface nor anything of the server's own, with a session or without, encrypted or not.
    for (const at of [app, app.replace("https:", "http:")]) {
      for (const path of ["/", "/index.html", "/api/session", "/api/v1/openapi.json", "/panel/x", "/panel-lib/viewer.js"]) {
        const reply = await ask(port, at, path, { cookie: signed });
        expect([reply.status, reply.headers["content-security-policy"]], `${at}${path}`).toEqual([404, sandbox]);
      }
      const tried = await ask(port, at, "/api/signin", { method: "POST", sent: body(client) });
      expect([tried.status, tried.headers["set-cookie"]]).toEqual([404, undefined]);
      expect((await ask(port, at, "/api/protocol", { cookie: `${signed}; ${client.cookie}`, upgrade: true })).status).toBe(401);
    }
    const broken = await ask(port, app, "/broken");
    expect([broken.status, broken.headers["content-security-policy"]]).toEqual([500, sandbox]);
    expect(seen.every((caller) => caller === undefined)).toBe(true);
    expect(await state(port, safe, signed)).toBe("signed-in");

    back();
    await expect.poll(async () => (await ask(port, app, "/object")).status).toBe(421);
    client.close();
  });
});

it("tells the administrator and the assistant of the safe address once it is in use", async () => {
  const server = await start();
  const client = await server.administrator();
  const step = async () => (await client.call("setup.status", {})).steps.find(({ id }) => id === "address");
  expect(await step()).toMatchObject({ state: "optional", where: "#/settings/address" });
  await withAddress({ proposed: { url: front, way: "front", at: Date.now(), step: "check", checks: [] } }, server);
  expect(await step()).toMatchObject({ state: "optional" });
  await withAddress({ current: { url: front, way: "front" }, proposed: null }, server);
  expect(await step()).toMatchObject({ state: "done", where: "#/settings/address" });

  // The assistant's own calls come from no browser, so they take the address from here.
  const origins: string[] = [];
  const { services } = server.core, { id: userId } = (await client.call("server.info", {})).user;
  const builtIn = new BuiltInServer(() => services, () => ({ "setup.status": { run: (_p, { origin, panelOrigin }) => { origins.push(origin, panelOrigin); return { steps: [], summary: "Nothing." }; } } }));
  const assistant = new Client({ name: "x", version: "1" });
  await assistant.connect(await builtIn.connect(userId));
  const talk = builtIn.open({ userId, conversation: {} as never, ask: async () => ({ kind: "change", allow: true }), signal: new AbortController().signal });
  const look = () => assistant.callTool({ name: "setup_status", arguments: {}, _meta: talk.meta });
  await look();
  await withAddress({ current: null }, server);
  await look();
  expect(origins).toEqual([front, front, `http://localhost:${server.port}`, `http://localhost:${server.port}`]);
  await assistant.close();
  client.close();
});

it("opens the way to the authority and the name service only while a name is tried or used", async () => {
  const server = await startTestServer();
  try {
    const { db, network } = server.core.services;
    const open = () => network.current().hosts.certificate;
    expect(open()).toEqual([]);
    const name = { url: "https://home.example.com:8080", way: "name", service: "cloudflare", home: "192.168.1.20", pointed: "192.168.1.20" } as const;
    writeAddress(db, { proposed: { ...name, at: Date.now(), step: "check", checks: [] } });
    expect(open()).toEqual(["acme-v02.api.letsencrypt.org:443", "api.cloudflare.com:443"]);
    writeAddress(db, { proposed: { ...name, at: Date.now(), step: "failed", checks: [] } });
    expect(open()).toEqual([]);
    writeAddress(db, { proposed: null, current: { ...name, service: "duckdns" } });
    expect(open()).toEqual(["acme-v02.api.letsencrypt.org:443", "www.duckdns.org:443"]);
  } finally { await server.stop(); }
});

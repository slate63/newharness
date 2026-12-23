import { execFileSync } from "node:child_process";
import { X509Certificate } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { createServer, type IncomingHttpHeaders, request as httpRequest } from "node:http";
import { request as httpsRequest } from "node:https";
import { type AddressInfo, connect, type Server, type Socket } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { connect as connectTls, type TLSSocket } from "node:tls";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { type AddressSetting, connectControl, createControlServer } from "./control.ts";
import { createHomeIngress, type HomeIngressOptions, type HomeLimits, usualLimits } from "./home-ingress.ts";
import { createIngressServer } from "./ingress.ts";

const folder = mkdtempSync(join(tmpdir(), "nh-home-"));
type Pair = { cert: string; key: string };
let first: Pair, second: Pair, tried: Pair, number: Pair;
beforeAll(() => {
  const make = (name: string, holdsFor = "DNS:ada.example"): Pair => {
    const [key, cert] = [join(folder, `${name}.key`), join(folder, `${name}.pem`)];
    execFileSync("openssl", ["req", "-x509", "-newkey", "rsa:2048", "-nodes", "-days", "2", "-subj", `/CN=${name}`, "-addext", `subjectAltName=${holdsFor}`, "-keyout", key, "-out", cert], { stdio: "ignore" });
    return { key: readFileSync(key, "utf8"), cert: readFileSync(cert, "utf8") };
  };
  first = make("first");
  second = make("second");
  tried = make("tried", "DNS:new.example,DNS:*.new.example");
  number = make("number", "IP:192.168.1.20");
});
/** Takes the certificates made here and no others. Which name was asked for is what the tests are about, so the name in them does not count. */
const trusting = () => ({ ca: [first, second, tried, number].map(({ cert }) => cert), checkServerIdentity: () => undefined });
const ends: (() => void)[] = [];
afterEach(() => { vi.useRealTimers(); for (const end of ends.splice(0).reverse()) end(); });
afterAll(() => rmSync(folder, { recursive: true, force: true }));

let places = 0;
const listen = async (server: Server, at: string | 0): Promise<void> => {
  const open = new Set<Socket>();
  server.on("connection", (socket: Socket) => { open.add(socket); socket.on("close", () => open.delete(socket)); });
  ends.push(() => { server.close(); for (const socket of open) socket.destroy(); });
  await new Promise<void>((done) => { if (at === 0) server.listen(0, "127.0.0.1", done); else server.listen(at, done); });
};
/** A core that tells what reached it: the headers and how long the body was. An upgrade is told its headers, and then hears what it says. */
async function startCore(): Promise<string> {
  const core = createServer(async (asked, answer) => {
    let size = 0;
    try { for await (const part of asked) size += (part as Buffer).length; } catch { return; }
    answer.end(JSON.stringify({ size, headers: asked.headers }));
  });
  core.on("upgrade", (asked, socket) => {
    socket.on("error", () => socket.destroy());
    socket.write(`HTTP/1.1 101 Switching Protocols\r\nupgrade: x\r\nconnection: Upgrade\r\nsaw: ${String(asked.headers["x-nh-scheme"])} ${String(asked.headers["x-nh-client"])}\r\n\r\n`);
    socket.pipe(socket);
  });
  const place = join(folder, `core-${++places}.sock`);
  await listen(core, place);
  return place;
}
const setting = (change: Partial<AddressSetting> = {}): AddressSetting => ({ hosts: ["ada.example"], proxies: [], tls: first, plain: true, ...change });
async function home(options: Partial<HomeIngressOptions> = {}) {
  const ingress = createHomeIngress({ coreSocket: await startCore(), hosts: ["localhost"], ...options });
  await listen(ingress.server, 0);
  return { use: ingress.use, port: (ingress.server.address() as AddressInfo).port };
}

type Scheme = "http" | "https";
type Answer = { status: number; text: string; certificate: string };
const ask = (port: number, scheme: Scheme, { host = "localhost", path = "/", headers = {}, size = 0 }: { host?: string; path?: string; headers?: Record<string, string>; size?: number } = {}): Promise<Answer> =>
  new Promise((resolve, reject) => {
    const sent = (scheme === "https" ? httpsRequest : httpRequest)({ agent: false, host: "127.0.0.1", port, path, method: "POST", ...(scheme === "https" && trusting()), headers: { host, "content-length": size, ...headers } }, async (answer) => {
      const certificate = scheme === "https" ? String((answer.socket as TLSSocket).getPeerCertificate().subject.CN) : "";
      let text = "";
      try { for await (const part of answer) text += String(part); } catch (error) { return reject(error as Error); }
      resolve({ status: answer.statusCode ?? 0, text, certificate });
    });
    sent.on("error", reject);
    sent.end(Buffer.alloc(size));
  });
const seen = (answer: Answer): IncomingHttpHeaders => (JSON.parse(answer.text) as { headers: IncomingHttpHeaders }).headers;

/** A raw connection, over TLS or not, with all it hears. */
async function open(port: number, scheme: Scheme) {
  const socket: Socket = scheme === "https" ? connectTls({ host: "127.0.0.1", port, ...trusting() }) : connect(port, "127.0.0.1");
  const heard = { text: "", closed: false };
  ends.push(() => socket.destroy());
  socket.on("data", (part) => { heard.text += String(part); });
  socket.on("error", () => {});
  socket.on("close", () => { heard.closed = true; });
  await new Promise<void>((done) => socket.once(scheme === "https" ? "secureConnect" : "connect", () => done()));
  return { socket, heard, closed: () => vi.waitFor(() => expect(heard.closed).toBe(true), { timeout: 10_000 }) };
}
async function upgrade(port: number, scheme: Scheme, headers = "") {
  const line = await open(port, scheme);
  line.socket.write(`GET / HTTP/1.1\r\nhost: localhost\r\nupgrade: x\r\nconnection: Upgrade\r\n${headers}\r\n`);
  await vi.waitFor(() => expect(line.heard.text).toContain("\r\n\r\n"));
  return { ...line, echoes: async (word: string) => { line.socket.write(word); await vi.waitFor(() => expect(line.heard.text.endsWith(word)).toBe(true)); } };
}
const both = ["http", "https"] as const;

describe("one port for http and https", () => {
  it("answers fifty requests of each kind", async () => {
    const { port, use } = await home();
    use(setting());
    const answers = await Promise.all(Array.from({ length: 100 }, (_, index) => ask(port, both[index % 2]!, { size: index * 3000 })));
    expect(answers.map((answer) => [answer.status, (JSON.parse(answer.text) as { size: number }).size])).toEqual(answers.map((_, index) => [200, index * 3000]));
  });

  it("closes an encrypted connection while there is no certificate, and one whose certificate was taken away", async () => {
    const { port, use } = await home();
    await expect(ask(port, "https")).rejects.toThrow();
    expect((await ask(port, "http")).status).toBe(200);
    use(setting());
    expect((await ask(port, "https")).status).toBe(200);
    use(setting({ tls: null }));
    await expect(ask(port, "https")).rejects.toThrow();
    expect((await ask(port, "http")).status).toBe(200);
  });

  it("takes a new certificate while the old connections go on", async () => {
    const { port, use } = await home();
    use(setting());
    const lines = [await upgrade(port, "http"), await upgrade(port, "https")];
    for (const line of lines) await line.echoes("before");
    expect(await ask(port, "https", { host: "ada.example" })).toMatchObject({ status: 200, certificate: "first" });
    for (const scheme of both) expect((await ask(port, scheme, { host: "evil.example" })).status).toBe(421);
    use(setting({ tls: second }));
    expect(await ask(port, "https", { host: "ada.example" })).toMatchObject({ status: 200, certificate: "second" });
    for (const scheme of both) expect((await ask(port, scheme, { host: "evil.example" })).status).toBe(421);
    for (const line of lines) await line.echoes("after");
  });

  it("shows the certificate of an address being tried only to those who ask for that address", async () => {
    const { port, use } = await home();
    const shownFor = async (servername: string) => new Promise<string>((resolve, reject) => {
      const socket = connectTls({ host: "127.0.0.1", port, ...trusting(), ...(servername && { servername }) }, () => { resolve(String(socket.getPeerCertificate().subject.CN)); socket.destroy(); });
      socket.on("error", reject);
    });
    // The first certificate for an address: a phone has to see it before it is used, and nobody is sent there yet.
    use(setting({ tls: null, tried, plain: false }));
    expect(await shownFor("new.example")).toBe("tried");
    expect((await ask(port, "http")).status).toBe(200);
    use(setting({ tried }));
    expect([await shownFor("ada.example"), await shownFor("new.example"), await shownFor("other.example")]).toEqual(["first", "tried", "first"]);
    // Whoever enters a number names nobody.
    expect(await shownFor("")).toBe("first");
    use(setting({ tried: number }));
    expect([await shownFor("ada.example"), await shownFor("")]).toEqual(["first", "number"]);
    expect(() => use(setting({ tried: { cert: tried.cert, key: first.key } }))).toThrow("The key does not belong");
    use(setting());
    expect([await shownFor("new.example"), await shownFor("")]).toEqual(["first", "first"]);
  });

  it("answers to exactly the name that was set, besides those of the home network", async () => {
    const { port, use } = await home();
    const status = async (host: string) => (await ask(port, "http", { host })).status;
    expect(await status("ada.example:8080")).toBe(421);
    use(setting({ hosts: ["Ada.example"] }));
    for (const host of ["ada.example", "ada.example:8080", "ADA.example", "192.168.1.20:8080", "nas", "localhost"]) expect(await status(host), host).toBe(200);
    for (const host of ["x.ada.example", "ada.example.evil.example", "evil.example", "8.8.8.8"]) expect(await status(host), host).toBe(421);
    use(setting({ hosts: [] }));
    expect(await status("ada.example")).toBe(421);
    const line = await open(port, "http");
    line.socket.write("GET / HTTP/1.1\r\nhost: evil.example\r\nupgrade: x\r\nconnection: Upgrade\r\n\r\n");
    await line.closed();
    expect(line.heard.text).toBe("");
  });

  it("refuses a setting it cannot use as a whole, and keeps the one before", async () => {
    const { port, use } = await home();
    use(setting());
    for (const broken of [{ tls: { cert: first.cert, key: second.key } }, { tls: { cert: first.cert, key: "" } }, { tls: { cert: "no certificate", key: "no key" } }, { proxies: ["nonsense"] }, { proxies: ["10.0.0.0/99"] }]) {
      expect(() => use(setting({ hosts: ["other.example"], plain: false, ...broken })), JSON.stringify(broken).slice(0, 40)).toThrow();
    }
    expect(await ask(port, "https", { host: "ada.example" })).toMatchObject({ status: 200, certificate: "first" });
    expect((await ask(port, "http", { host: "other.example" })).status).toBe(421);
    expect((await ask(port, "http")).status).toBe(200);
  });
});

describe("what a client says of itself", () => {
  const claims = { "x-nh-scheme": "https", "x-nh-client": "6.6.6.6", "x-forwarded-for": "7.7.7.7", "x-forwarded-proto": "https", forwarded: "for=7.7.7.7;proto=https" };

  it("changes neither the scheme nor the address that the core is told", async () => {
    const { port, use } = await home();
    use(setting());
    for (const scheme of both) {
      const other = scheme === "http" ? "https" : "http";
      expect(seen(await ask(port, scheme, { headers: { ...claims, "x-nh-scheme": other } }))).toMatchObject({ "x-nh-scheme": scheme, "x-nh-client": "127.0.0.1" });
      const line = await upgrade(port, scheme, `x-nh-scheme: ${other}\r\nX-NH-Scheme: ${other}\r\nx-nh-client: 6.6.6.6\r\nx-forwarded-for: 7.7.7.7\r\n`);
      expect(line.heard.text).toContain(`saw: ${scheme} 127.0.0.1\r\n`);
    }
  });
  it("is replaced on a server set up by the environment too", async () => {
    const coreSocket = await startCore();
    for (const [scheme, tls] of [["http", undefined], ["https", first]] as const) {
      const server = createIngressServer({ coreSocket, hosts: ["localhost"], trustedProxies: [], ...(tls ? { tls } : {}) });
      await listen(server, 0);
      expect(seen(await ask((server.address() as AddressInfo).port, scheme, { headers: { ...claims, "x-nh-scheme": "forged" } }))["x-nh-scheme"]).toBe(scheme);
    }
  });
  it("counts for the address only from a proxy that is trusted at that moment", async () => {
    const { port, use } = await home();
    const client = async () => seen(await ask(port, "http", { headers: claims }))["x-nh-client"];
    expect(await client()).toBe("127.0.0.1");
    use(setting({ proxies: ["127.0.0.1"] }));
    expect(await client()).toBe("7.7.7.7");
    use(setting());
    expect(await client()).toBe("127.0.0.1");
  });

  it("cannot change the kind of a connection once it has begun", async () => {
    const { port, use } = await home();
    use(setting());
    // A TLS greeting after a request, on the same connection.
    const plain = await open(port, "http");
    plain.socket.write("GET / HTTP/1.1\r\nhost: localhost\r\n\r\n");
    await vi.waitFor(() => expect(plain.heard.text).toContain('"size":0'));
    plain.socket.write("\x16\x03\x01\x02\x00\x01\x00\x01\xfc\x03\x03");
    await plain.closed();
    expect(plain.heard.text.match(/HTTP\/1\.1 \d+/g)).toEqual(["HTTP/1.1 200", "HTTP/1.1 400"]);
    // A request behind a broken TLS greeting.
    const broken = await open(port, "http");
    broken.socket.write("\x16GET / HTTP/1.1\r\nhost: localhost\r\n\r\n");
    await broken.closed();
    expect(broken.heard.text).not.toContain("HTTP/");
    expect((await ask(port, "http")).status).toBe(200);
  });
  it("arrives whole when it comes byte by byte", async () => {
    const { port } = await home();
    const line = await open(port, "http");
    line.socket.setNoDelay(true);
    for (const letter of "POST / HTTP/1.1\r\nhost: localhost\r\ncontent-length: 5\r\nconnection: close\r\n\r\nhello") { line.socket.write(letter); await new Promise((next) => setImmediate(next)); }
    await line.closed();
    expect(line.heard.text).toContain('"size":5');
  });
});

describe("clients that waste the server's time", () => {
  const half = "GET / HTTP/1.1\r\nhost: localhost\r\nx: ";
  const limits: HomeLimits = { greeting: 3000, headers: 700, request: 1500, look: 50 };

  it("cuts one that says nothing after ten seconds", async () => {
    const { port } = await home();
    const began = performance.now();
    const line = await open(port, "http");
    await vi.waitFor(() => expect(line.heard.closed).toBe(true), { timeout: 15_000 });
    expect(performance.now() - began).toBeGreaterThan(9000);
    expect(line.heard.text).toBe("");
  });
  it("closes one that hangs up without a word at once", async () => {
    const { port } = await home();
    const line = await open(port, "http");
    line.socket.end();
    await line.closed();
  });
  it.each(both)("cuts one that sends half a header, or a header drop by drop, over %s", async (scheme) => {
    const { port, use } = await home({ limits });
    use(setting());
    const [stopped, dribbling] = [await open(port, scheme), await open(port, scheme)];
    stopped.socket.write(half);
    dribbling.socket.write(half);
    const drip = setInterval(() => dribbling.socket.write("x"), 50);
    ends.push(() => clearInterval(drip));
    await Promise.all([stopped.closed(), dribbling.closed()]);
    for (const { heard } of [stopped, dribbling]) expect(heard.text).toContain("408 Request Timeout");
  });
  it.each(both)("cuts one that sends its body drop by drop over %s", async (scheme) => {
    const { port, use } = await home({ limits });
    use(setting());
    const line = await open(port, scheme);
    line.socket.write("POST / HTTP/1.1\r\nhost: localhost\r\ncontent-length: 1000000\r\n\r\n");
    const drip = setInterval(() => line.socket.write("x"), 50);
    ends.push(() => clearInterval(drip));
    await line.closed();
  });
  it("cuts one that greets for TLS and then stops, drips, talks nonsense or falls silent", async () => {
    const { port, use } = await home({ limits });
    use(setting());
    const greeting = Buffer.from([0x16, 3, 1, 2, 0, 1, 0, 1, 0xfc, 3, 3]);
    const [stopped, dribbling, nonsense, silent] = [await open(port, "http"), await open(port, "http"), await open(port, "http"), await open(port, "https")];
    stopped.socket.write(greeting);
    dribbling.socket.write(greeting);
    nonsense.socket.write(Buffer.alloc(3000, 0x16));
    const drip = setInterval(() => dribbling.socket.write("\0"), 50);
    ends.push(() => clearInterval(drip));
    await Promise.all([stopped.closed(), dribbling.closed(), nonsense.closed(), silent.closed()]);
    expect((await ask(port, "https")).status).toBe(200);
  });
  it("has the limits of an ordinary server when nothing else is said", () => {
    const { headersTimeout, requestTimeout } = createServer();
    expect(usualLimits).toEqual({ greeting: 10_000, headers: headersTimeout, request: requestTimeout, look: 30_000 });
  });
});

describe("without plain requests", () => {
  it("answers them with the address to open instead, apart from the health check", async () => {
    const { port, use } = await home();
    use(setting({ plain: false }));
    expect((await ask(port, "http", { path: "/health" })).status).toBe(200);
    expect(await ask(port, "http", { host: "192.168.1.20:8080" })).toMatchObject({ status: 421, text: "Open https://ada.example:8080 instead.\n" });
    expect((await ask(port, "http", { host: "ada.example" })).text).toBe("Open https://ada.example instead.\n");
    expect((await ask(port, "http", { host: "evil.example" })).text).not.toContain("ada.example");
    for (const host of ["ada.example", "192.168.1.20:8080"]) expect((await ask(port, "https", { host })).status).toBe(200);
    const line = await open(port, "http");
    line.socket.write("GET / HTTP/1.1\r\nhost: localhost\r\nupgrade: x\r\nconnection: Upgrade\r\n\r\n");
    await line.closed();
    expect(line.heard.text).not.toContain("101");
    await (await upgrade(port, "https")).echoes("safe");
  });
  it("answers them again once the certificate has ended, and before it begins", async () => {
    const { port, use } = await home();
    use(setting({ plain: false }));
    const status = async () => (await ask(port, "http")).status;
    const { validFromDate, validToDate } = new X509Certificate(first.cert);
    vi.useFakeTimers({ toFake: ["Date"] });
    for (const [at, expected] of [[+validToDate - 1000, 421], [+validToDate + 1000, 200], [+validFromDate - 1000, 200], [+validFromDate + 1000, 421]] as const) {
      vi.setSystemTime(at);
      expect(await status()).toBe(expected);
    }
    use(setting({ plain: false, tls: null }));
    expect(await status()).toBe(200);
  });
});

describe("the setting on its way from the core", () => {
  async function helper(place: string, useAddress?: (setting: AddressSetting) => void, resolve?: (name: string) => Promise<string[]>) {
    const { server } = createControlServer({ ...(useAddress ? { useAddress } : {}), ...(resolve ? { resolve } : {}) });
    const open = new Set<Socket>();
    server.on("connection", (socket) => open.add(socket));
    await new Promise<void>((done) => { rmSync(place, { force: true }); server.listen(place, done); });
    const stop = () => new Promise<void>((done) => { server.close(() => done()); for (const socket of open) socket.destroy(); });
    ends.push(() => void stop());
    return stop;
  }
  async function core(place: string) {
    const control = await connectControl(place, () => {});
    ends.push(control.close);
    return control;
  }

  it("is in use once the promise resolves, and is there again after the helper came back", async () => {
    const place = join(folder, `control-${++places}.sock`);
    const { port, use } = await home();
    const stop = await helper(place, use);
    const control = await core(place);
    await control.useAddress(setting());
    expect((await ask(port, "https", { host: "ada.example" })).certificate).toBe("first");
    // While the line is broken the helper keeps what it has.
    await stop();
    expect((await ask(port, "https", { host: "ada.example" })).status).toBe(200);
    const again = await home();
    await helper(place, again.use);
    await vi.waitFor(async () => expect((await ask(again.port, "https", { host: "ada.example" })).certificate).toBe("first"), { timeout: 5000 });
  });
  it("says why one was refused, and sends the last good one to a helper that came back", async () => {
    const place = join(folder, `control-${++places}.sock`);
    const { use } = await home();
    const stop = await helper(place, use);
    const control = await core(place);
    await control.useAddress(setting());
    const [bad, good] = await Promise.allSettled([control.useAddress(setting({ proxies: ["nonsense"] })), control.useAddress(setting({ tls: second }))]);
    expect(bad).toMatchObject({ status: "rejected", reason: { message: 'The proxy "nonsense" is not an address or range.' } });
    expect(good.status).toBe("fulfilled");
    await expect(control.useAddress(setting({ proxies: ["worse"] }))).rejects.toThrow("worse");
    await stop();
    const got: AddressSetting[] = [];
    await helper(place, (next) => { got.push(next); });
    await vi.waitFor(() => expect(got).toEqual([setting({ tls: second })]), { timeout: 5000 });
  });
  it("is refused by a server whose address is set where it is started", async () => {
    const place = join(folder, `control-${++places}.sock`);
    await helper(place);
    await expect((await core(place)).useAddress(setting())).rejects.toThrow("set where the server is started");
  });
  it("looks a name up in the helper, and never while the server is offline", async () => {
    const place = join(folder, `control-${++places}.sock`);
    const asked: string[] = [];
    await helper(place, undefined, async (name) => { asked.push(name); if (name === "none.example") throw new Error("not found"); return ["192.168.1.20"]; });
    const control = await core(place);
    expect(await control.lookup("ada.example")).toEqual([]);
    expect(asked).toEqual([]);
    await control.apply({ offline: false, allowedPrivate: [], privateFor: {}, hosts: {} });
    expect(await Promise.all([control.lookup("ada.example"), control.lookup("none.example")])).toEqual([["192.168.1.20"], []]);
  });
  it("gives up on a name after ten seconds", async () => {
    const place = join(folder, `control-${++places}.sock`);
    await helper(place, undefined, () => new Promise(() => {}));
    const control = await core(place);
    await control.apply({ offline: false, allowedPrivate: [], privateFor: {}, hosts: {} });
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const found = control.lookup("slow.example");
    vi.advanceTimersByTime(10_000);
    expect(await found).toEqual([]);
  });
});

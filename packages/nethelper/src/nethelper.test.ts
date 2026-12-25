/**
 * Opens real connections on this computer.
 * @module-tag slow
 */
import { mkdtempSync } from "node:fs";
import { createServer, request } from "node:http";
import { connect } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import {
  checkPublicAddress, isHomeHost, clientAddress, type ConnectionRecord, createDialer, createEgressServer, createHomeIngress, createIngressServer, decide, type EgressPolicy, isPrivateAddress, hostMatches, type Purpose, runnerPolicy,
} from "./index.ts";

const dir = mkdtempSync(join(tmpdir(), "nh-"));
const servers: { close: () => void }[] = [];
afterAll(() => servers.forEach((server) => server.close()));

describe("private addresses", () => {
  it.each(["127.0.0.1", "10.1.2.3", "192.168.1.1", "172.31.0.1", "169.254.169.254", "100.100.0.1", "0.0.0.0", "::1", "fe80::1",
    "fd00::1", "::ffff:127.0.0.1", "::ffff:7f00:1", "0:0:0:0:0:ffff:a00:1", "64:ff9b::7f00:1", "2002:7f00:1::", "not-an-ip",
    // Written so that a public address stands at the end, and the home network's where a translator of this range looks for it.
    "64:ff9b:1:c0a8:1:100:808:808", "::ffff:0:10.0.0.1", "::ffff:0:808:808"])("%s is private", (a) => {
    expect(isPrivateAddress(a)).toBe(true);
  });
  it.each(["1.1.1.1", "8.8.8.8", "2606:4700:4700::1111", "::ffff:1.1.1.1", "64:ff9b::101:101"])("%s is public", (a) => {
    expect(isPrivateAddress(a)).toBe(false);
  });
  it("reads every digit of an embedded IPv4 address", () => {
    expect(isPrivateAddress("::ffff:192.168.100.200")).toBe(true);
    expect(isPrivateAddress("64:ff9b::172.16.255.255%eth0")).toBe(true);
    expect(isPrivateAddress("::ffff:192.169.100.200")).toBe(false);
  });
  it("treats an overlong run of digits as private", () => {
    expect(isPrivateAddress("9".repeat(100_000))).toBe(true);
    expect(isPrivateAddress(`::ffff:${"9".repeat(100_000)}.1.1.1`)).toBe(true);
  });
});

describe("entries of a list of hosts", () => {
  it.each([
    ["*.icloud.com:443", "p42-caldav.icloud.com", 443, true], ["*.icloud.com:443", "P42-Caldav.iCloud.com.", 443, true], ["*.icloud.com:443", "p42-caldav.icloud.com", 80, false],
    ["*.icloud.com:443", "icloud.com.example", 443, false], ["*.icloud.com:443", "p42.icloud.com.example", 443, false], ["*.icloud.com:443", "icloud.com", 443, false], ["*.icloud.com:443", "evilicloud.com", 443, false],
    ["*.icloud.com:44", "p42-caldav.icloud.com", 443, false], ["*.icloud.com", "p42-caldav.icloud.com", 443, true], ["*.icloud.com", "p42-caldav.icloud.com", 80, true],
    ["mail.example:993", "mail.example", 993, true], ["mail.example:993", "mail.example", 143, false], ["[fd00::1]:993", "fd00::1", 993, true],
  ])("%s and %s at port %i: %s", (entry, host, port, matches) => { expect(hostMatches(entry, host, port)).toBe(matches); });
});

describe("decide", () => {
  const policy: EgressPolicy = { offline: false, allowedPrivate: ["mac:8080"], privateFor: {}, hosts: { model: ["mac:8080", "api.example"], sandbox: ["*.example"] } };
  const ask = (purpose: "model" | "sandbox" | "git", host: string, port: number, addresses: string[], p = policy) =>
    decide(p, { purpose, host, port, user: "u" }, addresses).allowed;
  it("allows only listed hosts for the purpose", () => {
    expect(ask("model", "api.example", 443, ["1.1.1.1"])).toBe(true);
    expect(ask("git", "api.example", 443, ["1.1.1.1"])).toBe(false);
    expect(ask("sandbox", "a.example", 443, ["1.1.1.1"])).toBe(true);
    expect(ask("sandbox", "badexample", 443, ["1.1.1.1"])).toBe(false);
  });
  it("says in the log's words what an address was wanted for", () => {
    expect(decide(policy, { purpose: "connector", user: "u", host: "a.example", port: 443 }, ["1.1.1.1"])).toEqual({ allowed: false, reason: "a.example:443 is not an enabled route for an MCP server" });
  });
  it("refuses unlisted private addresses, including a public name that resolves to one", () => {
    expect(ask("model", "api.example", 443, ["1.1.1.1", "10.0.0.1"])).toBe(false);
    expect(ask("model", "mac", 8080, ["192.168.5.2"])).toBe(true);
    expect(ask("model", "mac", 9090, ["192.168.5.2"])).toBe(false);
  });
  it("keeps only listed private model connections when offline", () => {
    const offline = { ...policy, offline: true };
    expect(ask("model", "mac", 8080, ["192.168.5.2"], offline)).toBe(true);
    expect(ask("model", "api.example", 443, ["1.1.1.1"], offline)).toBe(false);
  });
});

describe("a runner", () => {
  it("reaches its server for that purpose alone, and no private address that is not listed there", () => {
    const asked = { offline: false, allowedPrivate: ["10.0.0.9", "nas.lan"], privateFor: { sandbox: ["nas.lan"] }, hosts: { server: ["evil.example"], model: ["api.example"], sandbox: ["nas.lan", "db.lan", "a.example"] } } satisfies EgressPolicy;
    const policy = runnerPolicy({ address: "http://nas.lan:8080", allowedPrivate: ["db.lan:5432"] }, asked);
    const ask = (purpose: Purpose, host: string, port: number, address: string) => decide(policy, { purpose, host, port, user: "" }, [address]).allowed;
    expect(ask("server", "nas.lan", 8080, "192.168.1.5")).toBe(true);
    expect(ask("server", "nas.lan", 22, "192.168.1.5")).toBe(false);
    expect(ask("server", "evil.example", 443, "1.1.1.1")).toBe(false);
    expect(ask("sandbox", "nas.lan", 8080, "192.168.1.5")).toBe(false);
    expect(ask("sandbox", "db.lan", 5432, "192.168.1.6")).toBe(true);
    expect(ask("sandbox", "db.lan", 22, "192.168.1.6")).toBe(false);
    expect(ask("sandbox", "a.example", 443, "1.1.1.1")).toBe(true);
    expect(ask("sandbox", "a.example", 443, "10.0.0.9")).toBe(false);
    expect(ask("model", "api.example", 443, "1.1.1.1")).toBe(false);
  });
  it("reaches its server and nothing else while that is offline", () => {
    const asked: EgressPolicy = { offline: true, allowedPrivate: [], privateFor: {}, hosts: { sandbox: ["db.lan", "a.example"], package: ["b.example"] } };
    for (const [address, host, port, at] of [["http://nas.lan:8080", "nas.lan", 8080, "192.168.1.5"], ["https://chat.example", "chat.example", 443, "1.1.1.1"]] as const) {
      const ask = (purpose: Purpose, name: string, to: number, found: string) => decide(runnerPolicy({ address, allowedPrivate: ["db.lan"] }, asked), { purpose, host: name, port: to, user: "" }, [found]).allowed;
      expect(ask("server", host, port, at)).toBe(true);
      expect(ask("sandbox", "a.example", 443, "1.1.1.1")).toBe(false);
      expect(ask("sandbox", "db.lan", 5432, "192.168.1.6")).toBe(false);
      expect(ask("package", "b.example", 443, "1.1.1.1")).toBe(false);
    }
  });
});

describe("egress proxy", () => {
  it("connects allowed targets, refuses others, and records both", async () => {
    const target = createServer((_q, r) => r.end("hello")).listen(0, "127.0.0.1");
    servers.push(target);
    await new Promise((r) => target.once("listening", r));
    const port = (target.address() as { port: number }).port;
    const log: ConnectionRecord[] = [];
    const policy: EgressPolicy = { offline: false, allowedPrivate: [`box:${port}`], privateFor: {}, hosts: { model: [`box:${port}`], connector: [`other:${port}`], web: ["*"] } };
    const proxy = createEgressServer({ policy: () => policy, record: (e) => log.push(e), resolve: async () => ["::1", "127.0.0.1"] });
    servers.push(proxy);
    const path = join(dir, "e.sock");
    await new Promise<void>((r) => proxy.listen(path, r));
    const dial = createDialer(path);
    const socket = await dial({ host: "box", port, purpose: "model", user: "u1" });
    socket.write("GET / HTTP/1.1\r\nhost: box\r\nconnection: close\r\n\r\n");
    let text = "";
    for await (const chunk of socket) text += chunk;
    expect(text).toContain("hello");
    await expect(dial({ host: "other", port, purpose: "connector", user: "u1" })).rejects.toThrow(/private address/);
    await expect(dial({ host: "box", port, purpose: "web", user: "u1" })).rejects.toThrow(/not one that web pages are opened on/);
    await expect(dial({ host: "box", port: 80, purpose: "web", user: "u1" })).rejects.toThrow(/never opened for a web page/);
    await expect.poll(() => log.length).toBe(4);
    expect(log.find((e) => e.allowed)?.bytesDown).toBeGreaterThan(5);
  });
  it("looks no name up for a connection that is refused whatever the name leads to", async () => {
    const asked: string[] = [];
    const dialled: { addresses: readonly string[]; port: number }[] = [];
    const log: ConnectionRecord[] = [];
    let policy: EgressPolicy = { offline: false, allowedPrivate: ["mac.lan:8080"], privateFor: {}, hosts: { model: ["mac.lan:8080", "api.example"], web: ["*"], search: ["find.example"], git: [] } };
    const proxy = createEgressServer({
      policy: () => policy, record: (entry) => log.push(entry),
      resolve: async (host) => { asked.push(host); return host === "mac.lan" ? ["192.168.5.2"] : ["1.1.1.1", "8.8.8.8"]; },
      dial: async (addresses, port) => { dialled.push({ addresses, port }); throw new Error("nobody is there"); },
    });
    servers.push(proxy);
    const path = join(dir, "names.sock");
    await new Promise<void>((r) => proxy.listen(path, r));
    const dial = createDialer(path);
    const ask = (purpose: "model" | "web" | "search" | "git" | "hook" | "registry", host: string, port: number) => dial({ purpose, host, port, user: "u1" });
    await expect(ask("git", "a.example", 443)).rejects.toThrow(/not an enabled route/);
    await expect(ask("hook", "a.example", 443)).rejects.toThrow(/not an enabled route/);
    await expect(ask("registry", "a.example", 443)).rejects.toThrow(/not an enabled route/);
    await expect(ask("search", "a.example", 443)).rejects.toThrow(/not an enabled route/);
    await expect(ask("web", "a.example", 8080)).rejects.toThrow(/not one that web pages are opened on/);
    policy = { ...policy, offline: true };
    await expect(ask("web", "a.example", 443)).rejects.toThrow(/offline switch/);
    await expect(ask("search", "find.example", 443)).rejects.toThrow(/offline switch/);
    expect(asked).toEqual([]);
    expect(dialled).toEqual([]);
    expect(log.map((entry) => entry.host)).toEqual(["a.example", "a.example", "a.example", "a.example", "a.example", "a.example", "find.example"]);

    await expect(ask("model", "mac.lan", 8080)).rejects.toThrow(/nobody is there/);
    await expect(ask("model", "api.example", 443)).rejects.toThrow(/offline switch/);
    expect(asked).toEqual(["mac.lan", "api.example"]);
    policy = { ...policy, offline: false };
    await expect(ask("web", "a.example", 443)).rejects.toThrow(/nobody is there/);
    expect(dialled).toEqual([{ addresses: ["192.168.5.2"], port: 8080 }, { addresses: ["1.1.1.1", "8.8.8.8"], port: 443 }]);
  });
});

describe("ingress", () => {
  it("strips forged headers, checks the host name, and passes upgrades", async () => {
    const core = createServer((q, r) => r.end(JSON.stringify(q.headers)));
    core.on("upgrade", (_q, s) => { s.write("HTTP/1.1 101 Switching Protocols\r\nupgrade: x\r\nconnection: Upgrade\r\n\r\n"); s.pipe(s); });
    const coreSocket = join(dir, "c.sock");
    await new Promise<void>((r) => core.listen(coreSocket, r));
    const ingress = createIngressServer({ coreSocket, hosts: ["localhost"], trustedProxies: [] });
    await new Promise<void>((r) => ingress.listen(0, "127.0.0.1", r));
    servers.push(core, ingress);
    const port = (ingress.address() as { port: number }).port;
    const get = (host: string) => new Promise<{ status: number; body: string }>((resolve) => {
      request({ port, host: "127.0.0.1", headers: { host, "x-nh-client": "6.6.6.6", "x-forwarded-for": "7.7.7.7" } }, async (r) => {
        let body = ""; for await (const c of r) body += c; resolve({ status: r.statusCode ?? 0, body });
      }).end();
    });
    expect(JSON.parse((await get(`localhost:${port}`)).body)["x-nh-client"]).toBe("127.0.0.1");
    expect((await get("evil.example")).status).toBe(421);
    expect((await get("192.168.1.5")).status).toBe(421);
    const echoed = await new Promise<string>((resolve) => {
      const s = connect(port, "127.0.0.1", () => s.write("GET / HTTP/1.1\r\nhost: localhost\r\nupgrade: x\r\nconnection: Upgrade\r\n\r\n"));
      let seen = "";
      s.on("data", (d) => { seen += d; if (seen.endsWith("\r\n\r\n")) s.write("ping"); if (seen.endsWith("ping")) { s.destroy(); resolve(seen); } });
    });
    expect(echoed).toContain("101");
  });
  it("believes a forwarded address only from a trusted proxy", () => {
    const from = (peer: string, forwarded: string) => ({ socket: { remoteAddress: peer }, headers: { "x-forwarded-for": forwarded } }) as never;
    expect(clientAddress(from("10.0.0.2", "9.9.9.9"), [])).toBe("10.0.0.2");
    expect(clientAddress(from("10.0.0.2", "6.6.6.6, 9.9.9.9"), ["10.0.0.0/8"])).toBe("9.9.9.9");
  });
});

describe("a home network without a set address", () => {
  it("answers to private addresses and local names only", () => {
    for (const host of ["192.168.1.5", "10.0.0.2", "172.20.1.1", "100.101.102.103", "127.0.0.1", "[fd00::5]", "[fe80::1]", "nas", "my-nas", "nas.local", "box.lan", "a.home.arpa"]) expect(isHomeHost(host), host).toBe(true);
    for (const host of ["", "evil.example", "8.8.8.8", "[2606:4700::1111]", "192.168.1.5.evil.example", "local.evil.example", "nas.local.", "0x7f.1", "2130706433", "user@nas", "nas/x", "nas#x", "nas local", "[::ffff:8.8.8.8]", ".local", "NAS"]) expect(isHomeHost(host), host).toBe(false);
  });
  it("listens for them on whatever port the person published", async () => {
    const core = createServer((q, r) => r.end(q.headers.host));
    const coreSocket = join(dir, "h.sock");
    await new Promise<void>((r) => core.listen(coreSocket, r));
    const ingress = createHomeIngress({ coreSocket, hosts: ["localhost"] }).server;
    await new Promise<void>((r) => ingress.listen(0, "127.0.0.1", r));
    servers.push(core, ingress);
    const status = (host: string) => new Promise((resolve) => { request({ port: (ingress.address() as { port: number }).port, host: "127.0.0.1", headers: { host } }, (r) => { r.resume(); resolve(r.statusCode); }).end(); });
    for (const host of ["192.168.1.5:9000", "NAS:81", "nas.local", "[fd00::5]:8080", "localhost:9000"]) expect(await status(host), host).toBe(200);
    for (const host of ["evil.example:9000", "8.8.8.8:8080", "192.168.1.5.evil.example"]) expect(await status(host), host).toBe(421);
  });
  it("ends an answer that the core broke off, instead of leaving the browser waiting", async () => {
    const coreSocket = join(dir, "broken.sock");
    const core = createServer((_request, response) => { response.writeHead(200, { "content-length": "100" }); response.write("half"); setTimeout(() => response.destroy(), 50); });
    await new Promise<void>((r) => core.listen(coreSocket, r));
    const ingress = createIngressServer({ coreSocket, hosts: ["localhost"], trustedProxies: [] });
    await new Promise<void>((r) => ingress.listen(0, "127.0.0.1", r));
    servers.push(core, ingress);
    const ended = await new Promise<string>((resolve) => {
      request({ port: (ingress.address() as { port: number }).port, host: "127.0.0.1", headers: { host: "localhost" } }, (r) => { r.resume(); r.on("end", () => resolve("whole")); r.on("error", () => resolve("broken off")); }).end();
    });
    expect(ended).toBe("broken off");
  });
});

describe("public address", () => {
  const check = (publicUrl: string, hasCertificate = false, trustedProxies: string[] = []) => checkPublicAddress({ publicUrl, hasCertificate, trustedProxies }).ok;
  it("allows plain HTTP for localhost only", () => {
    expect(check("http://localhost:8080")).toBe(true);
    expect(check("http://home.example")).toBe(false);
    expect(check("http://home.example", true)).toBe(false);
  });
  it("needs a certificate or trusted proxy elsewhere", () => {
    expect(check("https://home.example")).toBe(false);
    expect(check("https://home.example", true)).toBe(true);
    expect(check("https://home.example", false, ["172.18.0.0/16"])).toBe(true);
    expect(check("https://home.example", false, ["nonsense"])).toBe(false);
  });
});

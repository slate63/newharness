import { type AddressInfo, createServer, type Socket } from "node:net";
import { fetchPrincipalUrl } from "tsdav";
import { afterAll, afterEach, beforeAll, beforeEach, expect, it } from "vitest";
import { type DavServer, startDavServer } from "../../../tests/fixtures/dav-server.ts";
import { type Certificate, makeCertificate, seal, type Sealed, trust } from "../../../tests/fixtures/sealed.ts";
import { type Dav, openDav, readEntries } from "./dav.ts";
import { fetchThrough } from "./fetch.ts";

let trusted: Certificate;
let own: Certificate;
let distrust: () => void;
beforeAll(() => { trusted = makeCertificate("DNS:dav.test,DNS:p42.dav.test,DNS:evil.test"); own = makeCertificate("DNS:something.else"); distrust = trust(trusted); });
afterAll(() => distrust());

// Every test runs without a way to the network but `sealed.dial`.
let sealed: Sealed;
const cleanup: (() => unknown)[] = [];
beforeEach(() => { sealed = seal(); });
afterEach(async () => {
  for (const step of cleanup.splice(0).reverse()) await step();
  sealed.restore();
  expect(sealed.tried).toEqual([]);
});

const signIn = `Basic ${Buffer.from("ada:secret").toString("base64")}`;
async function start(certificate: Certificate | undefined = trusted): Promise<DavServer> {
  const server = await startDavServer(certificate ? { certificate } : {});
  cleanup.push(server.close);
  return server;
}
/** Agrees to `dav.test` at the port of `server`, and to what `also` names. */
function open(server: DavServer, { also = [], path = "/", password = "secret", certificate, scheme = "https" }: { also?: string[]; path?: string; password?: string; certificate?: string; scheme?: string } = {}): Dav {
  const agreed = [`dav.test:${server.port}`, ...also];
  const dav = openDav(fetchThrough(sealed.dial, certificate), { url: `${scheme}://dav.test:${server.port}${path}`, user: "ada", password, agreed: (host, port) => agreed.includes(`${host}:${port}`) });
  cleanup.push(() => dav.close());
  return dav;
}

it("sees when the library opens a connection by itself", async () => {
  await expect(fetchPrincipalUrl({ account: { accountType: "caldav", serverUrl: "https://dav.test/", rootUrl: "https://dav.test/" } })).rejects.toThrow("sealed");
  expect(sealed.tried.splice(0)).toEqual(["fetch"]);
});

it("finds calendars and address books, with no connection of its own", async () => {
  const server = await start();
  server.collections.push({ href: "/home/ada/work/", name: "Work", kind: "calendar", holds: "VEVENT" }, { href: "/home/ada/tasks/", name: "Tasks", kind: "calendar", holds: "VTODO" }, { href: "/home/ada/any/", name: "", kind: "calendar" }, { href: "/home/ada/people/", name: "People", kind: "addressbook" });
  const dav = open(server);
  const at = `https://dav.test:${server.port}/home/ada`;
  expect(await dav.collections("calendar")).toEqual([{ url: `${at}/work/`, name: "Work" }, { url: `${at}/any/`, name: "any" }]);
  expect(await dav.collections("contacts")).toEqual([{ url: `${at}/people/`, name: "People" }]);
  expect(new Set(sealed.dialled)).toEqual(new Set([`dav.test:${server.port}`]));
});

it("looks at the well-known place when the address itself knows no person", async () => {
  const server = await start();
  server.collections.push({ href: "/home/ada/work/", name: "Work", kind: "calendar" });
  server.answer = (request, response) => {
    if (request.url === "/") { response.writeHead(404).end(); return true; }
    if (request.url === "/.well-known/caldav") { response.writeHead(301, { location: "/dav/" }).end(); return true; }
    return false;
  };
  expect(await open(server).collections("calendar")).toHaveLength(1);
});

it("reads and writes below its address", async () => {
  const server = await start();
  const dav = open(server, { path: "/files/ada" });
  expect(await dav.request("PUT", "a b.txt", { body: "hello", headers: { "if-match": '"1"' } })).toMatchObject({ status: 201 });
  const read = await dav.request("GET", "a b.txt");
  expect([read.status, read.body.toString()]).toEqual([200, "hello"]);
  expect(server.asked.map(({ method, path, signIn: sent }) => [method, path, sent])).toEqual([["PUT", "/files/ada/a%20b.txt", signIn], ["GET", "/files/ada/a%20b.txt", signIn]]);
  expect((await dav.request("GET", "/other/place")).status).toBe(404);
  await expect(dav.request("GET", "../eve/b.txt")).rejects.toMatchObject({ code: "refused" });
  await expect(dav.request("GET", "%2e%2e/eve/b.txt")).rejects.toMatchObject({ code: "refused" });
  expect(server.asked).toHaveLength(3);
});

it("signs in at a second agreed host, and asks no other host and nothing over http", async () => {
  const server = await start();
  const dav = open(server, { also: [`p42.dav.test:${server.port}`] });
  await dav.request("GET", `https://p42.dav.test:${server.port}/work/1.ics`);
  expect(server.asked).toMatchObject([{ path: "/work/1.ics", signIn }]);
  const before = sealed.dialled.length;
  for (const address of [`https://evil.test:${server.port}/x`, `//evil.test:${server.port}/x`, `http://dav.test:${server.port}/x`, "https://dav.test/x", `https://ada:secret@dav.test:${server.port}/x`, "ftp://dav.test/x"]) {
    await expect(dav.request("GET", address), address).rejects.toMatchObject({ code: "refused" });
  }
  expect(server.asked).toHaveLength(1);
  expect(sealed.dialled).toHaveLength(before);
});

it("asks nothing of a calendar that lies at a host nobody agreed to", async () => {
  const server = await start();
  server.collections.push({ href: `https://p42.dav.test:${server.port}/work/`, name: "Work", kind: "calendar" }, { href: `https://evil.test:${server.port}/x/`, name: "Evil", kind: "calendar" }, { href: `http://dav.test:${server.port}/y/`, name: "Open", kind: "calendar" });
  expect(await open(server, { also: [`p42.dav.test:${server.port}`] }).collections("calendar")).toEqual([{ url: `https://p42.dav.test:${server.port}/work/`, name: "Work" }]);
  server.home = `https://evil.test:${server.port}/home/`;
  await expect(open(server).collections("calendar")).rejects.toMatchObject({ code: "refused" });
  expect(sealed.dialled.filter((target) => target.startsWith("evil"))).toEqual([]);
});

it("takes the password along no redirect to another server", async () => {
  const server = await start();
  const other = await start();
  let target = "";
  server.answer = (request, response) => { if (request.url !== "/from") return false; response.writeHead(302, { location: target }).end(); return true; };
  // The other one is agreed to: it is still not for the first server to pass the password on.
  const dav = open(server, { also: [`p42.dav.test:${other.port}`] });
  for (target of [`https://p42.dav.test:${other.port}/x`, `https://evil.test:${other.port}/x`, `http://dav.test:${server.port}/x`]) await expect(dav.request("GET", "/from")).rejects.toMatchObject({ code: "refused" });
  expect(other.asked).toEqual([]);
  server.files.set("/to", Buffer.from("here"));
  target = "/to";
  expect((await dav.request("GET", "/from")).body.toString()).toBe("here");
  // What changes something is not repeated elsewhere.
  expect((await dav.request("PUT", "/from", { body: "x" })).status).toBe(302);
  target = "/from";
  await expect(dav.request("GET", "/from")).rejects.toMatchObject({ code: "refused" });
});

it("takes only the agreed certificate, and sends another one no request", async () => {
  const server = await start(own);
  await expect(open(server).request("GET", "/x")).rejects.toMatchObject({ code: "certificate" });
  await expect(open(server, { certificate: trusted.fingerprint }).request("GET", "/x")).rejects.toMatchObject({ code: "certificate", offered: own.fingerprint, message: "The certificate of dav.test has changed. Review it before you go on." });
  expect(server.asked).toEqual([]);
  expect((await open(server, { certificate: own.fingerprint }).request("GET", "/x")).status).toBe(404);
});

it("says that a password was refused", async () => {
  const server = await start();
  await expect(open(server, { password: "wrong" }).collections("calendar")).rejects.toMatchObject({ code: "password" });
  expect((await open(server, { password: "wrong" }).request("GET", "/x")).status).toBe(401);
});

it("speaks plain http only when that is the agreed address", async () => {
  const server = await start(null as never);
  expect((await open(server, { scheme: "http" }).request("GET", "/x")).status).toBe(404);
  await expect(open(server, { scheme: "http" }).request("GET", `https://dav.test:${server.port}/x`)).rejects.toMatchObject({ code: "refused" });
});

it("stops an answer that has no end, and one that is larger than allowed", async () => {
  const server = await start();
  server.answer = (request, response) => {
    if (request.url === "/large") { response.writeHead(200, { "content-length": "2000" }).end("x".repeat(2000)); return true; }
    response.writeHead(207, { "content-type": "application/xml" });
    const go = () => { while (!response.destroyed) if (!response.write("<x/>".repeat(10_000))) { response.once("drain", go); return; } };
    go();
    return true;
  };
  const dav = open(server);
  await expect(dav.request("GET", "/large", { limitBytes: 1999 })).rejects.toMatchObject({ code: "limit" });
  expect((await dav.request("GET", "/large", { limitBytes: 2000 })).body).toHaveLength(2000);
  await expect(dav.request("GET", "/endless")).rejects.toMatchObject({ code: "limit" });
  await expect(dav.collections("calendar")).rejects.toMatchObject({ code: "limit" });
});

it("refuses a line break in a header field", async () => {
  const server = await start();
  await expect(open(server).request("GET", "/x", { headers: { depth: "1\r\nx: y" } })).rejects.toMatchObject({ code: "invalid" });
  expect(server.asked).toEqual([]);
});

it("lets nobody replace the sign-in through the header fields", async () => {
  const server = await start();
  await open(server).request("GET", "/x", { headers: { Authorization: "Bearer other" } });
  expect(server.asked[0]!.signIn).toBe(signIn);
});

it("ends what is under way when it is closed", async () => {
  const server = await start();
  let arrived = () => {};
  const waiting = new Promise<void>((resolve) => { arrived = resolve; });
  server.answer = () => { arrived(); return true; };
  const dav = open(server);
  const asked = expect(dav.request("GET", "/x")).rejects.toMatchObject({ code: "unreachable" });
  await waiting;
  await dav.close();
  await asked;
  await expect(dav.request("GET", "/x")).rejects.toMatchObject({ code: "unreachable" });
});

it("can be closed while a server lets the encryption wait", async () => {
  const [open, sockets]: [(() => void)[], Socket[]] = [[], []];
  const arrived = new Promise<void>((resolve) => { open.push(resolve); });
  const server = createServer((socket) => { sockets.push(socket); socket.on("error", () => { /* the client left */ }); open[0]!(); });
  await new Promise<void>((resolve) => { server.listen(0, "127.0.0.1", resolve); });
  cleanup.push(() => { for (const socket of sockets) socket.destroy(); server.close(); });
  const { port } = server.address() as AddressInfo;
  const dav = openDav(fetchThrough(sealed.dial), { url: `https://dav.test:${port}/`, user: "ada", password: "secret", agreed: () => true });
  const asked = expect(dav.request("GET", "/x")).rejects.toMatchObject({ code: "unreachable" });
  await arrived;
  await dav.close();
  await asked;
});

it("reads a list of files that has arrived, and opens nothing for it", async () => {
  const list = (inside: string) => readEntries({ status: 207, headers: new Headers({ "content-type": "application/xml" }), body: Buffer.from(`<a:multistatus xmlns:a="DAV:">${inside}</a:multistatus>`) });
  const part = (href: string, properties: string, status = "200 OK") => `<a:response><a:href>${href}</a:href><a:propstat><a:prop>${properties}</a:prop><a:status>HTTP/1.1 ${status}</a:status></a:propstat></a:response>`;
  expect(await list(part("/f/", "<a:resourcetype><a:collection/></a:resourcetype>") + part("/f/2026", "<a:resourcetype/><a:getcontentlength>12</a:getcontentlength><a:getlastmodified>Tue, 01 Dec 2026 10:00:00 GMT</a:getlastmodified>") + part("/f/odd", "<a:getcontentlength>-1</a:getcontentlength><a:getlastmodified>soon</a:getlastmodified>") + part("/f/closed", "<a:resourcetype/>", "403 Forbidden"))).toEqual([
    { href: "/f/", isFolder: true, bytes: null, changed: null }, { href: "/f/2026", isFolder: false, bytes: 12, changed: new Date("2026-12-01T10:00:00Z") }, { href: "/f/odd", isFolder: false, bytes: null, changed: null },
  ]);
  expect(await list("")).toEqual([]);
  expect(await readEntries({ status: 207, headers: new Headers({ "content-type": "application/xml" }), body: Buffer.from("<a><b>") })).toEqual([]);
});

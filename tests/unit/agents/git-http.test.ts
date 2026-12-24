import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { type AddressInfo, connect } from "node:net";
import { afterAll, beforeAll, beforeEach, expect, it } from "vitest";
import type { Credential } from "../../../packages/core/src/workspace/git/git-work.ts";
import { gitRequests, mostGitBytes, ownAddress } from "../../../packages/core/src/workspace/git/git-http.ts";
import { fetchThrough } from "../../../packages/runtime/src/fetch.ts";

/** As the server has it, which follows no redirect by itself. */
const fetch = fetchThrough(async ({ host, port }) => connect({ host, port }));
const none = new Uint8Array();
const signal = new AbortController().signal;
const signedIn = `Basic ${Buffer.from("ada:secret-token").toString("base64")}`;
type Seen = { host: string; method: string; url: string; headers: IncomingMessage["headers"]; body: string };
let seen: Seen[] = [], answer: (request: IncomingMessage, response: ServerResponse) => void, ports: number[] = [];
const servers = [0, 1].map((which) => createServer((request, response) => {
  const parts: Buffer[] = [];
  request.on("data", (part: Buffer) => parts.push(part)).on("end", () => {
    seen.push({ host: String(which), method: request.method ?? "", url: request.url ?? "", headers: request.headers, body: Buffer.concat(parts).toString() });
    answer(request, response);
  });
}));
beforeAll(async () => { for (const server of servers) await new Promise<void>((done) => { server.listen(0, "127.0.0.1", done); }); ports = servers.map((server) => (server.address() as AddressInfo).port); });
afterAll(async () => { await fetch.close(); for (const server of servers) { server.closeAllConnections(); server.close(); } });
const typeOf = (url: string) => { const [, step, name] = /(info\/refs\?service=|\/)(git-(?:upload|receive)-pack)$/.exec(url) ?? []; return `application/x-${name}-${step === "/" ? "result" : "advertisement"}`; };
const good = (request: IncomingMessage, response: ServerResponse) => { response.writeHead(200, { "content-type": typeOf(request.url ?? "") }).end("fine"); };
const leadTo = (to: string | ((url: string) => string), status = 301) => (request: IncomingMessage, response: ServerResponse) => { response.writeHead(status, { location: typeof to === "string" ? to : to(request.url ?? "") }).end(); };
beforeEach(() => { seen = []; answer = good; });
const at = (path = "/ada/r", which = 0) => new URL(`http://127.0.0.1:${ports[which]}${path}`);
const requests = (credential: Credential | null = { username: "ada", password: "secret-token" }, origin = at()) => gitRequests({ origin, credential: () => credential }, { fetch, agent: "NewHarness/1.2.3", tooLarge: "Too large." });
const moved = (origin = at()) => ({ code: "unavailable", message: `The git host sends this repository on to another address, and your sign-in is only for ${origin.origin}. Clone it again from its new address.` });

it("asks the stored address and nothing else, as git does", async () => {
  const request = requests();
  expect(Buffer.from(await request("refs", "upload", none, signal)).toString()).toBe("fine");
  await request("pack", "upload", Buffer.from("0000"), signal);
  await requests(null, at("/ada/r/"))("refs", "receive", none, signal);
  expect(seen.map(({ method, url, body }) => `${method} ${url} ${body}`)).toEqual(["GET /ada/r/info/refs?service=git-upload-pack ", "POST /ada/r/git-upload-pack 0000", "GET /ada/r/info/refs?service=git-receive-pack "]);
  expect(seen.map(({ headers }) => headers.authorization)).toEqual([signedIn, signedIn, undefined]);
  expect(seen[1]?.headers).toMatchObject({ "user-agent": "git/2.0 (NewHarness/1.2.3)", "content-type": "application/x-git-upload-pack-request", accept: "application/x-git-upload-pack-result" });
});

it("may be led on once within the same host, and stays there", async () => {
  answer = (request, response) => (request.url?.startsWith("/ada/r/") ? leadTo((url) => url.replace("/ada/r/", "/ada/r.git/"))(request, response) : good(request, response));
  const request = requests();
  await request("refs", "upload", none, signal);
  await request("pack", "upload", none, signal);
  expect(seen.map(({ url }) => url)).toEqual(["/ada/r/info/refs?service=git-upload-pack", "/ada/r.git/info/refs?service=git-upload-pack", "/ada/r.git/git-upload-pack"]);
});

it("never takes a sign-in elsewhere", async () => {
  const refs = "/info/refs?service=git-upload-pack";
  for (const to of [`${at("/ada/r", 1).href}${refs}`, `https://127.0.0.1:${ports[0]}/ada/r${refs}`, `//localhost:${ports[0]}/ada/r${refs}`, `http://eve:pw@127.0.0.1:${ports[0]}/ada/r${refs}`, "/login", "/x/info/refs?service=git-receive-pack", "/x/info/refs?service=git-upload-pack&to=eve", "file:///etc/passwd", "", "http://["]) {
    seen = []; answer = leadTo(to);
    await expect(requests()("refs", "upload", none, signal), to).rejects.toMatchObject(moved());
    expect(seen, to).toHaveLength(1);
  }
  // A second time, and when objects are exchanged.
  seen = []; answer = leadTo((url) => url.replace("/info", "/x/info"));
  await expect(requests()("refs", "upload", none, signal)).rejects.toMatchObject(moved());
  expect(seen).toHaveLength(2);
  const request = requests();
  answer = good; await request("refs", "upload", none, signal);
  seen = []; answer = leadTo("/ada/other/git-upload-pack", 307);
  await expect(request("pack", "upload", none, signal)).rejects.toMatchObject(moved());
  expect(seen).toHaveLength(1);
  await expect(requests(null)("pack", "upload", none, signal)).rejects.toMatchObject({ message: "The git host sends this repository on to another address. Clone it again from its new address." });
});

it("with a sign-in for a whole host asks only the one full address", async () => {
  await requests({ username: "ada", password: "secret-token", ofHost: true })("refs", "upload", none, signal);
  expect(seen[0]?.url).toBe("/ada/r.git/info/refs?service=git-upload-pack");
  seen = []; answer = leadTo((url) => url.replace("/ada/", "/eve/"));
  await expect(requests({ username: "ada", password: "secret-token", ofHost: true })("refs", "upload", none, signal)).rejects.toMatchObject(moved());
  expect(seen).toHaveLength(1);
  expect([ownAddress(new URL("https://h.example/a/b/")), ownAddress(new URL("https://h.example/a/b.git"))]).toEqual(["https://h.example/a/b.git", "https://h.example/a/b.git"]);
});

it("says what a host answered", async () => {
  const cases: [number, string, string][] = [
    [401, "text/plain", "The git host refused the username or token."], [403, "text/plain", "The git host refused the username or token."], [404, "text/plain", `Git said: fatal: repository '${at().href}' not found`],
    [500, "text/plain", "127.0.0.1 answered with an error (500)."], [200, "text/html", `There is no git repository at ${at().href}.`],
  ];
  for (const [status, type, message] of cases) {
    answer = (_request, response) => { response.writeHead(status, { "content-type": type }).end("secret-token <b>"); };
    await expect(requests()("refs", "upload", none, signal)).rejects.toMatchObject({ message });
  }
  const stop = new AbortController();
  answer = () => { stop.abort(); };
  await expect(requests()("refs", "upload", none, stop.signal)).rejects.toMatchObject({ message: "This was stopped." });
});

it("ends an answer that is too large while it comes, whatever it says about its length", async () => {
  let sent = 0;
  answer = (request, response) => {
    response.writeHead(200, { "content-type": typeOf(request.url ?? "") });
    const part = Buffer.alloc(4_000_000);
    const more = () => { while (!response.destroyed && sent < 2 * mostGitBytes) { sent += part.length; if (!response.write(part)) { response.once("drain", more); return; } } response.end(); };
    more();
  };
  await expect(requests()("pack", "upload", none, signal)).rejects.toMatchObject({ code: "unavailable", message: "Too large." });
  expect(sent).toBeLessThan(1.5 * mostGitBytes);
  seen = [];
  await expect(requests()("pack", "receive", new Uint8Array(mostGitBytes + 1), signal)).rejects.toMatchObject({ message: "Too large." });
  expect(seen).toEqual([]);
});

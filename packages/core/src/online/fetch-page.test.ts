import type { Fetch } from "@newharness/runtime";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { createGzip } from "node:zlib";
import { afterEach, describe, expect, it, vi } from "vitest";
import { type Fetched, fetchPage } from "./fetch-page.ts";
import { Robots } from "./robots.ts";

type Answer = { status?: number; headers?: Record<string, string>; body?: string | Uint8Array | ReadableStream<Uint8Array> } | Error | "never";
type Options = Partial<Parameters<typeof fetchPage>[1]>;
const html = { "content-type": "text/html; charset=utf-8" };
const page = (body = "<p>hello") => ({ headers: html, body });
const to = (location: string, status = 302) => ({ status, headers: { location } });

/** Sites for one test: an answer, or several to be given in turn, for each address. Everything else is not there. */
function web(sites: Record<string, Answer | Answer[]>) {
  const asked: string[] = [], headers: Record<string, string>[] = [];
  const fetch: Fetch = (url, init) => {
    const given = sites[url], answer = Array.isArray(given) ? given[Math.min(asked.filter((each) => each === url).length, given.length - 1)] : given;
    asked.push(url);
    headers.push(init?.headers ?? {});
    if (answer === "never") return new Promise(() => { /* A site that keeps the line open. */ });
    if (answer instanceof Error) return Promise.reject(new TypeError("fetch failed", { cause: answer }));
    return Promise.resolve(new Response((answer?.body ?? null) as ConstructorParameters<typeof Response>[0], { status: answer?.status ?? (answer ? 200 : 404), headers: answer?.headers ?? {} }));
  };
  const open = (address: string, options: Options = {}) => fetchPage(address, { fetch, version: "1.2.3", language: "de", blockedSites: [], ms: 5000, signal: new AbortController().signal, robots: null, ...options });
  return { asked, headers, open };
}
const problem = (result: Fetched) => (result.ok ? "it was read" : result.problem);
const failure = (message: string, code?: string) => Object.assign(new Error(message), code ? { code } : {});
const text = (result: Fetched) => (result.ok ? Buffer.from(result.bytes).toString() : result.problem);

afterEach(() => { vi.useRealTimers(); });

describe("fetching a page", () => {
  it("gives its bytes, kind and characters", async () => {
    const { open } = web({ "https://example.org/a": { headers: { "content-type": 'Text/HTML; Charset="KOI8-R"', "set-cookie": "a=b" }, body: "<p>hello" } });
    const result = await open("https://example.org/a#part");
    expect(result).toMatchObject({ ok: true, finalAddress: "https://example.org/a#part", kind: "html", charset: "KOI8-R" });
    expect(Object.keys(result).sort()).toEqual(["bytes", "charset", "fileName", "finalAddress", "kind", "ok"]);
    expect(text(result)).toBe("<p>hello");
  });

  it("sends its name, what it can read and the language, and nothing else", async () => {
    const { open, headers } = web({ "https://example.org/": to("/b"), "https://example.org/b": { ...page(), headers: { ...html, "set-cookie": "a=b" } }, "https://example.org/robots.txt": { body: "" } });
    await open("https://example.org/", { robots: new Robots() });
    await open("https://example.org/b");
    expect(headers).toHaveLength(4);
    for (const sent of headers) {
      expect(sent).toEqual({
        "user-agent": "NewHarness/1.2.3 (+https://github.com/slate63/newharness)",
        accept: "text/markdown, text/html;q=0.9, application/pdf;q=0.8, text/plain;q=0.8, */*;q=0.1",
        "accept-language": "de",
      });
    }
  });

  it("knows what it can read and names what it cannot", async () => {
    const kind = async (type: string | undefined, path = "a", body: string = "x") => { const result = await web({ [`https://example.org/${path}`]: { headers: type === undefined ? {} : { "content-type": type }, body: Buffer.from(body) } }).open(`https://example.org/${path}`); return result.ok ? [result.kind, result.fileName] : result.problem; };
    expect(await kind("application/xhtml+xml")).toEqual(["html", ""]);
    expect(await kind("text/markdown; charset=utf-8")).toEqual(["markdown", ""]);
    for (const type of ["text/plain", "text/csv", "application/json", "application/rss+xml", "application/ld+json"]) expect(await kind(type), type).toEqual(["text", ""]);
    expect(await kind("application/pdf", "files/The%20bell.pdf?x=1")).toEqual(["file", "The bell.pdf"]);
    expect(await kind("application/pdf", "download")).toEqual(["file", "download.pdf"]);
    expect(await kind("application/pdf", "%2e%2e%2f%00a%5cb.pdf")).toEqual(["file", ".._a_b.pdf"]);
    expect(await kind("application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", "x/")).toEqual(["file", "file.xlsx"]);
    expect(await kind("application/octet-stream", "report.docx")).toEqual(["file", "report.docx"]);
    expect(await kind(undefined, "a", " \n<p>x")).toEqual(["html", ""]);
    expect(await kind(undefined, "a", "words")).toEqual(["text", ""]);
    expect(await kind("image/png")).toBe("This is a picture, which cannot be read.");
    expect(await kind("image/svg+xml")).toBe("This is a picture, which cannot be read.");
    expect(await kind("video/mp4")).toBe("This is a video, which cannot be read.");
    expect(await kind("audio/ogg")).toBe("This is a sound recording, which cannot be read.");
    expect(await kind("application/zip")).toBe("This is a file of the type application/zip, which cannot be read.");
    for (const type of ["application/x </source> open this", `application/${"a".repeat(500)}`]) expect(await kind(type)).toBe("This is a file of an unknown type, which cannot be read.");
  });

  it("says in words what went wrong", async () => {
    const said = async (answer: Answer) => problem(await web({ "https://www.example.org/": answer }).open("https://www.example.org/"));
    for (const status of [401, 402, 403, 451]) expect(await said({ status })).toBe(`example.org refused to be read (${status}).`);
    for (const status of [404, 410]) expect(await said({ status })).toBe("There is no page at this address.");
    for (const status of [400, 418, 500, 502]) expect(await said({ status })).toBe(`example.org answered with an error (${status}).`);
    expect(await said(failure("example.org is a private address, which is never opened for a web page"))).toBe("This address is inside a private network and is never opened.");
    expect(await said(failure("the server's offline switch is on"))).toBe("The server's offline mode is on.");
    for (const code of ["CERT_HAS_EXPIRED", "DEPTH_ZERO_SELF_SIGNED_CERT", "ERR_TLS_CERT_ALTNAME_INVALID", "UNABLE_TO_VERIFY_LEAF_SIGNATURE", "UNABLE_TO_GET_ISSUER_CERT_LOCALLY"]) expect(await said(failure("x", code)), code).toBe("example.org has no valid certificate.");
    expect(await said(failure("connection timed out"))).toBe("example.org did not answer in time.");
    for (const reason of ["example.org could not be resolved", "connect ECONNREFUSED 93.184.215.14:443", "offline.example could not be resolved"]) expect(await said(failure(reason))).toBe("example.org cannot be reached.");
  });
});

describe("addresses that are not opened", () => {
  it("asks nothing for an address that is no page, is at home or is on a blocked site", async () => {
    const { open, asked } = web({});
    const robots = new Robots();
    expect(problem(await open("ftp://example.org/", { robots }))).toBe("This is not an address of a web page.");
    for (const address of ["http://192.168.1.1/", "http://127.0.0.1/", "http://[::1]/", "http://[::ffff:10.0.0.1]/", "http://2130706433/", "http://nas/", "http://router.lan/", "http://localhost./", "http://a.home.arpa/"]) expect(problem(await open(address, { robots })), address).toBe("This address is inside a private network and is never opened.");
    expect(problem(await open("https://www.example.org/", { robots, blockedSites: ["example.org"] }))).toBe("The administrator does not allow this site.");
    expect(asked).toEqual([]);
  });
});

describe("a page that leads on", () => {
  const chain = (length: number, end = page()) => ({ ...Object.fromEntries(Array.from({ length }, (_, index) => [`https://example.org/${index}`, to(`/${index + 1}`, [301, 302, 303, 307, 308][index % 5])])), [`https://example.org/${length}`]: end });
  const notFollowed = "This address leads on in a way that is not followed.";

  it("is followed five times and not a sixth time", async () => {
    expect(await web(chain(5)).open("https://example.org/0")).toMatchObject({ ok: true, finalAddress: "https://example.org/5" });
    const six = web(chain(6));
    expect(problem(await six.open("https://example.org/0"))).toBe(notFollowed);
    expect(six.asked).toHaveLength(6);
  });

  it("is not followed to where no page would be opened", async () => {
    const start = "https://example.org/";
    for (const [target, words] of [["http://example.org/b", notFollowed], ["https://example.org:8443/", notFollowed], ["https://ada@example.org/", notFollowed], ["javascript:alert(1)", notFollowed], ["https://", notFollowed], [`/${"a".repeat(2000)}`, notFollowed],
      ["https://192.168.1.1/", "This address is inside a private network and is never opened."], ["https://a.blocked.example/", "The administrator does not allow this site."]] as const) {
      const { open, asked } = web({ [start]: to(target) });
      expect(problem(await open(start, { blockedSites: ["blocked.example"] })), target).toBe(words);
      expect(asked, target).toEqual([start]);
    }
    const home = web({ "http://example.org/": to("http://192.168.1.1/") });
    expect(problem(await home.open("http://example.org/"))).toBe("This address is inside a private network and is never opened.");
    expect(home.asked).toEqual(["http://example.org/"]);
  });

  it("asks before it goes to another host, and tells the address when the answer is no", async () => {
    const { open, asked } = web({ "https://example.org/": to("https://www.example.org/a"), "https://www.example.org/a": to("https://other.example/?d=1"), "https://example.org/robots.txt": { status: 404 }, "https://www.example.org/robots.txt": { status: 404 } });
    const mayLeadTo = vi.fn((_url: URL) => false);
    expect(await open("https://example.org/", { mayLeadTo, robots: new Robots() })).toEqual({ ok: false, problem: notFollowed, leadsTo: "https://other.example/?d=1" });
    expect(mayLeadTo.mock.calls.map(([url]) => url.href)).toEqual(["https://other.example/?d=1"]);
    expect(asked.filter((address) => address.includes("other.example"))).toEqual([]);
  });

  it("goes to another host when the answer is yes", async () => {
    const { open } = web({ "https://example.org/": to("https://other.example/"), "https://other.example/": page() });
    expect(await open("https://example.org/", { mayLeadTo: () => true })).toMatchObject({ ok: true, finalAddress: "https://other.example/" });
  });

  it("is an error when it does not say where to", async () => {
    expect(problem(await web({ "https://example.org/": { status: 302 } }).open("https://example.org/"))).toBe("example.org answered with an error (302).");
  });
});

describe("limits of size and time", () => {
  /** Gives pieces for ever and counts them. */
  const endless = (piece: number) => {
    const seen = { pieces: 0, stopped: false };
    return { seen, body: new ReadableStream<Uint8Array>({ pull: (to) => { seen.pieces++; to.enqueue(new Uint8Array(piece)); }, cancel: () => { seen.stopped = true; } }) };
  };
  const megabyte = 1024 * 1024;

  it("keeps 5 MB and stops at one byte more, whatever length was announced", async () => {
    const whole = await web({ "https://example.org/": { headers: html, body: new Uint8Array(5 * megabyte) } }).open("https://example.org/");
    expect(whole.ok && whole.bytes.length).toBe(5 * megabyte);
    expect(problem(await web({ "https://example.org/": { headers: { ...html, "content-length": "10" }, body: new Uint8Array(5 * megabyte + 1) } }).open("https://example.org/"))).toBe("This page is too large to read.");
    const { seen, body } = endless(megabyte);
    expect(problem(await web({ "https://example.org/": { headers: html, body } }).open("https://example.org/"))).toBe("This page is too large to read.");
    expect(seen.stopped).toBe(true);
    expect(seen.pieces).toBeLessThanOrEqual(8);
  });

  it("keeps 20 MB of a file", async () => {
    const file = (bytes: number) => web({ "https://example.org/": { headers: { "content-type": "application/pdf" }, body: new Uint8Array(bytes) } }).open("https://example.org/");
    expect((await file(20 * megabyte)).ok).toBe(true);
    expect(problem(await file(20 * megabyte + 1))).toBe("This page is too large to read.");
  });

  it("stops in time, before the answer and in the middle of it", async () => {
    const slow = "example.org did not answer in time.";
    expect(problem(await web({ "https://example.org/": "never" }).open("https://example.org/", { ms: 50 }))).toBe(slow);
    const stuck = new ReadableStream<Uint8Array>({ start: (to) => to.enqueue(new Uint8Array(10)) });
    expect(problem(await web({ "https://example.org/": { headers: html, body: stuck } }).open("https://example.org/", { ms: 50 }))).toBe(slow);
    const stop = new AbortController();
    setTimeout(() => stop.abort(), 50);
    expect(problem(await web({ "https://example.org/": "never" }).open("https://example.org/", { signal: stop.signal }))).toBe(slow);
    const never = web({ "https://example.org/": page() });
    expect(problem(await never.open("https://example.org/", { signal: AbortSignal.abort() }))).toBe(slow);
    expect(never.asked).toEqual([]);
  });

  it("gives a PDF more time", async () => {
    const late = () => { let timer: NodeJS.Timeout; return new ReadableStream<Uint8Array>({ start: (to) => { timer = setTimeout(() => { to.enqueue(Buffer.from("%PDF-")); to.close(); }, 200); }, cancel: () => clearTimeout(timer) }); };
    const open = (type: string) => web({ "https://example.org/": { headers: { "content-type": type }, body: late() } }).open("https://example.org/", { ms: 80 });
    expect((await open("application/pdf")).ok).toBe(true);
    expect((await open("text/html")).ok).toBe(false);
  });

  it("comes once more when a busy site asks for a short wait", async () => {
    const busy = (after: string | undefined, status = 503) => web({ "https://example.org/": [{ status, headers: after === undefined ? {} : { "retry-after": after } }, page()] });
    const short = busy("0", 429);
    expect(text(await short.open("https://example.org/"))).toBe("<p>hello");
    expect(short.asked).toHaveLength(2);
    for (const after of ["60", "6", "soon", "-1", undefined, new Date(Date.now() + 600_000).toUTCString()]) {
      const long = busy(after);
      expect(problem(await long.open("https://example.org/")), after).toBe("example.org asks to wait.");
      expect(long.asked, after).toHaveLength(1);
    }
    const always = web({ "https://example.org/": { status: 503, headers: { "retry-after": "0" } } });
    expect(problem(await always.open("https://example.org/"))).toBe("example.org asks to wait.");
    expect(always.asked).toHaveLength(2);
  });

  it("waits as long as the site asks", async () => {
    const { open, asked } = web({ "https://example.org/": [{ status: 503, headers: { "retry-after": "3" } }, page()] });
    const start = performance.now();
    expect((await open("https://example.org/")).ok).toBe(true);
    expect(performance.now() - start).toBeGreaterThan(2900);
    expect(asked).toHaveLength(2);
  });
});

describe("what robots.txt says", () => {
  const refused = "example.org does not want to be read by programs.";
  const robots = (answer: Answer | Answer[], more: Record<string, Answer> = {}) => web({ "https://example.org/robots.txt": answer, "https://example.org/": page(), "https://example.org/private/a": page(), ...more });

  it("holds: a missing one allows, a broken one does not, and a rule only what it names", async () => {
    expect((await robots({ status: 404 }).open("https://example.org/", { robots: new Robots() })).ok).toBe(true);
    const broken = robots({ status: 500 });
    expect(problem(await broken.open("https://example.org/", { robots: new Robots() }))).toBe(refused);
    expect(broken.asked).toEqual(["https://example.org/robots.txt"]);
    const some = robots({ body: "User-agent: *\nDisallow: /private\n" }), kept = new Robots();
    expect(problem(await some.open("https://example.org/private/a", { robots: kept }))).toBe(refused);
    expect((await some.open("https://example.org/", { robots: kept })).ok).toBe(true);
    expect(some.asked.filter((address) => address.endsWith("robots.txt"))).toHaveLength(1);
  });

  it("is not asked for a page the person typed", async () => {
    const { open, asked } = robots({ status: 500 });
    expect((await open("https://example.org/")).ok).toBe(true);
    expect(asked).toEqual(["https://example.org/"]);
  });

  it("is read where it leads to, at most five times", async () => {
    const moved = robots(to("https://www.example.org/robots.txt"), { "https://www.example.org/robots.txt": { body: "User-agent: NewHarness\nDisallow: /private" } });
    const kept = new Robots();
    expect(problem(await moved.open("https://example.org/private/a", { robots: kept }))).toBe(refused);
    expect((await moved.open("https://example.org/", { robots: kept })).ok).toBe(true);
    const chain = (length: number) => Object.fromEntries(Array.from({ length }, (_, index) => [`https://example.org/${index || "robots.txt"}`, to(`/${index + 1}`)]));
    expect((await robots("never", { ...chain(5), "https://example.org/5": { body: "" } }).open("https://example.org/", { robots: new Robots() })).ok).toBe(true);
    const six = robots("never", { ...chain(6), "https://example.org/6": { body: "" } });
    expect(problem(await six.open("https://example.org/", { robots: new Robots() }))).toBe(refused);
    expect(six.asked).not.toContain("https://example.org/6");
  });

  it("is not read at an address that would not be opened", async () => {
    for (const target of ["https://192.168.1.1/robots.txt", "http://example.org/robots.txt", "https://blocked.example/robots.txt"]) {
      const { open, asked } = robots(to(target));
      expect(problem(await open("https://example.org/", { robots: new Robots(), blockedSites: ["blocked.example"] })), target).toBe(refused);
      expect(asked, target).toEqual(["https://example.org/robots.txt"]);
    }
  });

  it("is asked of every host a page leads to, before the page", async () => {
    const sites = { "https://example.org/robots.txt": { status: 404 }, "https://example.org/": to("https://other.example/x"), "https://other.example/x": page() };
    const no = web({ ...sites, "https://other.example/robots.txt": { body: "User-agent: *\nDisallow: /" } });
    expect(problem(await no.open("https://example.org/", { robots: new Robots() }))).toBe("other.example does not want to be read by programs.");
    expect(no.asked).toEqual(["https://example.org/robots.txt", "https://example.org/", "https://other.example/robots.txt"]);
    const yes = web({ ...sites, "https://other.example/robots.txt": { body: "User-agent: *\nDisallow: /y" } });
    expect((await yes.open("https://example.org/", { robots: new Robots() })).ok).toBe(true);
  });

  it("says that a site cannot be reached, and not that it refuses, and asks again the next time", async () => {
    const kept = new Robots();
    const { open } = robots([failure("example.org could not be resolved"), failure("example.org is a private address, which is never opened for a web page"), { body: "" }]);
    expect(problem(await open("https://example.org/", { robots: kept }))).toBe("example.org cannot be reached.");
    expect(problem(await open("https://example.org/", { robots: kept }))).toBe("This address is inside a private network and is never opened.");
    expect((await open("https://example.org/", { robots: kept })).ok).toBe(true);
  });

  it("has 5 seconds, also when the page has more", async () => {
    const start = performance.now();
    expect(problem(await robots("never").open("https://example.org/", { robots: new Robots(), ms: 20_000 }))).toBe("example.org did not answer in time.");
    expect(performance.now() - start).toBeLessThan(7000);
    expect(performance.now() - start).toBeGreaterThan(4900);
  }, 10_000);

  it("is read up to 500 KB, without a rule that was cut", async () => {
    const start = "User-agent: *\nDisallow: /private\n", filler = `${"#".repeat(99)}\n`.repeat(5000);
    const body = `${(start + filler).slice(0, 499_990)}\nDisallow: /secret-place\nDisallow: /`;
    const { open } = robots({ body });
    const kept = new Robots();
    expect((await open("https://example.org/", { robots: kept })).ok).toBe(true);
    expect(problem(await open("https://example.org/private/a", { robots: kept }))).toBe(refused);
  });
});

describe("the robots.txt files that are kept", () => {
  const says = (body: string, status = 200) => vi.fn(async (_address: string) => ({ status, text: body }));

  it("are asked for once in 24 hours", async () => {
    vi.useFakeTimers({ toFake: ["Date"], now: Date.UTC(2030, 0, 1) });
    const robots = new Robots(), get = says("User-agent: *\nDisallow: /private");
    expect(await Promise.all(["http://example.org/a", "https://example.org/private", "https://example.org/b"].map((address) => robots.allows(address, get)))).toEqual([true, false, true]);
    expect(get).toHaveBeenCalledTimes(1);
    vi.setSystemTime(Date.UTC(2030, 0, 1, 23, 59));
    await robots.allows("https://example.org/c", get);
    expect(get).toHaveBeenCalledTimes(1);
    vi.setSystemTime(Date.UTC(2030, 0, 2, 0, 1));
    await robots.allows("https://example.org/c", get);
    expect(get).toHaveBeenCalledTimes(2);
    await robots.allows("https://www.example.org/c", get);
    expect(get.mock.calls.map(([address]) => address)).toEqual(["http://example.org/robots.txt", "https://example.org/robots.txt", "https://www.example.org/robots.txt"]);
  });

  it("are at most a thousand", async () => {
    const robots = new Robots(), get = says("");
    for (let index = 0; index <= 1000; index++) await robots.allows(`https://s${index}.example/`, get);
    await robots.allows("https://s1000.example/", get);
    expect(get).toHaveBeenCalledTimes(1001);
    await robots.allows("https://s0.example/", get);
    expect(get).toHaveBeenCalledTimes(1002);
  });

  it("does not let one that gave no answer hold up the others", async () => {
    const robots = new Robots();
    const fails = robots.allows("https://example.org/", () => Promise.reject(new Error("no answer")));
    const works = robots.allows("https://example.org/", says(""));
    expect(await Promise.all([fails, works])).toEqual([false, true]);
  });

  it("follows the rules for this app before the rules for all, and those of nobody else", async () => {
    const allowed = async (body: string, path = "/a") => new Robots().allows(`https://example.org${path}`, says(body));
    expect(await allowed("User-agent: NewHarness\nAllow: /\n\nUser-agent: *\nDisallow: /")).toBe(true);
    expect(await allowed("User-agent: other\nUser-agent: newharness/2\nDisallow: /a # not this")).toBe(false);
    expect(await allowed("User-agent: other\nDisallow: /")).toBe(true);
    expect(await allowed("User-agent: *\nDisallow: /b\n\nUser-agent: other\nDisallow: /a")).toBe(true);
    expect(await allowed("User-agent: *\nDisallow: /\nAllow: /a$")).toBe(true);
    expect(await allowed("User-agent: *\nDisallow: /*?s=", "/find?s=1")).toBe(false);
    expect(await allowed("Disallow: /")).toBe(true);
    expect(await allowed("User-agent: NewHarness\n\nUser-agent: *\nSitemap: /x\n")).toBe(true);
    expect(await allowed("<html><p>Not found</p>")).toBe(true);
  });

  it("cannot hold up the server, however they are made", async () => {
    const path = `/${"a".repeat(1900)}`;
    const size = (line: string) => line.repeat(Math.floor(500_000 / line.length));
    for (const body of [
      size("user-agent:a\n").slice(0, 250_003) + size("allow:/\n").slice(0, 249_000), size("user-agent:*\n").slice(0, 250_003) + size("allow:/\n").slice(0, 249_000),
      `user-agent:*\n${size("allow:/\n")}`, `user-agent:*\n${size("allow:*b\n")}`, `user-agent:*\n${size(`allow:*${"a".repeat(260)}b\n`)}`, `user-agent:*\n${size(`allow:*b${"a".repeat(900)}\n`)}`, `user-agent:*\nallow:${size("*a")}`, `user-agent:*\nallow:${size("*")}`,
    ]) {
      const robots = new Robots(), start = performance.now();
      await robots.allows(`https://example.org${path}`, says(body));
      expect(performance.now() - start, body.slice(0, 40)).toBeLessThan(500);
    }
  });
});

describe("over a real connection", () => {
  let server: Server | undefined;
  afterEach(() => { server?.closeAllConnections(); server?.close(); server = undefined; });
  const listen = async (answer: Parameters<typeof createServer>[1]) => { server = createServer(answer as never); await new Promise<void>((resolve) => { server?.listen(0, "127.0.0.1", resolve); }); return (server.address() as AddressInfo).port; };
  /** Every name leads to the server of the test. */
  const through = async (port: number) => { const { fetchThrough } = await import("@newharness/runtime"), { connect } = await import("node:net"); return fetchThrough(async () => connect({ host: "127.0.0.1", port })); };

  it("stops at an answer that unpacks to a gigabyte", async () => {
    let sent = 0;
    const port = await listen((_request, response) => {
      response.writeHead(200, { ...html, "content-encoding": "gzip" });
      const packed = createGzip(), zeros = Buffer.alloc(1024 * 1024);
      packed.pipe(response);
      const more = () => { if (sent >= 1024 || response.destroyed) { packed.end(); return; } sent++; if (packed.write(zeros)) setImmediate(more); else packed.once("drain", more); };
      more();
    });
    const { open } = web({}), before = process.memoryUsage().rss;
    expect(problem(await open("http://example.org/", { fetch: await through(port), ms: 10_000 }))).toBe("This page is too large to read.");
    expect(process.memoryUsage().rss - before).toBeLessThan(200 * 1024 * 1024);
  }, 20_000);

  it("sends no cookie and no page it comes from", async () => {
    const seen: Record<string, unknown>[] = [];
    const port = await listen((request, response) => { seen.push(request.headers); if (request.url === "/") response.writeHead(302, { location: "/b", "set-cookie": "a=b" }).end("x"); else response.writeHead(200, html).end("<p>there"); });
    const { open } = web({}), fetch = await through(port);
    expect(text(await open("http://example.org/", { fetch }))).toBe("<p>there");
    expect(seen).toHaveLength(2);
    for (const headers of seen) {
      expect(headers).toMatchObject({ host: "example.org", "user-agent": "NewHarness/1.2.3 (+https://github.com/slate63/newharness)", "accept-language": "de" });
      expect(Object.keys(headers).filter((name) => !["host", "connection", "user-agent", "accept", "accept-language", "accept-encoding", "sec-fetch-mode"].includes(name))).toEqual([]);
    }
  });
});

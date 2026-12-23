import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { strToU8, zipSync } from "../../../packages/core/node_modules/fflate/esm/browser.js";
import { UserError } from "../../../packages/core/src/errors.ts";
import type { WebPages } from "../../../packages/core/src/online/pages.ts";
import type { FoundPage } from "../../../packages/core/src/online/search/adapter.ts";
import { webOf } from "../../../packages/core/src/online/web.ts";
import type { UserSpace } from "../../../packages/core/src/users/space.ts";
import type { WebPage } from "../../../packages/protocol/src/index.ts";
import { chat, member, start } from "../../fixtures/assistant.ts";
import { type FakeAnswer, FakeWeb } from "../../fixtures/fake-web.ts";
import { startTestServer } from "../../fixtures/server.ts";

const words = "The harbour ferry sails every hour, and on Sundays every second hour. ".repeat(12);
const page = (title: string, more = ""): FakeAnswer => ({ headers: { "content-type": "text/html" }, body: `<html><head><title>${title}</title></head><body><article><h1>${title}</h1><p>${words}</p>${more}</article></body></html>` });
const never = () => new AbortController().signal;
const forgotten = "This result is no longer known. Search again.";
const result = (address: string, title = "A zanzibar title"): FoundPage => ({ address, title, snippet: "a zanzibar snippet", date: "2026-11-02" });

async function online(web = new FakeWeb(), options: Parameters<typeof start>[0] = {}) {
  const { server, ada } = await start({ web, ...options });
  await ada.confirmed("web.saveSettings", { pages: true });
  const { services } = server.core;
  const space = services.spaces.get((await ada.call("server.info", {})).user.id);
  const { pages } = webOf(services);
  return { web, server, ada, services, space, pages, id: await chat(ada) };
}
type Options = Partial<Parameters<WebPages["open"]>[3]>;
const openAny = (pages: WebPages, space: UserSpace, id: string, target: string | number | { address: string; from: WebPage["from"] }, options: Options = {}) =>
  pages.open(space, id, typeof target === "number" ? { number: target } : typeof target === "string" ? { address: target, from: "person" } : target, { ms: 20_000, signal: never(), typed: true, redirects: "all", ...options });
async function opened(...given: Parameters<typeof openAny>): Promise<WebPage> {
  const answer = await openAny(...given);
  if ("leadsTo" in answer) throw new Error(`It led on to ${answer.leadsTo}.`);
  return answer;
}
const rows = (space: UserSpace, id: string) => space.storeFor(id).db.all("SELECT * FROM web_pages WHERE conversation_id = ? ORDER BY number", id);
const helperOf = (space: UserSpace, id: string) => {
  const { kind, pinned, incognito, projectId, workspaceId, model, window, effort, mode, instructions, title } = space.conversation(id);
  return space.createConversation({ kind, pinned, incognito, projectId, workspaceId, model, window, effort, mode, instructions, title, parentId: id }).id;
};

afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); });

describe("a page that is opened", () => {
  it("has a number, and within an hour is not asked for again", async () => {
    vi.useFakeTimers({ toFake: ["Date"], now: new Date("2026-12-22T10:00:00Z") });
    const { web, ada, space, pages, id } = await online();
    let price = "1240";
    web.site("example.org", () => page("Timetable", `<p>It costs ${price} crowns. <a href="/prices">Prices</a></p>`));
    const first = await opened(pages, space, id, "http://example.org/");
    expect(first).toEqual({ number: 1, address: "http://example.org/", site: "example.org", title: "Timetable", date: null, from: "person", state: "read", problem: "", at: "2026-12-22T10:00:00.000Z", characters: expect.any(Number) });
    price = "9999";
    // Written in another way it is the same page.
    expect(await opened(pages, space, id, "https://EXAMPLE.org")).toEqual(first);
    expect(web.requests).toHaveLength(1);
    const { text } = await ada.call("web.pageText", { conversationId: id, number: 1 });
    expect(text).toContain("It costs 1240 crowns. [Prices](/web/1/1)");
    expect(first.characters).toBe(text.length);
    expect(readFileSync(join(space.conversationFolder(id), "web/1.md"), "utf8")).toBe(text);
    expect([pages.link(space, id, 1, 1), pages.link(space, id, 1, 2), pages.link(space, id, 1, 0), pages.link(space, id, 9, 1)]).toEqual(["http://example.org/prices", undefined, undefined, undefined]);

    vi.setSystemTime(new Date("2026-12-22T11:01:00Z"));
    expect(await opened(pages, space, id, "http://example.org/")).toMatchObject({ number: 2, state: "read" });
    expect(web.requests).toHaveLength(2);
    expect(pages.text(space, id, 1).text).toBe(text);
    expect(pages.text(space, id, 2).text).toContain("[Prices](/web/2/1)");
    // By its number it stays what it was, however old.
    expect(await opened(pages, space, id, 1)).toEqual(first);
    expect(web.requests).toHaveLength(2);
    expect(pages.list(space, id).map(({ number }) => number)).toEqual([1, 2]);
  });

  it("is asked for once when it is opened twice at the same time", async () => {
    const { web, space, pages, id } = await online();
    web.site("example.org", () => ({ ...page("Timetable"), delayMs: 100 }));
    const both = await Promise.all([opened(pages, space, id, "http://example.org/"), opened(pages, space, id, "http://example.org")]);
    expect(both.map(({ number }) => number)).toEqual([1, 1]);
    expect(web.requests).toHaveLength(1);
  });

  it("is never inside a private network, also when the administrator listed the address for the model", async () => {
    const { web, server, ada, space, pages, id } = await online();
    await ada.confirmed("server.updateSettings", { allowedPrivate: ["127.0.0.1", "192.168.1.20", `127.0.0.1:${server.modelPort}`] });
    web.site("trap.example", () => page("Trap"), ["127.0.0.1"]);
    web.site("home.example", () => page("Trap"), ["192.168.1.20"]);
    const problem = "This address is inside a private network and is never opened.";
    for (const address of ["http://192.168.1.20/", "http://127.0.0.1/", "http://trap.example/", "http://home.example/"]) expect(await opened(pages, space, id, address), address).toMatchObject({ state: "failed", problem });
    expect(web.requests).toEqual([]);
    server.model.script = () => ({ text: "Still here." });
    expect((await ada.say(id, "hello")).events.at(-1)).toMatchObject({ body: { text: "Still here." } });
  });

  it("that cannot be read keeps its number and says why, and can be tried again", async () => {
    const { web, ada, space, pages, id } = await online();
    let status = 500;
    web.site("example.org", () => ({ ...page("Timetable"), status }));
    expect(await opened(pages, space, id, "http://example.org/")).toMatchObject({ number: 1, state: "failed", problem: "example.org answered with an error (500).", characters: 0, site: "example.org" });
    await expect(ada.call("web.pageText", { conversationId: id, number: 1 })).rejects.toThrow("example.org answered with an error (500).");
    status = 200;
    expect(await opened(pages, space, id, "http://example.org/")).toMatchObject({ number: 1, state: "read", problem: "", title: "Timetable" });
  });

  it("takes no number when the address cannot be one, and none when the reply was stopped", async () => {
    const { web, space, pages, id } = await online();
    web.site("example.org", () => ({ ...page("Timetable"), delayMs: 300 }));
    for (const address of ["ftp://example.org/", "http://ada:pw@example.org/", "http://example.org:8080/"]) await expect(opened(pages, space, id, address), address).rejects.toMatchObject({ code: "invalid" });
    await expect(opened(pages, space, id, 7)).rejects.toMatchObject({ code: "not-found" });
    await expect(opened(pages, space, id, "http://example.org/", { signal: AbortSignal.abort() })).rejects.toMatchObject({ name: "AbortError" });
    expect(web.requests).toEqual([]);
    const stop = new AbortController();
    const under = opened(pages, space, id, "http://example.org/", { signal: stop.signal });
    await expect.poll(() => web.requests.length).toBe(1);
    stop.abort();
    await expect(under).rejects.toMatchObject({ name: "AbortError" });
    expect(pages.list(space, id)).toEqual([]);
    expect(await opened(pages, space, id, "http://example.org/", { ms: 50 })).toMatchObject({ number: 1, state: "failed", problem: "example.org did not answer in time." });
  });

  it("is not followed to another host when only the same one is wanted, and then nothing is kept", async () => {
    const { web, space, pages, id } = await online();
    web.site("example.org", (path) => (path === "/away" ? { status: 302, headers: { location: "http://other.example/x" } } : { status: 301, headers: { location: "http://www.example.org/" } }));
    web.site("www.example.org", () => page("Timetable"));
    web.site("other.example", () => page("Other"));
    expect(await openAny(pages, space, id, "http://example.org/away", { redirects: "same-host" })).toEqual({ leadsTo: "http://other.example/x" });
    expect(pages.list(space, id)).toEqual([]);
    expect(web.requests.map(({ host }) => host)).toEqual(["example.org"]);
    expect(await opened(pages, space, id, "http://example.org/", { redirects: "same-host" })).toMatchObject({ number: 1, state: "read", address: "http://example.org/", site: "example.org" });
    expect(await opened(pages, space, id, "http://example.org/away")).toMatchObject({ number: 2, state: "read", site: "other.example" });
  });

  it("is asked about in robots.txt unless the person typed it", async () => {
    const { web, space, pages, id } = await online();
    web.site("example.org", (path) => (path === "/robots.txt" ? { body: "User-agent: *\nDisallow: /" } : page("Timetable")));
    expect(await opened(pages, space, id, "http://example.org/a", { typed: false })).toMatchObject({ state: "failed", problem: "example.org does not want to be read by programs." });
    expect(await opened(pages, space, id, "http://example.org/a")).toMatchObject({ number: 1, state: "read" });
    expect(web.requests.map(({ path }) => path)).toEqual(["/robots.txt", "/a"]);
  });

  it("is saved without characters nobody can see, also a text and a document", async () => {
    const { web, space, pages, id } = await online();
    const hidden = "ferry\u200b ti\u{e0041}mes";
    const docx = Buffer.from(zipSync({ "word/document.xml": strToU8(`<w:document><w:p><w:r><w:t>${hidden}</w:t></w:r></w:p><w:p><w:r><w:t>${"long ".repeat(600)}</w:t></w:r></w:p></w:document>`) }));
    web.site("example.org", (path) => (path === "/a.txt" ? { headers: { "content-type": "text/plain; charset=utf-8" }, body: hidden } : { headers: { "content-type": "application/vnd.openxmlformats-officedocument.wordprocessingml.document" }, body: docx }));
    web.site("pdf.example", () => ({ headers: { "content-type": "application/pdf" }, body: pdf("BT /F1 12 Tf 50 700 Td (The fer~ry got its bell in 1911.) Tj ET") }));
    await opened(pages, space, id, "http://example.org/a.txt");
    expect(pages.text(space, id, 1).text).toBe("ferry times");
    expect(await opened(pages, space, id, "http://example.org/b.docx")).toMatchObject({ state: "read", title: "example.org" });
    const lines = pages.text(space, id, 2).text.split("\n");
    expect(lines[0]).toBe("ferry times");
    expect(Math.max(...lines.map((line) => line.length))).toBeLessThanOrEqual(1000);
    await opened(pages, space, id, "http://pdf.example/");
    expect(pages.text(space, id, 3).text).toContain("The ferry got its bell in 1911.");
    web.site("broken.example", () => ({ headers: { "content-type": "application/pdf" }, body: "no document" }));
    expect(await opened(pages, space, id, "http://broken.example/")).toMatchObject({ state: "failed", problem: "This page could not be read." });
  });

  it("needs room on the disk", async () => {
    const { web, space, services, pages, id } = await online();
    web.site("example.org", () => page("Timetable"));
    vi.spyOn(services.disk, "ensureRoom").mockRejectedValueOnce(new UserError("refused", "Your data takes too much."));
    expect(await opened(pages, space, id, "http://example.org/")).toMatchObject({ state: "failed", problem: "Your data takes too much." });
    expect(existsSync(join(space.conversationFolder(id), "web/1.md"))).toBe(false);
  });

  it("leaves nothing behind when its conversation is deleted meanwhile, or afterwards", async () => {
    const { web, ada, space, pages, id } = await online();
    web.site("example.org", () => ({ ...page("Timetable"), delayMs: 200 }));
    const second = await chat(ada);
    await opened(pages, space, second, "http://example.org/");
    const under = opened(pages, space, id, "http://example.org/");
    await expect.poll(() => web.requests.length).toBe(2);
    for (const each of [id, second]) await ada.call("conversations.delete", { id: each });
    await expect(under).rejects.toMatchObject({ code: "not-found" });
    for (const each of [id, second]) expect(existsSync(space.conversationFolder(each))).toBe(false);
    expect(space.db.all("SELECT * FROM web_pages")).toEqual([]);
  });
});

describe("many pages at once", () => {
  it("are at most four for a person and two for a host, and the others wait inside their time", async () => {
    const { web, space, pages, id } = await online();
    const open = new Map<string, number>(), most = { all: 0, host: 0 };
    const count = (host: string, change: number) => {
      open.set(host, (open.get(host) ?? 0) + change);
      most.all = Math.max(most.all, [...open.values()].reduce((sum, each) => sum + each, 0));
      most.host = Math.max(most.host, ...open.values());
    };
    const hosts = ["a.example", "b.example", "c.example"];
    for (const host of hosts) web.site(host, (path) => {
      if (path === "/robots.txt") return { status: 404 };
      count(host, 1);
      setTimeout(() => count(host, -1), 290);
      return { ...page(`${host}${path}`), delayMs: 300 };
    });
    const addresses = Array.from({ length: 10 }, (_, index) => `http://${hosts[index % 3]}/${index}`);
    const all = await Promise.all(addresses.map((address) => opened(pages, space, id, address, { typed: false })));
    expect(all.map(({ state, problem }) => `${state} ${problem}`)).toEqual(Array(10).fill("read "));
    expect(all.map(({ number }) => number).sort((a, b) => a - b)).toEqual(Array.from({ length: 10 }, (_, index) => index + 1));
    expect(most).toEqual({ all: 4, host: 2 });
  });

  it("are at most twelve for the server, however many people ask", async () => {
    const { web, server, ada, services, space, pages, id } = await online();
    const people = [{ space, id }];
    for (const name of ["bob", "eve", "dan"]) {
      const client = await member(server, ada, name);
      people.push({ space: services.spaces.get((await client.call("server.info", {})).user.id), id: await chat(client) });
    }
    let now = 0, most = 0;
    for (let index = 0; index < 16; index++) web.site(`s${index}.example`, () => {
      most = Math.max(most, ++now);
      setTimeout(() => now--, 990);
      return { ...page("Timetable"), delayMs: 1000 };
    });
    const all = await Promise.all(people.flatMap((person, at) => [0, 1, 2, 3].map((index) => opened(pages, person.space, person.id, `http://s${at * 4 + index}.example/`))));
    expect(all.map(({ state }) => state)).toEqual(Array(16).fill("read"));
    expect(most).toBe(12);
  }, 30_000);

  it("do not wait for longer than they have, and give their places back", async () => {
    const { web, space, pages, id } = await online();
    web.site("slow.example", () => ({ ...page("Slow"), delayMs: 600 }));
    web.site("example.org", () => page("Timetable"));
    const slow = ["a", "b"].map((path) => opened(pages, space, id, `http://slow.example/${path}`));
    await expect.poll(() => web.requests.length).toBe(2);
    expect(await opened(pages, space, id, "http://slow.example/c", { ms: 100 })).toMatchObject({ problem: "slow.example did not answer in time." });
    await Promise.all(slow);
    expect(web.requests).toHaveLength(2);
    for (let index = 0; index < 5; index++) expect(await opened(pages, space, id, `http://example.org/${index}`)).toMatchObject({ state: "read" });
  });
});

describe("results of a search", () => {
  it("that research chose count as its pages from then on, also when a chat had found them before", async () => {
    const { space, pages, id } = await online();
    pages.found(space, id, [result("https://one.example/")], true, "search");
    expect(pages.found(space, id, [result("https://one.example/")], true, "research")[0]).toMatchObject({ number: 1, from: "research" });
    expect(pages.found(space, id, [result("https://one.example/")], true, "search")[0]).toMatchObject({ number: 1, from: "research" });
  });
  it("get a number each, and one that is known keeps its own", async () => {
    vi.useFakeTimers({ toFake: ["Date"], now: new Date("2026-12-22T10:00:00Z") });
    const { web, space, pages, id } = await online();
    web.site("two.example", () => page("From the page itself"));
    const found = pages.found(space, id, [result("https://one.example/"), result("http://two.example/a"), result("https://one.example")], true, "search");
    expect(found.map(({ number, state, title }) => [number, state, title])).toEqual([[1, "found", "A zanzibar title"], [2, "found", "A zanzibar title"], [1, "found", "A zanzibar title"]]);
    expect(rows(space, id)[1]).toMatchObject({ snippet: "a zanzibar snippet", date: "2026-11-02", origin: "search" });
    expect(await opened(pages, space, id, 2)).toMatchObject({ number: 2, state: "read", title: "From the page itself", date: "2026-11-02", from: "search" });
    expect(pages.found(space, id, [result("http://two.example/a")], true, "search")[0]).toMatchObject({ number: 2, state: "read" });
    expect(() => pages.text(space, id, 1)).toThrow("This page was only found, not read.");
    vi.setSystemTime(new Date("2026-12-22T11:01:00Z"));
    expect(pages.found(space, id, [result("http://two.example/a")], true, "search")[0]).toMatchObject({ number: 3, state: "found" });
  });

  it("of a service that forbids it are stored nowhere, and are forgotten after a day", async () => {
    vi.useFakeTimers({ toFake: ["Date"], now: new Date("2026-12-22T10:00:00Z") });
    const { web, space, pages, id } = await online();
    web.site("zanzibar.example", (path) => (path === "/broken" ? { status: 500 } : page("Read at last")));
    const given = [result("http://zanzibar.example/broken"), result("http://zanzibar.example/good"), result("http://zanzibar.example/never")];
    expect(pages.found(space, id, given, false, "search").map(({ number, address }) => [number, address])).toEqual(given.map(({ address }, index) => [index + 1, address]));
    const stored = () => JSON.stringify(rows(space, id));
    expect(stored()).not.toContain("zanzibar");
    expect(rows(space, id)[0]).toMatchObject({ address: "", final_address: "", title: "", snippet: "", date: null, links: "[]" });
    expect(await opened(pages, space, id, 1, { typed: false })).toMatchObject({ number: 1, state: "failed", problem: "zanzibar.example answered with an error (500)." });
    expect(rows(space, id)[0]).toMatchObject({ address: "", final_address: "", title: "", snippet: "", state: "failed" });
    // Asked for by its address much later it has another number, and is still not stored.
    vi.setSystemTime(new Date("2026-12-22T12:00:00Z"));
    expect(await opened(pages, space, id, { address: "http://zanzibar.example/broken", from: "search" })).toMatchObject({ number: 4, state: "failed" });
    expect(rows(space, id)[3]).toMatchObject({ address: "", final_address: "", title: "", state: "failed" });
    expect(await opened(pages, space, id, 2)).toMatchObject({ number: 2, state: "read", title: "Read at last", address: "http://zanzibar.example/good" });
    expect(rows(space, id)[1]).toMatchObject({ address: "http://zanzibar.example/good", snippet: "", date: null });
    vi.setSystemTime(new Date("2026-12-23T10:00:01Z"));
    for (const number of [1, 3]) await expect(opened(pages, space, id, number), String(number)).rejects.toThrow(forgotten);
    expect(pages.list(space, id)[2]).toMatchObject({ number: 3, address: "", site: "", title: "", state: "found", problem: forgotten });
    expect(() => pages.text(space, id, 3)).toThrow(forgotten);
  });

  it("of such a service are not known after a restart", async () => {
    const server = await startTestServer({ web: new FakeWeb() });
    const ada = await server.administrator(), id = await chat(ada);
    const space = server.core.services.spaces.get((await ada.call("server.info", {})).user.id), { pages } = webOf(server.core.services);
    pages.found(space, id, [result("http://one.example/")], false, "search");
    await server.stop();
    const again = await startTestServer({ dir: server.dir, web: new FakeWeb() });
    try {
      const { services } = again.core, known = webOf(services).pages, hers = services.spaces.get(space.id);
      await expect(opened(known, hers, id, 1)).rejects.toThrow(forgotten);
      expect(known.list(hers, id)).toMatchObject([{ number: 1, address: "", title: "" }]);
    } finally { await again.stop(); }
  });

  it("stop at 500 for one conversation", async () => {
    const { web, space, pages, id } = await online();
    const many = (from: number, count: number) => Array.from({ length: count }, (_, index) => result(`https://example.org/${from + index}`));
    expect(pages.found(space, id, many(0, 498), true, "research").at(-1)).toMatchObject({ number: 498, from: "research" });
    expect(pages.found(space, id, many(498, 5), true, "search").map(({ number }) => number)).toEqual([499, 500]);
    const full = "This conversation has reached 500 web pages. Start a new one to go on.";
    expect(() => pages.found(space, id, many(600, 1), true, "search")).toThrow(full);
    await expect(opened(pages, space, id, "http://new.example/")).rejects.toThrow(full);
    expect(web.lookups()).toEqual([]);
    expect(pages.found(space, id, many(3, 1), true, "search")[0]?.number).toBe(4);
  }, 30_000);
});

describe("the pages of a conversation", () => {
  it("go along with a copy of it, which then has pages of its own", async () => {
    const { web, ada, space, pages, id } = await online();
    web.site("example.org", (path) => page(`Page ${path}`, '<p><a href="/next">On</a></p>'));
    await opened(pages, space, id, "http://example.org/a");
    pages.found(space, id, [result("https://one.example/")], true, "search");
    const { id: fork } = await ada.call("conversations.fork", { id });
    expect(pages.list(space, fork)).toEqual(pages.list(space, id));
    expect(pages.text(space, fork, 1)).toEqual(pages.text(space, id, 1));
    expect(pages.link(space, fork, 1, 1)).toBe("http://example.org/next");
    expect(await opened(pages, space, fork, "http://example.org/b")).toMatchObject({ number: 3 });
    expect(pages.list(space, id)).toHaveLength(2);
    expect(existsSync(join(space.conversationFolder(id), "web/3.md"))).toBe(false);
    await ada.call("conversations.delete", { id });
    expect(pages.text(space, fork, 1).text).toContain("[On](/web/1/1)");
  });

  it("are shared with the helpers that work for it", async () => {
    const { web, space, pages, id } = await online();
    web.site("example.org", () => page("Timetable"));
    const helper = helperOf(space, helperOf(space, id));
    expect(await opened(pages, space, helper, "http://example.org/")).toMatchObject({ number: 1 });
    expect(await opened(pages, space, id, "http://example.org/")).toMatchObject({ number: 1 });
    expect(pages.list(space, helper)).toEqual(pages.list(space, id));
    expect(rows(space, helper)).toEqual([]);
    expect(web.requests).toHaveLength(1);
  });

  it("can be reached by nobody else", async () => {
    const { web, server, ada, services, space, pages, id } = await online();
    web.site("example.org", () => page("Timetable"));
    await opened(pages, space, id, "http://example.org/");
    const bob = await member(server, ada);
    const his = services.spaces.get((await bob.call("server.info", {})).user.id);
    await expect(bob.call("web.pages", { conversationId: id })).rejects.toMatchObject({ code: "not-found" });
    await expect(bob.call("web.pageText", { conversationId: id, number: 1 })).rejects.toMatchObject({ code: "not-found" });
    for (const attempt of [() => pages.list(his, id), () => pages.text(his, id, 1), () => pages.link(his, id, 1, 1), () => pages.found(his, id, [], true, "search")]) expect(attempt).toThrow("no longer exists");
    await expect(opened(pages, his, id, 1)).rejects.toMatchObject({ code: "not-found" });
    // Nothing that one person read answers another.
    const own = await chat(bob);
    expect(await opened(pages, his, own, "http://example.org/")).toMatchObject({ number: 1 });
    expect(web.requests).toHaveLength(2);
  });

  it("of an incognito chat are in no table of the person, and go with it", async () => {
    const { web, server, ada, space, pages } = await online();
    web.site("example.org", () => page("Zanzibar"));
    const id = await chat(ada, { incognito: true });
    await opened(pages, space, id, "http://example.org/");
    const folder = space.conversationFolder(id);
    expect(existsSync(join(folder, "web/1.md"))).toBe(true);
    expect((await ada.call("web.pages", { conversationId: id })).map(({ title }) => title)).toEqual(["Zanzibar"]);
    expect(space.db.all("SELECT * FROM web_pages")).toEqual([]);
    expect(readdirSync(space.folder, { recursive: true }).filter((name) => /web/.test(String(name)))).toEqual([]);
    await ada.call("conversations.delete", { id });
    expect(existsSync(folder)).toBe(false);
    await expect(ada.call("web.pages", { conversationId: id })).rejects.toMatchObject({ code: "not-found" });
    expect(server.log.join("\n")).not.toContain("Zanzibar");
  });
});

/** One page in Helvetica. Its text says that the sign ~ is a letter nobody can see. */
function pdf(content: string): Buffer {
  const letters = "begincmap\n1 begincodespacerange\n<00> <FF>\nendcodespacerange\n1 beginbfchar\n<7E> <3164>\nendbfchar\nendcmap";
  const objects = [
    "<< /Type /Catalog /Pages 2 0 R >>", "<< /Type /Pages /Kids [3 0 R] /Count 1 >>", "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 600 800] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>",
    `<< /Length ${content.length} >>\nstream\n${content}\nendstream`, "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding /ToUnicode 6 0 R >>",
    `<< /Length ${letters.length} >>\nstream\n${letters}\nendstream`,
  ];
  let file = "%PDF-1.7\n";
  const places = objects.map((object, index) => { const at = file.length; file += `${index + 1} 0 obj\n${object}\nendobj\n`; return `${String(at).padStart(10, "0")} 00000 n \n`; });
  return Buffer.from(`${file}xref\n0 7\n0000000000 65535 f \n${places.join("")}trailer\n<< /Size 7 /Root 1 0 R >>\nstartxref\n${file.length}\n%%EOF`, "latin1");
}

import { afterEach, describe, expect, it, vi } from "vitest";
import { featureModules } from "../../../packages/core/src/features.ts";
import { limitedFetch, type SearchAdapter, type SearchInput } from "../../../packages/core/src/online/search/adapter.ts";
import { rootOf } from "../../../packages/core/src/online/root.ts";
import { type Web, webOf } from "../../../packages/core/src/online/web.ts";
import type { Services } from "../../../packages/core/src/server/services.ts";
import type { MethodName, Params, Result } from "../../../packages/protocol/src/index.ts";
import { chat, member, start } from "../../fixtures/assistant.ts";
import type { TestClient } from "../../fixtures/client.ts";
import { FakeWeb } from "../../fixtures/fake-web.ts";

const secret = "tvly-zanzibar-0123456789";
const never = new AbortController().signal;
/** A service made for these tests. It answers each search with one page, and remembers what it was asked. */
function pretended(id: SearchAdapter["id"], change: Partial<SearchAdapter> = {}) {
  const asked: SearchInput[] = [];
  const adapter: SearchAdapter = {
    id, keeps: true, host: ({ address, language }) => (address ? new URL(address).host : `${language}.wikipedia.org:443`),
    search: async (input) => { asked.push(input); return [{ address: "https://example.org/", title: input.query, snippet: "", date: null }]; }, ...change,
  };
  return { adapter, asked };
}
async function withWeb(...adapters: SearchAdapter[]) {
  const { server, ada } = await start();
  const { services } = server.core;
  const web = webOf(services);
  web.adapters = adapters;
  const space = services.spaces.get((await ada.call("server.info", {})).user.id);
  return { server, ada, services, web, space };
}
type Change = Params<"web.saveSettings">;
const save = (client: TestClient, change: Change) => client.confirmed("web.saveSettings", change);
/** What a download made with a ticket holds. */
const download = async <M extends MethodName>(client: TestClient, answer: Result<M>) => (await client.http("GET", `/api/download/${(answer as { ticket: string }).ticket}`)).body;
const seen = (services: Services) => services.db.all("SELECT user_id, day, searches FROM web_use ORDER BY day, user_id").map((row) => [row.user_id, row.day, Number(row.searches)]);

afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); });

describe("the settings of the web", () => {
  it("are off on a new server, and only an administrator sees them", async () => {
    const { server, ada, services } = await withWeb();
    expect(await ada.call("web.settings", {})).toEqual({
      pages: false, provider: "none", address: "", hasKey: false, usedThisMonth: 0, country: "", language: "en", searchesPerMonth: 1000, searchesPerPersonPerDay: 200, blockedSites: [],
    });
    expect(services.network.current().hosts).toMatchObject({ search: [], web: [] });
    const bob = await member(server, ada);
    for (const method of ["web.settings", "web.saveSettings", "web.test"]) await expect(bob.raw(method, {}, { password: bob.password }), method).rejects.toMatchObject({ code: "refused" });
    expect(await bob.call("web.status", {})).toMatchObject({ pages: false, provider: "none" });
    // It is known to this version, and off.
    expect([services.features.has("web"), services.network.current().hosts.web]).toEqual([true, []]);
  });

  it("change only with the password, and everyone is told that they changed", async () => {
    const { server, ada, services } = await withWeb(pretended("wikipedia").adapter);
    const bob = await member(server, ada);
    await expect(ada.call("web.saveSettings", { provider: "wikipedia" })).rejects.toMatchObject({ code: "password-required" });
    expect((await ada.call("web.settings", {})).provider).toBe("none");
    expect(await save(ada, { provider: "wikipedia" })).toMatchObject({ pages: true, provider: "wikipedia" });
    expect(services.network.current().hosts).toMatchObject({ search: ["en.wikipedia.org:443"], web: ["*"] });
    await expect.poll(() => bob.events.some((event) => event.type === "web.changed")).toBe(true);
    expect(await save(ada, { language: "de" })).toMatchObject({ provider: "wikipedia", language: "de" });
    expect(services.network.current().hosts.search).toEqual(["de.wikipedia.org:443"]);
    expect(await save(ada, { provider: "none", pages: false })).toMatchObject({ pages: false, provider: "none" });
    expect(services.network.current().hosts).toMatchObject({ search: [], web: [] });
    expect(await save(ada, { pages: true })).toMatchObject({ pages: true, provider: "none" });
    expect(services.network.current().hosts).toMatchObject({ search: [], web: ["*"] });
    const audit = (await ada.call("server.audit", {})).filter((entry) => entry.action === "changed the web settings").map((entry) => entry.detail).reverse();
    expect(audit).toEqual(["Search too, Wikipedia", "Search too, Wikipedia", "Off", "Open pages people name"]);
  });

  it("never leave pages on without saying so when they are switched off alone", async () => {
    const { ada } = await withWeb();
    await save(ada, { provider: "wikipedia" });
    await expect(save(ada, { pages: false })).rejects.toMatchObject({ code: "invalid" });
    expect(await save(ada, { provider: "tavily", pages: false })).toMatchObject({ pages: true });
  });

  it("take a private address for SearXNG only when it is ticked, and write that down", async () => {
    const { ada, services } = await withWeb(pretended("searxng").adapter);
    await expect(save(ada, { provider: "searxng" })).rejects.toMatchObject({ code: "invalid" });
    const address = "http://192.168.1.30:8888/";
    await expect(save(ada, { provider: "searxng", address })).rejects.toThrow('192.168.1.30 is a private address. Tick "allow this private address" to let the server reach it.');
    expect((await ada.call("web.settings", {})).provider).toBe("none");
    expect(services.settings().allowedPrivate).not.toContain("192.168.1.30:8888");
    expect(await save(ada, { provider: "searxng", address, allowPrivate: true })).toMatchObject({ provider: "searxng", address: "http://192.168.1.30:8888" });
    expect(services.settings().allowedPrivate).toContain("192.168.1.30:8888");
    expect(services.network.current()).toMatchObject({ hosts: { search: ["192.168.1.30:8888"] }, allowedPrivate: expect.arrayContaining(["192.168.1.30:8888"]) });
    // Listed now, so nothing has to be ticked again.
    await save(ada, { country: "de" });
    await expect(save(ada, { address: "http://ada:pw@search.home" })).rejects.toMatchObject({ code: "invalid" });
    expect((await ada.call("server.audit", {})).filter((entry) => entry.detail === "192.168.1.30:8888").map((entry) => entry.action)).toEqual(["allowed a private address"]);
  });

  it("keep the names of blocked sites, however they are written, and refuse what is no site", async () => {
    const { ada } = await withWeb();
    expect((await save(ada, { blockedSites: ["Example.org", "https://news.example.com/today?x=1", " *.ads.example ", "", "example.org", "bücher.example"] })).blockedSites)
      .toEqual(["example.org", "news.example.com", "ads.example", "xn--bcher-kva.example"]);
    // A star elsewhere would block nothing, and nobody would notice.
    for (const entry of ["not a site", "*", "ads.*"]) await expect(save(ada, { blockedSites: [entry] }), entry).rejects.toMatchObject({ code: "invalid" });
  });
});

describe("the key of a search service", () => {
  it("is in no answer, log, diagnostics or export, and goes with its service", async () => {
    const { adapter, asked } = pretended("tavily", { search: async (input) => { asked.push(input); throw new Error(`refused ${input.key}`); } });
    const { server, ada, services, web, space } = await withWeb(adapter, pretended("brave").adapter);
    const stored = () => services.secrets.get("server", "web-search");
    const saved = await save(ada, { provider: "tavily", key: ` ${secret} ` });
    expect(saved.hasKey).toBe(true);
    expect(stored()).toBe(secret);
    const conversation = await chat(ada);
    const tested = await ada.call("web.test", {});
    const problem = await web.search(space, conversation, "words", never).catch((error: Error) => error.message);
    expect(asked.map((input) => input.key)).toEqual([secret, secret]);
    expect(tested.ok).toBe(false);
    const bad = await save(ada, { key: `${secret}\nX-Other: 1` }).catch((error: Error) => error.message);
    expect(bad).toMatch(/line break/);
    const everything = JSON.stringify([
      saved, tested, problem, bad, await ada.call("web.settings", {}), await ada.call("web.status", {}), await ada.call("server.audit", {}), await ada.call("server.settings", {}), server.log, ada.events,
      await download(ada, await ada.confirmed("server.diagnostics", {})), await download(ada, await ada.confirmed("account.export", {})), services.db.all("SELECT * FROM settings"),
    ]);
    expect(everything).not.toContain("zanzibar");

    // Other settings leave it alone.
    expect((await save(ada, { country: "de" })).hasKey).toBe(true);
    expect((await save(ada, { provider: "brave" })).hasKey).toBe(false);
    expect(stored()).toBeUndefined();
    expect((await save(ada, { provider: "tavily", key: secret })).hasKey).toBe(true);
    expect((await save(ada, { key: "" })).hasKey).toBe(false);
    await save(ada, { key: secret });
    expect(await save(ada, { provider: "none", key: secret })).toMatchObject({ hasKey: false });
    expect(stored()).toBeUndefined();
  });
});

describe("a search", () => {
  it("counts before it is sent, so many at once cannot pass the month's limit", async () => {
    vi.useFakeTimers({ toFake: ["Date"], now: new Date("2026-12-22T10:00:00Z") });
    const { adapter, asked } = pretended("wikipedia");
    const { ada, web, space } = await withWeb(adapter);
    await save(ada, { provider: "wikipedia", searchesPerMonth: 10 });
    const id = await chat(ada);
    const outcomes = await Promise.allSettled(Array.from({ length: 12 }, (_, i) => web.search(space, id, `words ${i}`, never)));
    expect(asked).toHaveLength(10);
    expect(outcomes.filter((outcome) => outcome.status === "rejected").map((outcome) => (outcome.reason as Error).message))
      .toEqual(Array(2).fill("This server's 10 searches for December are used up. The administrator can raise the limit."));
    expect(asked[0]).toEqual({ query: "words 0", count: 10, country: "", language: "en", key: "", address: "", version: expect.any(String) });
    expect((await ada.call("web.settings", {})).usedThisMonth).toBe(10);
    // The session of the browser has ended by then, so the server is asked directly.
    vi.setSystemTime(new Date("2027-01-01T00:00:01Z"));
    expect(web.described().usedThisMonth).toBe(0);
    await web.search(space, id, "a new month", never);
    expect(asked).toHaveLength(11);
  });

  it("stops at a person's limit for the day, which another person does not feel", async () => {
    vi.useFakeTimers({ toFake: ["Date"], now: new Date("2026-12-22T23:59:00Z") });
    const { adapter, asked } = pretended("wikipedia", { search: async (input) => { asked.push(input); throw new SyntaxError("no JSON"); } });
    const { server, ada, web, space, services } = await withWeb(adapter);
    await save(ada, { provider: "wikipedia", searchesPerPersonPerDay: 2 });
    const id = await chat(ada);
    // One that fails was sent as well.
    for (const words of ["a", "b"]) await expect(web.search(space, id, words, never)).rejects.toThrow("Wikipedia gave an answer that cannot be used.");
    await expect(web.search(space, id, "c", never)).rejects.toThrow("Your 2 searches for today are used up. They start again at midnight UTC.");
    expect(asked).toHaveLength(2);
    const bob = await member(server, ada);
    const his = services.spaces.get((await bob.call("server.info", {})).user.id);
    await expect(web.search(his, await chat(bob), "c", never)).rejects.toThrow("cannot be used");
    vi.setSystemTime(new Date("2026-12-23T00:00:01Z"));
    await expect(web.search(space, id, "c", never)).rejects.toThrow("cannot be used");
    expect(asked).toHaveLength(4);
  });

  it("with the same words in the same conversation is answered from memory for ten minutes", async () => {
    vi.useFakeTimers({ toFake: ["Date"], now: new Date("2026-12-22T10:00:00Z") });
    const { adapter, asked } = pretended("wikipedia");
    const { ada, web, space } = await withWeb(adapter);
    await save(ada, { provider: "wikipedia" });
    const id = await chat(ada);
    const [first, second] = await Promise.all([web.search(space, id, "Ferry  Times", never), web.search(space, id, "ferry times", never)]);
    expect(first).toEqual({ service: "Wikipedia", keeps: true, results: [{ address: "https://example.org/", title: "Ferry Times", snippet: "", date: null }] });
    expect(second).toEqual(first);
    expect(asked).toHaveLength(1);
    expect((await ada.call("web.settings", {})).usedThisMonth).toBe(1);
    await web.search(space, await chat(ada), "ferry times", never);
    expect(asked).toHaveLength(2);
    // Another service or language would find something else.
    await save(ada, { language: "de" });
    await web.search(space, id, "ferry times", never);
    expect(asked).toHaveLength(3);
    vi.setSystemTime(new Date("2026-12-22T10:10:01Z"));
    await web.search(space, id, "ferry times", never);
    expect(asked).toHaveLength(4);
  });

  it("is sent without characters nobody can see, and with 1 to 300 of the others", async () => {
    const { adapter, asked } = pretended("wikipedia");
    const { ada, web, space } = await withWeb(adapter);
    await save(ada, { provider: "wikipedia" });
    const id = await chat(ada);
    await web.search(space, id, " fer\u200bry\u{e0041}\u{e0042}\n\t times ", never);
    await web.search(space, id, "ferry\fport\u0000times", never);
    expect(asked.map((input) => input.query)).toEqual(["ferry times", "ferry port times"]);
    await expect(web.search(space, id, "\u200b \n", never)).rejects.toMatchObject({ code: "invalid" });
    await expect(web.search(space, id, "x".repeat(301), never)).rejects.toThrow("Use at most 300 characters.");
    await web.search(space, id, `${"x".repeat(300)}\u200b`, never);
    expect(asked).toHaveLength(3);
    expect((await ada.call("web.settings", {})).usedThisMonth).toBe(3);
  });

  it("needs a conversation of the person's own", async () => {
    const { adapter, asked } = pretended("wikipedia");
    const { server, ada, web, services } = await withWeb(adapter);
    await save(ada, { provider: "wikipedia" });
    const bob = await member(server, ada);
    const his = services.spaces.get((await bob.call("server.info", {})).user.id);
    const id = await chat(ada);
    await expect(web.search(his, id, "words", never)).rejects.toMatchObject({ code: "not-found" });
    expect(asked).toEqual([]);
  });

  it("has ten seconds, and can be given up before that", async () => {
    const { adapter } = pretended("wikipedia", { search: () => new Promise(() => undefined) });
    const { ada, web, space } = await withWeb(adapter);
    await save(ada, { provider: "wikipedia" });
    const id = await chat(ada);
    const stop = new AbortController();
    const given = web.search(space, id, "given up", stop.signal);
    stop.abort();
    await expect(given).rejects.toMatchObject({ name: "AbortError" });
    const timeout = vi.spyOn(AbortSignal, "timeout").mockReturnValueOnce(AbortSignal.abort(new DOMException("Late", "TimeoutError")));
    await expect(web.search(space, id, "slow", never)).rejects.toThrow("No answer from en.wikipedia.org within 10 seconds.");
    expect(timeout).toHaveBeenCalledWith(10_000);
  });

  it("is neither sent nor counted when the reply was stopped before", async () => {
    const { adapter, asked } = pretended("wikipedia");
    const { ada, web, space } = await withWeb(adapter);
    await save(ada, { provider: "wikipedia" });
    await expect(web.search(space, await chat(ada), "words", AbortSignal.abort())).rejects.toMatchObject({ name: "AbortError" });
    expect(asked).toEqual([]);
    expect((await ada.call("web.settings", {})).usedThisMonth).toBe(0);
  });

  it("is refused in offline mode, without being counted", async () => {
    const { adapter, asked } = pretended("wikipedia");
    const { ada, web, space } = await withWeb(adapter);
    await save(ada, { provider: "wikipedia" });
    await ada.confirmed("server.updateSettings", { offline: true });
    const problem = "The server's offline mode is on.";
    await expect(web.search(space, await chat(ada), "words", never)).rejects.toThrow(problem);
    expect(await ada.call("web.test", {})).toMatchObject({ ok: false, problem });
    expect(asked).toEqual([]);
    expect((await ada.call("web.settings", {})).usedThisMonth).toBe(0);
  });

  it("reaches the chosen service and no other host, and reads at most 2 MB of its answer", async () => {
    const site = new FakeWeb();
    let body = "[]";
    site.site("search.example", () => ({ headers: { "content-type": "application/json" }, body }));
    site.site("other.example", () => ({ body: "[]" }));
    let host = "search.example";
    const { adapter } = pretended("searxng", {
      host: ({ address }) => `${new URL(address).hostname}:80`,
      search: async (_input, fetch, signal) => (await (await fetch(`http://${host}/search`, { signal })).json()) as [],
    });
    const { server, ada } = await start({ web: site });
    webOf(server.core.services).adapters = [adapter];
    await save(ada, { provider: "searxng", address: "http://search.example" });
    expect(await ada.call("web.test", {})).toMatchObject({ ok: true, results: 0, problem: "" });
    body = JSON.stringify(["x".repeat(2 * 1024 * 1024)]);
    expect(await ada.call("web.test", {})).toMatchObject({ ok: false, problem: "SearXNG gave an answer that cannot be used." });
    host = "other.example";
    expect(await ada.call("web.test", {})).toMatchObject({ ok: false, problem: "search.example cannot be reached." });
    expect(site.requests.map((request) => request.host)).toEqual(["search.example", "search.example"]);
    // A public name that leads into the home network is not opened either.
    host = "trap.example";
    site.site(host, () => ({ body: "[]" }), ["192.168.1.30"]);
    await save(ada, { address: `http://${host}` });
    expect((await ada.call("web.test", {})).problem).toMatch(/^trap\.example is a private address/);
    expect(site.requests).toHaveLength(2);
  });

  it("gives no result on a blocked site or in a private network, whatever the service answers", async () => {
    const named = ["https://www.ads.example/", "http://192.168.1.5/", "https://good.example/"];
    const { adapter } = pretended("wikipedia", { search: async () => named.map((address) => ({ address, title: "<b>T</b>", snippet: "", date: null })) });
    const { ada, web, space } = await withWeb(adapter);
    await save(ada, { provider: "wikipedia", blockedSites: ["ads.example"] });
    expect((await web.search(space, await chat(ada), "words", never)).results).toEqual([{ address: "https://good.example/", title: "T", snippet: "", date: null }]);
  });

  it("gives back an answer below the limit unchanged", async () => {
    const answer = async (body: string | null, status = 200) => limitedFetch(async () => new Response(body, { status, headers: { "retry-after": "40" } }), "Brave")("https://x.example", {});
    expect(await (await answer("[1]")).json()).toEqual([1]);
    expect([(await answer(null, 204)).status, (await answer("", 429)).headers.get("retry-after")]).toEqual([204, "40"]);
    await expect((await answer("x".repeat(2 * 1024 * 1024 + 1))).text()).rejects.toThrow("Brave gave an answer that cannot be used.");
  });
});

describe("trying the search service", () => {
  it("is there for each of the four, and only the chosen one can be reached", async () => {
    const { server, ada } = await start();
    const { services } = server.core;
    for (const [provider, host] of [["brave", "api.search.brave.com:443"], ["tavily", "api.tavily.com:443"], ["searxng", "search.example:80"], ["wikipedia", "en.wikipedia.org:443"]] as const) {
      await save(ada, { provider, address: "http://search.example" });
      expect(services.network.current().hosts.search).toEqual([host]);
    }
  });

  it("asks for the same words each time, counts them, and says how it went", async () => {
    const { adapter, asked } = pretended("wikipedia");
    const { ada } = await withWeb(adapter);
    expect(await ada.call("web.test", {})).toEqual({ ok: false, results: 0, ms: expect.any(Number), problem: "No search service is chosen." });
    await save(ada, { provider: "wikipedia" });
    for (let i = 0; i < 2; i++) expect(await ada.call("web.test", {})).toEqual({ ok: true, results: 1, ms: expect.any(Number), problem: "" });
    expect(asked.map((input) => input.query)).toEqual(["open source", "open source"]);
    expect((await ada.call("web.settings", {})).usedThisMonth).toBe(2);
    await save(ada, { provider: "brave" });
    expect(await ada.call("web.test", {})).toMatchObject({ ok: false, problem: "This version cannot use this service yet." });
    expect((await ada.call("web.settings", {})).usedThisMonth).toBe(2);
  });
});

describe("the count of searches", () => {
  it("keeps the month's sum when a person is removed, and forgets days older than 400", async () => {
    const { adapter } = pretended("wikipedia");
    const { server, ada, web, services } = await withWeb(adapter);
    await save(ada, { provider: "wikipedia" });
    for (const name of ["bob", "eve"]) {
      const client = await member(server, ada, name);
      const { user } = await client.call("server.info", {});
      const id = await chat(client);
      for (const words of ["one", "two"]) await web.search(services.spaces.get(user.id), id, words, never);
      await ada.confirmed("users.delete", { id: user.id, username: name });
    }
    const today = new Date().toISOString().slice(0, 10);
    expect(seen(services)).toEqual([["removed", today, 4]]);
    expect((await ada.call("web.settings", {})).usedThisMonth).toBe(4);

    const daysAgo = (days: number) => new Date(Date.now() - days * 86_400_000).toISOString().slice(0, 10);
    for (const days of [399, 402]) services.db.run("INSERT INTO web_use VALUES ('x', ?, 1)", daysAgo(days));
    web.upkeep();
    expect(seen(services)).toEqual([["x", daysAgo(399), 1], ["removed", today, 4]]);
  });
});

describe("what everybody may know", () => {
  /** What asks before anything leaves adds itself while the server is built. Here it is taken away again. */
  const unguarded = [...featureModules, { name: "made", create: (services: Services) => { webOf(services).guard = undefined; return {}; } }];
  const ready = (web: Web) => [web.ready("pages"), web.ready("search")];

  it("is that the web is not there, as long as nothing protects it", async () => {
    const { server, ada } = await start({ features: unguarded });
    const { services } = server.core;
    const web = webOf(services);
    web.adapters = [pretended("wikipedia").adapter];
    await save(ada, { provider: "wikipedia" });
    expect(await ada.call("web.status", {})).toEqual({ pages: false, provider: "none", service: "", searchesLeftToday: 0, problem: "This version cannot protect web pages yet." });
    expect(ready(web)).toEqual([false, false]);
    expect([services.features.has("web"), services.features.has("research")]).toEqual([false, false]);
    expect((await ada.call("setup.status", {})).steps.map((step) => step.id)).not.toContain("web");
  });

  it("is the level, the service and what is left of the day", async () => {
    const { server, ada } = await start();
    const { services } = server.core;
    const web = webOf(services);
    web.adapters = [pretended("wikipedia").adapter, pretended("searxng").adapter];
    const bob = await member(server, ada);
    const status = () => bob.call("web.status", {});
    const step = async (client: TestClient) => (await client.call("setup.status", {})).steps.find((each) => each.id === "web");
    expect([services.features.has("web"), services.features.has("research")]).toEqual([true, true]);
    expect(await status()).toEqual({ pages: false, provider: "none", service: "", searchesLeftToday: 0, problem: "" });
    expect(await step(ada)).toMatchObject({ title: "Let the assistant use the web", state: "optional" });
    expect(await step(bob)).toMatchObject({ state: "not-yours" });
    await save(ada, { pages: true });
    expect(await status()).toMatchObject({ pages: true, provider: "none", service: "" });
    expect(ready(web)).toEqual([true, false]);
    expect((await step(ada))?.state).toBe("done");
    expect((await step(bob))?.state).toBe("not-yours");
    await save(ada, { provider: "searxng", address: "https://search.home", allowPrivate: true, searchesPerPersonPerDay: 3 });
    const space = services.spaces.get((await bob.call("server.info", {})).user.id);
    await web.search(space, await chat(bob), "words", never);
    expect(await status()).toEqual({ pages: true, provider: "searxng", service: "SearXNG at search.home", searchesLeftToday: 2, problem: "" });
    expect(ready(web)).toEqual([true, true]);
    await save(ada, { provider: "brave" });
    expect(await status()).toEqual({ pages: true, provider: "none", service: "", searchesLeftToday: 0, problem: "This version cannot use this service yet." });
    expect(ready(web)).toEqual([true, false]);
    await ada.confirmed("server.updateSettings", { offline: true });
    expect((await status()).problem).toBe("The server's offline mode is on.");
  });
});

describe("pages of a conversation", () => {
  it("are asked for in the person's own conversations, and a new one has none", async () => {
    const { ada, space } = await withWeb();
    const id = await chat(ada);
    expect(await ada.call("web.pages", { conversationId: id })).toEqual([]);
    await expect(ada.call("web.pageText", { conversationId: id, number: 1 })).rejects.toMatchObject({ code: "not-found" });
    await expect(ada.call("web.pages", { conversationId: "nobody" })).rejects.toMatchObject({ code: "not-found" });
    expect(rootOf(space, id)).toBe(id);
    const { kind, pinned, incognito, projectId, workspaceId, model, window, effort, mode, instructions, title } = space.conversation(id);
    const made = (parentId: string) => space.createConversation({ kind, pinned, incognito, projectId, workspaceId, model, window, effort, mode, instructions, title, parentId }).id;
    expect(rootOf(space, made(made(id)))).toBe(id);
  });
});

import { describe, expect, it } from "vitest";
import type { Fetch } from "@newharness/runtime";
import { limitedFetch, type SearchAdapter, type SearchInput, usable } from "./adapter.ts";
import { adapters } from "./index.ts";

const key = "tvly-zanzibar-0123456789";
const never = new AbortController().signal;
const input: SearchInput = { query: "ferry times & fares", count: 10, country: "de", language: "de", key: "", address: "", version: "1.2.3" };

type Given = { title: string; address: string; snippet: string };
/** One service: what is sent to it, and its answers as its documentation shows them. */
type Case = { name: string; keyed: boolean; input: SearchInput; request: { url: string; method: string; headers: Record<string, string>; body?: unknown }; answer: (results: Given[]) => object; keeps: boolean; host: string };
const cases: Record<SearchAdapter["id"], Case> = {
  brave: {
    name: "Brave", keyed: true, keeps: false, host: "api.search.brave.com:443", input: { ...input, key },
    request: { url: "https://api.search.brave.com/res/v1/web/search?q=ferry+times+%26+fares&count=10&country=DE&search_lang=de", method: "GET", headers: { "x-subscription-token": key } },
    answer: (results) => ({
      type: "search", query: { original: "ferry times & fares", more_results_available: true },
      web: { type: "search", family_friendly: true, results: results.map(({ title, address, snippet }) => ({ type: "search_result", title, url: address, description: snippet, age: "2 days ago", language: "de" })) },
    }),
  },
  tavily: {
    name: "Tavily", keyed: true, keeps: false, host: "api.tavily.com:443", input: { ...input, key },
    request: {
      url: "https://api.tavily.com/search", method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${key}` },
      body: { query: "ferry times & fares", max_results: 10, search_depth: "basic", country: "germany" },
    },
    answer: (results) => ({
      query: "ferry times & fares", answer: null, images: [], response_time: 1.67, request_id: "123e4567-e89b-12d3-a456-426614174111",
      results: results.map(({ title, address, snippet }) => ({ title, url: address, content: snippet, score: 0.81, raw_content: null })),
    }),
  },
  searxng: {
    name: "SearXNG", keyed: false, keeps: true, host: "search.home:8888", input: { ...input, address: "http://search.home:8888/searx" },
    request: { url: "http://search.home:8888/searx/search?q=ferry+times+%26+fares&format=json&language=de", method: "GET", headers: {} },
    answer: (results) => ({
      query: "ferry times & fares", number_of_results: 0, answers: [], corrections: [], infoboxes: [], suggestions: [], unresponsive_engines: [],
      results: results.map(({ title, address, snippet }) => ({ url: address, title, content: snippet, engine: "duckduckgo", engines: ["duckduckgo"], positions: [1], score: 1, category: "general", publishedDate: null })),
    }),
  },
  wikipedia: {
    name: "Wikipedia", keyed: false, keeps: true, host: "de.wikipedia.org:443", input,
    request: {
      url: "https://de.wikipedia.org/w/rest.php/v1/search/page?q=ferry+times+%26+fares&limit=10", method: "GET",
      headers: { "user-agent": "NewHarness/1.2.3 (+https://github.com/slate63/newharness)" },
    },
    // It names pages by key, so the addresses that are given are not used.
    answer: (results) => ({ pages: results.map(({ title, snippet }, i) => ({ id: i, key: title.replaceAll(" ", "_"), title, excerpt: snippet, matched_title: null, description: null, thumbnail: null })) }),
  },
};
const adapterOf = (id: SearchAdapter["id"]) => {
  const found = adapters.find((adapter) => adapter.id === id);
  if (!found) throw new Error(`There is no ${id}.`);
  return found;
};

type Sent = { url: string; method: string; headers: Record<string, string>; body: unknown };
/** Searches as the server does, with an answer made in the test. */
async function search(id: SearchAdapter["id"], answer: string | object, options: { status?: number; headers?: Record<string, string>; change?: Partial<SearchInput>; blockedSites?: string[] } = {}) {
  const sent: Sent[] = [];
  const fetch: Fetch = async (url, init) => {
    sent.push({ url: String(url), method: init?.method ?? "GET", headers: Object.fromEntries(new Headers(init?.headers as Record<string, string>)), body: init?.body === undefined ? undefined : JSON.parse(String(init.body)) });
    expect(init?.signal).toBe(never);
    return new Response(typeof answer === "string" ? answer : JSON.stringify(answer), { status: options.status ?? 200, headers: options.headers ?? {} });
  };
  const outcome = adapterOf(id).search({ ...cases[id].input, ...options.change }, limitedFetch(fetch, cases[id].name), never).then((found) => usable(found, options.blockedSites ?? [], 10));
  const problem = await outcome.then(() => "", (error: Error) => error.message);
  return { sent, problem, found: problem ? [] : await outcome };
}
const three: Given[] = [
  { title: "Ferry times", address: "https://ferries.example/times", snippet: "Every hour from 6." },
  { title: "Harbour", address: "http://harbour.example/", snippet: "Fares from 4 euros." },
  { title: "Island", address: "https://island.example/a?b=1", snippet: "" },
];

it("there are four services", () => { expect(adapters.map((adapter) => adapter.id)).toEqual(["brave", "tavily", "searxng", "wikipedia"]); });

describe.each(Object.entries(cases) as [SearchAdapter["id"], Case][])("%s", (id, service) => {
  it("is asked at its own host, with what it needs and nothing else", async () => {
    const { sent } = await search(id, service.answer([]));
    expect(sent).toEqual([{ body: undefined, ...service.request }]);
    const adapter = adapterOf(id), url = new URL(service.request.url);
    expect(adapter.host(service.input)).toBe(service.host);
    expect(`${url.hostname}:${url.port || 443}`).toBe(service.host);
    expect(adapter.keeps).toBe(service.keeps);
  });

  it("gives its results as pages", async () => {
    const { found } = await search(id, service.answer(three));
    const wiki = ["Ferry_times", "Harbour", "Island"].map((name) => `https://de.wikipedia.org/wiki/${name}`);
    expect(found).toEqual(three.map(({ title, address, snippet }, i) => ({ title, address: id === "wikipedia" ? wiki[i] : address, snippet, date: null })));
  });

  it("may find nothing", async () => { expect(await search(id, service.answer([]))).toMatchObject({ found: [], problem: "" }); });

  it("says what a refusal means, never with the key", async () => {
    const { name } = service, refused = service.keyed ? `${name} refused the key.` : `${name} refused the request. Try again later.`;
    const sentences: [number, string][] = [
      [401, refused], [403, id === "searxng" ? "This SearXNG does not give JSON. Add json to search.formats in its settings.yml." : refused],
      ...[402, 432, 433].map((status): [number, string] => [status, `The allowance at ${name} is used up.`]),
      [429, `The limit at ${name} is reached. Try again later.`],
      ...[302, 400, 500, 503].map((status): [number, string] => [status, `${name} gave an answer that cannot be used.`]),
    ];
    for (const [status, sentence] of sentences) {
      const { problem, sent } = await search(id, { detail: { error: `Unauthorized: ${key}` } }, { status });
      expect(problem, String(status)).toBe(sentence);
      expect(sent).toHaveLength(1);
    }
    const wait = async (seconds: string) => (await search(id, "", { status: 429, headers: { "retry-after": seconds } })).problem;
    expect(await wait("40")).toBe(`The limit at ${name} is reached. Try again in 40 seconds.`);
    expect(await wait("1")).toBe(`The limit at ${name} is reached. Try again in 1 second.`);
    for (const nothing of ["0", "soon", "9".repeat(30)]) expect(await wait(nothing), nothing).toBe(`The limit at ${name} is reached. Try again later.`);
  });

  it("gives nothing from an answer that is too large, no JSON or of another form", async () => {
    const large = JSON.stringify({ ...(service.answer(three)), more: "x".repeat(2 * 1024 * 1024) });
    for (const answer of [large, `<html>${key}</html>`, "", "[]", "null", '{"results":"none","pages":1,"web":[]}']) expect((await search(id, answer)).problem, answer.slice(0, 40)).toBe(`${service.name} gave an answer that cannot be used.`);
  });
});

describe("a result", () => {
  const given = (address: string): Given => ({ title: address, address, snippet: "" });

  it.each(["brave", "tavily", "searxng"] as const)("from %s is left out when its address may not be opened", async (id) => {
    const refused = [
      "javascript:alert(1)", "http://192.168.1.5/", "http://[::1]/", "http://nas/", "http://printer.home/", "http://localhost./", "ftp://files.example/", "https://ada:pw@site.example/", "https://site.example:8443/", "no address", "",
      "https://ads.example/", "https://www.ads.example/x", "https://ADS.example./",
    ];
    const { found } = await search(id, cases[id].answer([...refused, "https://good.example/", "https://notads.example/"].map(given)), { blockedSites: ["ads.example"] });
    expect(found.map((page) => page.address)).toEqual(["https://good.example/", "https://notads.example/"]);
  });

  it("from Wikipedia is left out when Wikipedia is blocked", async () => {
    expect((await search("wikipedia", cases.wikipedia.answer(three), { blockedSites: ["wikipedia.org"] })).found).toEqual([]);
  });

  it("has a title and a snippet without tags or characters nobody can see, on one line and not too long", async () => {
    const { found: [excerpt] } = await search("wikipedia", cases.wikipedia.answer([{ title: "AT&T", address: "", snippet: '<span class="searchmatch">Ferry</span> &quot;times&quot; &amp;amp; it&#039;s &#x200b;4 &lt; 5' }]));
    expect(excerpt).toMatchObject({ title: "AT&T", snippet: 'Ferry "times" &amp; it\'s 4 < 5' });
    const { found: [page, long] } = await search("brave", cases.brave.answer([
      { title: "A\u200b <strong>good</strong>\u{e0041}\n title <!-- x -->", address: "https://a.example/", snippet: "1 < 2 and 3 > 2&#x110000; <br/>end" },
      { title: "t".repeat(300), address: "https://b.example/", snippet: `${"s".repeat(499)}\u{1f600}` },
    ]));
    expect(page).toMatchObject({ title: "A good title", snippet: "1 < 2 and 3 > 2 end" });
    expect(long).toMatchObject({ title: "t".repeat(200), snippet: "s".repeat(499) });
  });

  it("leaves no tag that comes together when another is taken out of it", async () => {
    const said = async (snippet: string) => (await search("brave", cases.brave.answer([{ title: "Ferry", address: "https://a.example/", snippet }]))).found[0]?.snippet;
    expect(await said("a <scr<script>ipt>b</scr</script>ipt> c")).toBe("a b c");
    expect(await said("<<b>b>x 1 < 2 > 1 <b y")).toBe("x 1 < 2 > 1 <b y");
    const start = performance.now();
    await said("<b".repeat(100_000) + ">".repeat(100_000));
    expect(performance.now() - start).toBeLessThan(1000);
  });

  it("has no tag either when its signs were kept apart, and no half characters", async () => {
    const { found: [page] } = await search("brave", cases.brave.answer([{ title: "<\u200bb>Ferry<\u2060/b> \ud800times", address: "https://a.example/", snippet: "from &#xd800;6" }]));
    expect(page).toMatchObject({ title: "Ferry \ufffdtimes", snippet: "from \ufffd6" });
  });

  it("is one of ten at most, and thousands do not hold up the server", async () => {
    const many = (address: (i: number) => string) => cases.searxng.answer(Array.from({ length: 5000 }, (_, i) => given(address(i))));
    expect((await search("searxng", many((i) => `https://s${i}.example/`))).found).toHaveLength(10);
    const began = performance.now();
    expect((await search("searxng", many((i) => `https://s${i}.ads.example/`), { blockedSites: [...Array.from({ length: 499 }, (_, i) => `b${i}.example`), "ads.example"] })).found).toEqual([]);
    expect(performance.now() - began).toBeLessThan(2000);
  });
});

describe("what differs between the services", () => {
  it("Tavily works without a key, and says that one could help", async () => {
    const { sent } = await search("tavily", cases.tavily.answer([]), { change: { key: "", country: "" } });
    expect(sent[0]?.headers).toEqual({ "content-type": "application/json", "x-tavily-access-mode": "keyless" });
    expect(sent[0]?.body).toEqual({ query: "ferry times & fares", max_results: 10, search_depth: "basic" });
    expect((await search("tavily", {}, { status: 401, change: { key: "" } })).problem).toBe("Tavily refused the request. Try again later, or enter a key.");
  });

  it("Tavily takes countries by their English names, and a country it does not know is not sent", async () => {
    const country = async (code: string) => (await search("tavily", cases.tavily.answer([]), { change: { country: code } })).sent.map(({ body }) => (body as { country?: string }).country)[0];
    expect(await Promise.all(["cz", "tr", "ba", "us", "hk", "xx"].map(country))).toEqual(["czech republic", "turkey", "bosnia and herzegovina", "united states", undefined, undefined]);
  });

  it("Brave is asked only for countries and languages it knows, which it would refuse otherwise", async () => {
    const asked = async (country: string, language: string) => {
      const { searchParams } = new URL((await search("brave", cases.brave.answer([]), { change: { country, language } })).sent[0]?.url ?? "");
      return [searchParams.get("country"), searchParams.get("search_lang")];
    };
    expect(await asked("", "en")).toEqual([null, "en"]);
    expect(await asked("cz", "ga")).toEqual([null, null]);
    expect(await asked("br", "pt")).toEqual(["BR", "pt-br"]);
    expect(await asked("pt", "pt")).toEqual(["PT", "pt-pt"]);
    expect(await asked("tw", "zh")).toEqual(["TW", "zh-hant"]);
    expect(await asked("", "zh")).toEqual([null, "zh-hans"]);
    expect(await asked("no", "no")).toEqual(["NO", "nb"]);
  });

  it("Brave refuses a key with statuses of its own", async () => {
    const refuse = async (status: number, code: string, change = {}) => (await search("brave", { type: "ErrorResponse", error: { id: "1", status, code, detail: key }, time: 0 }, { status, change })).problem;
    expect(await refuse(422, "SUBSCRIPTION_TOKEN_INVALID")).toBe("Brave refused the key.");
    expect(await refuse(404, "SUBSCRIPTION_NOT_FOUND")).toBe("Brave refused the key.");
    expect(await refuse(422, "VALIDATION")).toBe("Brave gave an answer that cannot be used.");
    expect(await refuse(422, "VALIDATION", { key: "" })).toBe("Brave refused the request. Try again later, or enter a key.");
    // An answer to a search that found nothing has no part for the web.
    expect(await search("brave", { type: "search", query: { original: "x" } })).toMatchObject({ found: [], problem: "" });
  });

  it("SearXNG gives dates, and may leave out what a page lacks", async () => {
    const page = { url: "https://a.example/", title: "A", content: "" };
    const { found } = await search("searxng", { results: [{ ...page, publishedDate: "2026-05-01T10:00:00" }, { ...page, publishedDate: "yesterday" }, { url: page.url, title: "A" }, { url: null, title: "A" }] });
    expect(found.map((each) => each.date)).toEqual(["2026-05-01", null, null]);
    expect(adapterOf("searxng").host({ address: "https://search.example", language: "en" })).toBe("search.example:443");
  });

  it("Wikipedia's pages have addresses that lead to them, whatever signs are in their names", async () => {
    const pages = ["C++", "AC/DC", "Who?", "100%", "F#", "Wien Übersee"].map((title) => ({ title, address: "", snippet: "" }));
    expect((await search("wikipedia", cases.wikipedia.answer(pages))).found.map((page) => page.address.slice("https://de.wikipedia.org/wiki/".length)))
      .toEqual(["C++", "AC/DC", "Who%3F", "100%25", "F%23", "Wien_%C3%9Cbersee"]);
  });
});

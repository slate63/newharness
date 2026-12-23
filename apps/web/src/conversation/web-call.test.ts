import { describe, expect, it } from "vitest";
import { isWebCall, sentenceOf, webFacts } from "./web-call.ts";

const call = (name: string, args: unknown) => ({ id: "1", name, arguments: JSON.stringify(args) });
const search = call("find", { kind: "web", query: "ferry times" }), inPage = call("find", { kind: "web", query: "fare", in: "/web/3" });
const open = (path: string) => call("read", { path });
const page = (number: number, site: string, state = "read", problem = "") => ({ number, site, title: "", state, problem });
const searched = (...pages: unknown[]) => webFacts({ web: "search", words: "ferry times", pages });

describe("calls that go to the web", () => {
  it("are known by what they ask for, and by what came back", () => {
    for (const each of [search, inPage, open("/web/3"), open("/web/3/12"), open("https://example.org/"), open("HTTP://example.org")]) expect(isWebCall(each, undefined), each.arguments).toBe(true);
    for (const each of [call("find", { kind: "skills", query: "web" }), open("web/3"), open("/web/index.html"), open("notes/https.md"), call("write", { path: "/web/3" }), { id: "1", name: "read", arguments: "{" }]) expect(isWebCall(each, undefined), each.arguments).toBe(false);
    expect(isWebCall(open("example.org"), { web: "page", pages: [] })).toBe(true);
  });

  it("keep only the pages that can be read from the facts", () => {
    expect(webFacts(undefined)).toBeNull();
    expect(webFacts({ web: "other", pages: [] })).toBeNull();
    expect(webFacts({ web: "search", pages: [page(1, "a.example"), { number: "2" }, null, { ...page(3, "b.example"), state: "new" }] })).toEqual({ web: "search", pages: [page(1, "a.example")] });
    expect(webFacts({ web: "page" })).toEqual({ web: "page", pages: [] });
  });
});

describe("the sentence of a call", () => {
  it("says what is being done", () => {
    expect(sentenceOf(search, null, true)).toBe("Searching the web for ferry times");
    expect(sentenceOf(inPage, null, true)).toBe("Looking for fare in web page 3");
    expect(sentenceOf(open("/web/3"), null, true)).toBe("Opening web page 3");
    expect(sentenceOf(open("/web/3/12"), null, true)).toBe("Opening link 12 on web page 3");
    expect(sentenceOf(open("https://example.org/a"), null, true)).toBe("Opening https://example.org/a");
  });

  it("names the sites that were read, each once, and counts the rest", () => {
    expect(sentenceOf(search, searched(page(1, "example.org"), page(2, "two.net"), page(3, "three.net"), page(4, "four.net"), page(5, "five.net", "failed"), page(6, "six.net", "found")), false)).toBe("Read example.org, two.net and 2 more");
    expect(sentenceOf(search, searched(page(1, "example.org"), page(2, "example.org"), page(3, "two.net")), false)).toBe("Read example.org and two.net");
    expect(sentenceOf(search, searched(page(1, "example.org"), page(2, "two.net"), page(3, "three.net")), false)).toBe("Read example.org, two.net and three.net");
  });

  it("says when nothing was found or read", () => {
    expect(sentenceOf(search, searched(), false)).toBe("Found nothing for ferry times");
    expect(sentenceOf(search, searched(page(1, "example.org", "failed")), false)).toBe("Found pages for ferry times, but could not read any");
    expect(sentenceOf(open("/web/3"), webFacts({ web: "page", pages: [page(3, "example.org", "failed")] }), false)).toBe("Could not read example.org");
  });

  it("says what a page was looked through for, and what was asked for when it did not happen", () => {
    expect(sentenceOf(inPage, webFacts({ web: "page", words: "fare", pages: [page(3, "example.org")] }), false)).toBe("Looked for fare in example.org");
    expect(sentenceOf(open("/web/3"), webFacts({ web: "page", pages: [page(3, "example.org")] }), false)).toBe("Read example.org");
    expect(sentenceOf(search, null, false)).toBe("Search the web for ferry times");
    expect(sentenceOf(inPage, null, false)).toBe("Look for fare in web page 3");
    expect(sentenceOf(open("/web/3/12"), null, false)).toBe("Open link 12 on web page 3");
  });
});

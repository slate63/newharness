import { comparable, typedAddresses } from "@newharness/protocol";
import { describe, expect, it } from "vitest";
import { blocks, readAddress } from "./address.ts";

const problem = (text: string) => { const read = readAddress(text); return read.ok ? "ok" : read.problem; };

describe("an address of the web", () => {
  it("is http or https on its usual port, without a name to sign in with", () => {
    for (const text of ["http://example.org", "https://example.org/a?b=c#d", "https://example.org:443/", "http://example.org:80/", "http://example.org:443/", " https://example.org/a "]) expect(problem(text), text).toBe("ok");
    for (const text of ["example.org", "", "ftp://example.org/", "file:///etc/passwd", "javascript:alert(1)", "data:text/html,x", "https://"]) expect(problem(text), text).toBe("This is not an address of a web page.");
    for (const text of ["http://example.org:8080/", "https://example.org:22/"]) expect(problem(text), text).toBe("Web pages are opened only on the ports 80 and 443.");
    for (const text of ["https://ada@example.org/", "https://ada:secret@example.org/", "https://:secret@example.org/"]) expect(problem(text), text).toBe("An address with a user name or password in it is not opened.");
  });
  it("has at most 2,000 characters, also after it was written out in full", () => {
    const start = "https://example.org/";
    expect(problem(start + "a".repeat(2000 - start.length))).toBe("ok");
    expect(problem(start + "a".repeat(2001 - start.length))).toBe("This address is too long.");
    expect(problem(start + "ü".repeat(400))).toBe("This address is too long.");
  });
});

describe("whether two addresses are the same", () => {
  it("looks past what makes no difference", () => {
    for (const text of ["HTTP://Example.org:80/a/#x", "https://example.org/a", "https://example.org:443/a/", "http://EXAMPLE.org/a#"]) expect(comparable(text), text).toBe(comparable("https://example.org/a"));
    expect(comparable("https://example.org/")).toBe(comparable("http://example.org"));
    expect(comparable("https://example.org/a/?b=1")).toBe(comparable("https://example.org/a?b=1"));
  });
  it("tells every other difference", () => {
    const texts = ["https://example.org/a", "https://example.org/A", "https://example.org/a?b=1", "https://example.org/a?b=1/", "https://example.org/a?B=1", "https://example.org/a?b=1&c", "https://example.org/a//", "https://www.example.org/a", "https://example.org:8080/a", "https://ada@example.org/a", "example.org/a", "ftp://example.org/a"];
    expect(new Set(texts.map(comparable)).size).toBe(texts.length);
  });
});

describe("the addresses in what a person wrote", () => {
  it("finds them with and without https and leaves the punctuation", () => {
    expect(typedAddresses("see example.org/a, or (https://b.example/c).")).toEqual(["https://example.org/a", "https://b.example/c"]);
    expect(typedAddresses("Look at example.org. Then <http://c.example/x?y=1&z=(2)>, \"d.example\"; **https://e.example/** and [this](https://f.example/g)!")).toEqual(["https://example.org", "http://c.example/x?y=1&z=(2)", "https://d.example", "https://e.example/", "https://f.example/g"]);
    expect(typedAddresses("https://wiki.example/Bell_(ship) (see wiki.example/Rope_(ship))")).toEqual(["https://wiki.example/Bell_(ship)", "https://wiki.example/Rope_(ship)"]);
    expect(typedAddresses("HTTPS://Example.org/A\nwww.münchen.example/ü\t请看https://g.example/a。谢谢")).toEqual(["HTTPS://Example.org/A", "https://www.münchen.example/ü", "https://g.example/a"]);
  });
  it("tells the text of a link from where it leads", () => {
    expect(typedAddresses("[https://example.org/a](https://example.org/b), [c.example/d](https://c.example/e)")).toEqual(["https://example.org/a", "https://example.org/b", "https://c.example/d", "https://c.example/e"]);
  });
  it("names each once, in the order of the text", () => {
    expect(typedAddresses("b.example a.example b.example https://b.example")).toEqual(["https://b.example", "https://a.example"]);
  });
  it("keeps an address at home, so that a person hears why it is not opened", () => {
    expect(typedAddresses("open http://192.168.1.20/ and http://nas:80/x")).toEqual(["http://192.168.1.20/", "http://nas:80/x"]);
  });
  it("takes nothing else for an address", () => {
    for (const text of ["write to ada.b@example.org", "mailto:ada@example.org", "https://ada@example.org/", "version 1.2.3.4 of it", "e.g. this", "wait...what", "ftp://example.org/a", "notes.md and src/main.ts:12", "C:\\a.example", "javascript:a.example", "https://", ""]) expect(typedAddresses(text), text).toEqual([]);
  });
  it("is quick with a long message made to be slow", () => {
    const start = performance.now();
    for (const piece of ["a", "a.", "a-", "(", ")", "https://", "https://a.example/)", "](", "https://a.example/](", ".,", "a@", "ü."]) typedAddresses(piece.repeat(200_000));
    expect(performance.now() - start).toBeLessThan(3000);
  });
});

describe("a site the administrator does not allow", () => {
  it("includes everything below it and nothing beside it", () => {
    const sites = ["example.org", "Shop.Example", "münchen.example", "", "*.wild.example"];
    for (const host of ["example.org", "www.example.org", "a.b.example.org", "example.org.", "EXAMPLE.org", "shop.example", "xn--mnchen-3ya.example", "a.wild.example"]) expect(blocks(sites, host), host).toBe(true);
    for (const host of ["notexample.org", "example.org.evil.example", "org", "example.com"]) expect(blocks(sites, host), host).toBe(false);
    expect(blocks([], "example.org")).toBe(false);
  });
});

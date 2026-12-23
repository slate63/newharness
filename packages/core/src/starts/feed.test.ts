import { describe, expect, it } from "vitest";
import { readFeed } from "./feed.ts";

const address = "https://news.example/feed";
const read = async (text: string | Uint8Array, known: readonly string[] | null = [], charset: string | null = null) => {
  const result = await readFeed({ bytes: typeof text === "string" ? Buffer.from(text) : text, charset, address, known });
  if (!result.ok) throw new Error(result.problem);
  return result;
};
const problem = async (text: string) => { const result = await readFeed({ bytes: Buffer.from(text), charset: null, address, known: [] }); return result.ok ? "it was read" : result.problem; };

const rss = `<?xml version="1.0"?><rss version="2.0" xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:content="http://purl.org/rss/1.0/modules/content/"><channel><title>News</title>
  <item><guid>c</guid><title>Third &amp; last</title><dc:creator>Cy</dc:creator><link>https://news.example/3</link><pubDate>Wed, 03 Dec 2026 10:00:00 GMT</pubDate><description>&lt;p&gt;Three &lt;b&gt;bells&lt;/b&gt;.&lt;/p&gt;</description></item>
  <item><guid>b</guid><title>Second</title><dc:creator>Bo</dc:creator><link>https://news.example/2</link><pubDate>Tue, 02 Dec 2026 10:00:00 GMT</pubDate><description>short</description><content:encoded><![CDATA[<p>Two <b>bells</b>.</p>]]></content:encoded></item>
  <item><guid>a</guid><title><![CDATA[First]]></title><dc:creator>Al</dc:creator><link>https://news.example/1</link><pubDate>Mon, 01 Dec 2026 10:00:00 GMT</pubDate><description><![CDATA[<p>One <b>bell</b>.</p>]]></description></item></channel></rss>`;
const atom = `<?xml version="1.0"?><feed xmlns="http://www.w3.org/2005/Atom"><title>News</title>
  <entry><id>c</id><title>Third &amp; last</title><author><name>Cy</name></author><link rel="self" href="/x"/><link href="/3"/><updated>2026-12-03T10:00:00Z</updated><content type="html">&lt;p&gt;Three &lt;b&gt;bells&lt;/b&gt;.&lt;/p&gt;</content></entry>
  <entry><id>b</id><title type="html">Second</title><author><name>Bo</name></author><link rel="alternate" href="https://news.example/2"/><updated>2026-12-02T10:00:00Z</updated><content type="xhtml"><div xmlns="http://www.w3.org/1999/xhtml"><p>Two <b>bells</b>.</p></div></content></entry>
  <entry><id>a</id><title>First</title><author><name>Al</name></author><link href="https://news.example/1"/><updated>2026-12-01T10:00:00Z</updated><summary type="html"><![CDATA[<p>One <b>bell</b>.</p>]]></summary></entry></feed>`;
const json = JSON.stringify({ version: "https://jsonfeed.org/version/1.1", title: "News", items: [
  { id: "c", title: "Third & last", authors: [{ name: "Cy" }], url: "https://news.example/3", date_published: "2026-12-03T10:00:00Z", content_html: "<p>Three <b>bells</b>.</p>" },
  { id: "b", title: "Second", author: { name: "Bo" }, url: "https://news.example/2", date_published: "2026-12-02T10:00:00Z", content_html: "<p>Two <b>bells</b>.</p>" },
  { id: "a", title: "First", authors: [{ name: "Al" }], url: "https://news.example/1", date_published: "2026-12-01T10:00:00Z", content_html: "<p>One <b>bell</b>.</p>" },
] });

describe("a feed", () => {
  it("gives the same three entries as RSS, Atom and JSON Feed, the oldest first", async () => {
    const [first, second, third] = [await read(rss), await read(atom), await read(json)];
    expect(first.entries.map(({ id: _id, ...entry }) => entry)).toEqual([
      { title: "First", author: "Al", address: "https://news.example/1", text: "One **bell**." },
      { title: "Second", author: "Bo", address: "https://news.example/2", text: "Two **bells**." },
      { title: "Third & last", author: "Cy", address: "https://news.example/3", text: "Three **bells**." },
    ]);
    expect(second).toEqual(first);
    expect(third).toEqual(first);
  });
  it("gives at the first look only what is there, and later only what is new, at most 20 at once", async () => {
    const all = await read(rss, null);
    expect(all).toMatchObject({ entries: [], more: false });
    expect((await read(rss, all.ids.slice(1))).entries.map(({ title }) => title)).toEqual(["Third & last"]);
    const many = `<rss><channel>${Array.from({ length: 45 }, (_, index) => `<item><guid>${45 - index}</guid><title>n${45 - index}</title></item>`).join("")}</channel></rss>`;
    const some = await read(many);
    expect(some.ids).toHaveLength(45);
    expect(some.more).toBe(true);
    expect(some.entries.map(({ title }) => title)).toEqual(Array.from({ length: 20 }, (_, index) => `n${index + 1}`));
  });
  it("with a document type is refused, and one that only writes about it is read", async () => {
    const refused = "This feed has a document type, which is not read.";
    expect(await problem(`<?xml version="1.0"?><!DOCTYPE rss [<!ENTITY a "aaaa"><!ENTITY b "&a;&a;&a;">]><rss><channel><item><title>&b;</title></item></channel></rss>`)).toBe(refused);
    expect(await problem(`<!-- x --><!doctype feed SYSTEM "file:///etc/passwd"><feed/>`)).toBe(refused);
    expect((await read("<rss><channel><item><title>a</title><description><![CDATA[<!DOCTYPE html><p>x</p>]]></description></item></channel></rss>")).entries).toHaveLength(1);
  });
  it("cannot bring names of its own, addresses that are no web pages, or hidden signs", async () => {
    const { entries } = await read("<rss><channel><item><title>&evil; &#65;\u202e\u200bb&#0;</title><link>javascript:alert(1)</link><description>&lt;p&gt;seen&lt;/p&gt;&lt;p style=\"display:none\"&gt;unseen&lt;/p&gt;&lt;script&gt;x()&lt;/script&gt;</description></item></channel></rss>");
    expect(entries).toEqual([{ id: expect.any(String), title: "&evil; Ab&#0;", author: "", address: "", text: "seen" }]);
  });
  it("that is something else, broken or without end is refused in a sentence", async () => {
    const none = "This is not a feed that can be read. It has to be RSS, Atom or JSON Feed.";
    for (const text of ["", "hello", "{", '{"items":[]}', '{"version":"https://example.com/?of=jsonfeed.org/version/1","items":[]}', "<html><body>x</body></html>", "<a>".repeat(200_000)]) expect(await problem(text)).toBe(none);
    expect((await read("<feed></feed>")).ids).toEqual([]);
  });
  it("is read in the letters it names", async () => {
    const text = '<?xml version="1.0" encoding="iso-8859-1"?><rss><channel><item><title>Gr\u00fc\u00dfe</title></item></channel></rss>';
    expect((await read(Buffer.from(text, "latin1"))).entries[0]?.title).toBe("Gr\u00fc\u00dfe");
  });
});

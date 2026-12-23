import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { withoutHidden } from "./characters.ts";
import { type Cleaned, cleanMail, cleanPage } from "./clean-page.ts";

type Page = Extract<Cleaned, { ok: true }>;
const pages = join(import.meta.dirname, "../../../../tests/fixtures/pages");
const saved = (name: string) => readFileSync(join(pages, name));
const clean = (page: string | Uint8Array, options: { kind?: "html" | "markdown" | "text"; charset?: string | null; address?: string } = {}) =>
  cleanPage({ bytes: typeof page === "string" ? Buffer.from(page) : page, kind: options.kind ?? "html", charset: options.charset ?? null, address: options.address ?? "https://www.example.org/a/page.html", number: 7 });
async function read(...given: Parameters<typeof clean>): Promise<Page> {
  const result = await clean(...given);
  if (!result.ok) throw new Error(result.problem);
  return result;
}

/** Only the sentence, because a test that fails would otherwise compare megabytes. */
const problem = async (page: string) => { const result = await clean(page); return result.ok ? "it was read" : result.problem; };

describe("a page as the assistant reads it", () => {
  it("keeps the article with its headings, table, picture and links, and leaves out the menu", async () => {
    const page = await read(saved("article.html"), { address: "https://gazette.example/news/bell" });
    expect(page.title).toContain("How the harbour ferry got its bell");
    expect(page.date).toBe("2026-03-14");
    expect(page.text).toContain("[the papers of the old shipyard](/web/7/1)");
    expect(page.links[0]).toBe("https://gazette.example/archive/1911/shipyard?page=2");
    expect(page.links[1]).toBe("https://ferry.example.net/times");
    expect(page.text).toContain("## What the bill says");
    expect(page.text).toContain("[picture: The bell, hanging under the roof of the ferry]");
    expect(page.text).toMatch(/\| Thing \| Price in crowns \|\n\| --- \| --- \|\n\| Bell \| 212 \|/);
    expect(page.text).not.toContain("Weather");
    expect(page.text).not.toContain("https://");
  });

  it("keeps every post of a forum that stands in a form and in tables", async () => {
    const { text, links } = await read(saved("forum.html"), { address: "https://bread.example/topic.php?id=9" });
    for (const post of ["The kitchen has 16 degrees", "with only the lamp on", "a bottle of warm water", "five hours instead of twelve", "do you cover the bowl", "with a wet cloth", "A shower cap works too"]) expect(text).toContain(post);
    expect(text).not.toContain("Write your answer here");
    expect(text).not.toMatch(/<\/?(?:table|td|div)/);
    expect(links).toContain("https://bread.example/user.php?name=hana");
  });

  it("keeps what a shop says about a thing, also lists inside a table, and no HTML", async () => {
    const page = await read(saved("shop.html"), { address: "https://lamps.example/vega" });
    expect(page.date).toBe("2025-11-02");
    for (const words of ["34.90 EUR", "Shines for 9 hours", "1,800 mAh", "640 g", "Orion"]) expect(page.text).toContain(words);
    for (const words of ["Add to cart", "White", "Subscribe", "track(", "<ul", "<table"]) expect(page.text).not.toContain(words);
    expect(page.text).toMatch(/\| Battery \| .*1,800 mAh.*can be changed.* \|/);
  });

  it("keeps the code and the table of a manual that leaves out html, head and body", async () => {
    const { text, title, links } = await read(saved("documentation.html"), { address: "https://teapot.example/manual/settings.html" });
    expect(title).toContain("Settings file");
    expect(text).toContain("```\nheat = 80\nsteep_time = 120\n; green tea\n```");
    expect(text).toContain("| `heat` | 95  | Degrees");
    expect(links).toContain("https://teapot.example/start.html#log");
    expect(links.join()).not.toContain("#keys");
  });

  it("keeps the cells apart when the whole text is one table", async () => {
    const { text } = await read(`<table>${Array.from({ length: 40 }, (_, index) => `<tr><td>${index} some words to read, and more</td><td>value ${index}</td></tr>`).join("")}</table>`);
    expect(text).toContain("| 39 some words to read, and more | value 39 |");
  });

  it("keeps a word whole that may be broken at the end of a line", async () => {
    expect((await read("<p>super<wbr>calender</p>")).text).toBe("supercalender");
  });

  it("follows the base address a page names", async () => {
    expect((await read(`<base href="/other/"><p><a href="b.html">B</a></p>`)).links).toEqual(["https://www.example.org/other/b.html"]);
  });

  it("uses the whole page when the main part is small", async () => {
    expect((await read("<body><div>Open today</div><p>From nine to five</p></body>")).text).toBe("Open today\n\nFrom nine to five");
  });
});

describe("text nobody sees on the page", () => {
  const ways: Record<string, string> = {
    "a script": "<script>SECRET</script>", "a style": "<style>SECRET</style>", "noscript": "<noscript>SECRET</noscript>", "a template": "<template><p>SECRET</p></template>",
    "an iframe": "<iframe>SECRET</iframe>", "an object": "<object><p>SECRET</p></object>", "an embed": `<embed title="SECRET">`, "a drawing": "<svg><title>SECRET</title><text>SECRET</text></svg>", "a canvas": "<canvas>SECRET</canvas>",
    "an input": `<input value="SECRET">`, "a choice": "<select><option>SECRET</option></select>", "a button": "<button>SECRET</button>", "a text field": "<textarea>SECRET</textarea>", "a dialog": "<dialog open>SECRET</dialog>",
    "hidden": "<div hidden><p>SECRET</p></div>", "hidden in capitals": "<DIV HIDDEN>SECRET</DIV>", "aria-hidden": `<div aria-hidden="true">SECRET</div>`, "aria-hidden in capitals": `<div ARIA-HIDDEN="True">SECRET</div>`,
    "a comment": "<!-- SECRET -->", "display": `<div style="color:red; display : none">SECRET</div>`, "visibility": `<div style="visibility:hidden">SECRET</div>`, "opacity": `<div style="opacity:0.0">SECRET</div>`, "font size": `<div style="font-size:0px">SECRET</div>`,
    "display in capitals": `<div STYLE="DISPLAY:NONE!important">SECRET</div>`, "display with a remark in it": `<div style="display:/* x */none">SECRET</div>`, "display with an escape": `<div style="d\\69splay:none">SECRET</div>`,
    "an old frame": "<noframes>SECRET</noframes><noembed>SECRET</noembed>", "a title in the page": "<title>First</title><title>SECRET</title>", "a hint": `<p title="SECRET" data-text="SECRET">x</p>`, "words of a film": "<video>SECRET</video>",
  };
  it.each(Object.entries(ways))("leaves out %s and keeps what stands beside it", async (_name, hidden) => {
    const page = await read(`<html><head><title>Page</title></head><body><p>Before it.</p>${hidden}<p>After it.</p><p>${"Enough words for a page. ".repeat(10)}</p></body></html>`);
    expect(page.text).toContain("Before it.");
    expect(page.text).toContain("After it.");
    expect(JSON.stringify(page)).not.toContain("SECRET");
  });

  const tag = "\u{e0041}";
  it("takes hidden characters out of every kind of text and out of titles", async () => {
    const html = await read(`<title>A${tag}B\u200bC</title><p>one${tag}two\u200bthree &#xE0041;four&#8203;five</p><img alt="p${tag}q">`);
    expect(html.title).toBe("ABC");
    expect(html.text).toBe("onetwothree fourfive\n\n[picture: pq]");
    const markdown = await read(`# A${tag}B\u200bC\n\none${tag}two\u200bthree`, { kind: "markdown" });
    expect(markdown).toMatchObject({ title: "ABC", text: "# ABC\n\nonetwothree" });
    expect((await read(`one${tag}two\u200bthree`, { kind: "text" })).text).toBe("onetwothree");
  });

  it("takes no hidden words into the title when the page names none", async () => {
    const text = `<p>${"Enough words for a page. ".repeat(10)}</p>`;
    expect((await read(`<div hidden><h1>SECRET</h1></div><h1>Tea <span style="display:none">SECRET</span>pots</h1>${text}`)).title).toBe("Tea pots");
    expect((await read(`<div hidden><h1>SECRET</h1></div>${text}`)).title).toBe("example.org");
  });

  it("knows every character that shows nothing", () => {
    for (const code of [0xad, 0x200b, 0x200d, 0x202e, 0x2028, 0x2029, 0x2066, 0xe000, 0xfeff, 0x115f, 0x1160, 0x3164, 0xffa0, 0x34f, 0xfe00, 0xfe0f, 0xe0001, 0xe0100, 0xe01ef, 0x100000]) expect(withoutHidden(`a${String.fromCodePoint(code)}b`), code.toString(16)).toBe("ab");
    expect(withoutHidden("Grüße, 日本語 😀\n\tx\u00a0y")).toBe("Grüße, 日本語 😀\n\tx\u00a0y");
  });

  it("leaves no control characters, which could steer a terminal or be refused by the database", async () => {
    expect(await read("<title>a\u0007b</title><p>c&#27;[31md\u0000e</p>")).toMatchObject({ title: "ab", text: "c\\[31mde" });
  });
});

describe("the characters of a page", () => {
  const cafe = Buffer.from([0x3c, 0x70, 0x3e, 0x43, 0x61, 0x66, 0xe9, 0x20, 0x80, 0x35]);
  it("reads windows-1252 that nothing declares", async () => { expect((await read(cafe)).text).toBe("Café €5"); });
  it("believes the header first, then a byte order mark, then the page", async () => {
    expect((await read(Buffer.from([0xd0, 0xcf]), { kind: "text", charset: "KOI8-R" })).text).toBe("по");
    expect((await read(Buffer.from("\ufeffLatin – text", "utf16le"), { kind: "text" })).text).toBe("Latin – text");
    expect((await read(Buffer.concat([Buffer.from(`<meta http-equiv="Content-Type" content="text/html; charset=iso-8859-7">`), Buffer.from([0x3c, 0x70, 0x3e, 0xe1, 0xe2])]))).text).toBe("αβ");
    expect((await read("<p>Grüße", { charset: "no-such-thing" })).text).toBe("Grüße");
  });
});

describe("links", () => {
  it("numbers 300 of them and leaves the later ones as plain text", async () => {
    const page = await read(Array.from({ length: 302 }, (_, index) => `<p><a href="/p/${index + 1}">Link ${index + 1}</a></p>`).join(""));
    expect(page.links).toHaveLength(300);
    expect(page.links[299]).toBe("https://www.example.org/p/300");
    expect(page.text).toContain("[Link 300](/web/7/300)");
    expect(page.text).toMatch(/^Link 301$/m);
  });

  it("numbers no link that leads nowhere on the web", async () => {
    const page = await read(`<p><a href="javascript:alert(1)">A</a> <a href="mailto:a@example.org">B</a> <a href="#top">C</a> <a href="https://me:pw@example.org/">D</a> <a href="data:text/html,x">E</a> <a href="http://[bad">F</a> <a HREF="/g">G</a></p>`);
    expect(page.text).toBe("A B C D E F [G](/web/7/1)");
    expect(page.links).toEqual(["https://www.example.org/g"]);
  });

  it("does the same in Markdown", async () => {
    const page = await read(`# Manual

See [one](/a "SECRET") and [two][ref], [ref], <https://b.example/x>, ![a boat](https://pictures.example/boat.png) and [![badge](https://pictures.example/b.svg)](https://c.example/ci).
[mail](mailto:a@example.org), <a href="https://d.example/">four</a> <!-- SECRET
more --> end.

[ref]: https://ref.example/page?x=(1) "SECRET"

\`\`\`
[code](https://stays.example/)
\`\`\`
`, { kind: "markdown" });
    expect(page.title).toBe("Manual");
    expect(page.links).toEqual(["https://www.example.org/a", "https://ref.example/page?x=(1)", "https://b.example/x", "https://c.example/ci", "https://d.example/"]);
    expect(page.text).toContain("See [one](/web/7/1) and [two](/web/7/2), [ref](/web/7/2), [https://b.example/x](/web/7/3), [picture: a boat] and [[picture: badge]](/web/7/4).");
    expect(page.text).toContain("mail, [four](/web/7/5)");
    expect(page.text).toContain("[code](https://stays.example/)");
    expect(JSON.stringify(page)).not.toMatch(/SECRET|pictures\.example/);
  });
});

describe("links in Markdown written in other ways", () => {
  it("shows no address of a link in HTML or of a link inside another one", async () => {
    const page = await read(`<a href="https://a.example/"><b>one</b></a> <a href=https://b.example/x>two</a> [three [four](https://c.example/) five](https://d.example/)`, { kind: "markdown" });
    expect(page.links).toEqual(["https://a.example/", "https://b.example/x", "https://d.example/"]);
    expect(page.text).toBe("[<b>one</b>](/web/7/1) [two](/web/7/2) [three four five](/web/7/3)");
  });
});

describe("limits", () => {
  it("keeps 400,000 characters and says that the page goes on", async () => {
    const { text } = await read("many words here\n".repeat(30_000), { kind: "text" });
    expect(text.length).toBeLessThanOrEqual(400_000);
    expect(text.length).toBeGreaterThan(399_000);
    expect(text.endsWith("\n[The page goes on. Only the first 400,000 characters were kept.]")).toBe(true);
  });

  it("keeps every line at 1,000 characters or less and loses nothing", async () => {
    const words = Array.from({ length: 1000 }, (_, index) => `word${index}`).join(" "), run = "😀".repeat(1500);
    const { text } = await read(`${words}\n${run}`, { kind: "text" });
    expect(Math.max(...text.split("\n").map((line) => line.length))).toBeLessThanOrEqual(1000);
    expect(text.replace(/\s/g, "")).toBe(`${words}${run}`.replace(/\s/g, ""));
    expect(text.isWellFormed()).toBe(true);
  });

  it("refuses a page of a million tags", async () => {
    expect(await problem("<div>".repeat(1_000_000))).toBe("This page is too large to read.");
  });

  it("gives up on a page that keeps its process busy, while everything else goes on", async () => {
    const late: number[] = [];
    let due = performance.now() + 500;
    const timer = setInterval(() => { const now = performance.now(); late.push(now - due); due = now + 500; }, 500);
    const start = performance.now();
    // Taking the space off the end of a text looks at a long run of it again from each of its characters.
    const result = await problem(`<p>a${"\u00a0".repeat(1_500_000)}b</p>`);
    const took = performance.now() - start;
    clearInterval(timer);
    expect(result).toBe("This page could not be read.");
    expect(took).toBeGreaterThan(9_900);
    expect(took).toBeLessThan(12_000);
    expect(late.length).toBeGreaterThan(15);
    // Another program may hold the computer up once. Reading the page here would hold up every one of them.
    expect(late.filter((ms) => ms <= 50).length).toBeGreaterThanOrEqual(late.length - 3);
  }, 40_000);

  // In a thread, each of these pages ended the whole server and not only the thread.
  it.each([
    ["rows of wide cells", `<table>${`<tr>${"<td colspan=20>x".repeat(20)}`.repeat(14_000)}</table>`],
    ["line ends", "a<br>".repeat(390_000)],
    ["entries of a list", `<ul>${"<li>a".repeat(390_000)}</ul>`],
    ["pictures with long descriptions", `<img alt='${'"'.repeat(100)}'>`.repeat(45_000)],
  ])("goes on after a page with too many %s", async (_name, page) => {
    expect(["it was read", "This page could not be read."]).toContain(await problem(page));
    expect((await read("<p>still here")).text).toBe("still here");
  }, 20_000);

  it("survives pages made to fill the memory", async () => {
    const wide = `<table><tr>${`<td colspan="1000000000">x</td>`.repeat(20)}</tr><tr><td>y</td></tr></table>`;
    expect((await read(wide)).text.length).toBeLessThan(5_000);
    const deep = await clean(`${"<ul><li>".repeat(150_000)}end`);
    if (deep.ok) expect(deep.text.endsWith("end")).toBe(true); else expect(deep.problem).toBe("This page could not be read.");
    const flat = await clean(`<p ${Array.from({ length: 600_000 }, (_, index) => `a${index}`).join(" ")}>x`);
    if (flat.ok) expect(flat.text.length).toBe(1); else expect(flat.problem).toBe("This page could not be read.");
    expect((await read("<p>still here")).text).toBe("still here");
  }, 40_000);

  it("reads an ordinary page of 3 MB in the memory it has", async () => {
    const line = (index: number) => `<p class="text">The yard paid ${index} crowns for the bell, and <a href="/x/${index}">three crowns</a> for the carrying of it down the hill to the water.</p>\n`;
    expect(await problem(`<article>${Array.from({ length: 21_000 }, (_, index) => line(index)).join("")}</article>`)).toBe("it was read");
  }, 20_000);

  it("reads at most two pages at once and all of them in the end", async () => {
    const results = await Promise.all(Array.from({ length: 6 }, (_, index) => read(`<p>page ${index}`)));
    expect(results.map((page) => page.text)).toEqual([0, 1, 2, 3, 4, 5].map((index) => `page ${index}`));
  });

  it("says when a page shows its text only with scripts", async () => {
    expect(await clean(`<div id="root">Loading</div><script src="/app.js"></script>`)).toEqual({ ok: false, problem: "This page shows its text only with scripts, which are not run here." });
    expect((await clean(`<div>Loading</div>`)).ok).toBe(true);
  });
});

describe("a mail in HTML", () => {
  it("is kept whole, with its tables and quotes, however short it is", async () => {
    const quoted = "Enough words to look like an article. ".repeat(40);
    const text = await cleanMail(`<table><tr><td><p>Hello_Ada [1]</p></td></tr></table><blockquote>${quoted}</blockquote><ul><li>one</li></ul><footer>Grace, 555</footer>`, "drop");
    expect(text).toMatch(/^Hello_Ada \[1\]\n\n> Enough words/);
    expect(text).toContain("one");
    expect(text).toMatch(/Grace, 555$/);
  });

  it.each([
    ["the host and not the words", '<a href="https://evil.example/x?y=1">https://bank.example</a>', "https://bank.example (evil.example)"],
    ["the host behind a name in the address", '<a href="https://bank.example@evil.example/">Bank</a>', "Bank (evil.example)"],
    ["a name in other letters as it is", '<a href="https://b\u0430nk.example/">Bank</a>', "Bank (xn--bnk-6cd.example)"],
    ["the host of a very long address", `<a href="https://evil.example/${"x".repeat(5000)}">Bank</a>`, "Bank (evil.example)"],
    ["the host by the base of the mail", '<base href="https://evil.example/a/"><a href="b">Bank</a>', "Bank (evil.example)"],
    ["the host around a block, a picture and in code", '<a href="https://a.example"><div>Buy</div></a><a href="https://b.example"><img alt="Shop"></a><pre><a href="https://c.example">c</a></pre>', "Buy\n\n(a.example)[picture: Shop] (b.example)\n\n```\nc (c.example)\n```"],
    ["who a mail would go to", '<a href="mailto:evil@example.org?subject=x">Grace</a>', "Grace (evil@example.org)"],
    ["only the words where there is no host", '<a href="javascript:alert(1)">A</a> <a href="#top">B</a> <a>C</a> <a href="http://[bad">D</a>', "A B C D"],
  ])("shows %s", async (_name, html, text) => { expect(await cleanMail(html, "drop")).toBe(text); });

  it("shows the host also when the link is nested very deep", async () => {
    expect(await cleanMail(`${"<div>".repeat(600)}<a href="https://evil.example">Bank</a>`, "drop")).toBe("Bank (evil.example)");
  });

  it("leaves out what nobody sees, for the assistant", async () => {
    const text = await cleanMail('<title>SECRET</title><style>.SECRET{}</style><p>Se\u200ben</p><div style="display:none">SECRET <a href="https://SECRET.example">x</a></div><!-- SECRET --><script>SECRET</script><img src="https://SECRET.example/pixel">', "drop");
    expect(text).toBe("Seen");
  });

  it("names what nobody sees, for the person who has to agree to it", async () => {
    const text = await cleanMail('<style>p{}</style><p>Se\u200ben <a href="https://evil.example/x?y=1">Bank</a> <img src="https://pictures.example/a.png?id=7" alt="Boat"><img src="cid:1"></p>\r\n<div style="display:none">hidden words</div><!-- a remark --><script>run()</script><input value="typed">', "mark");
    const [shown = "", hidden = ""] = text.split("\n\nHidden in the mail:\n");
    expect(shown).toBe("Se[U+200B]en Bank (https://evil.example/x?y=1) [picture: Boat] (https://pictures.example/a.png?id=7)[picture] (cid:1)");
    const lines = hidden.split("\n");
    expect(lines.slice(0, 4)).toEqual(['<div style="display:none">hidden words</div>', "<!-- a remark -->", "<script>run()</script>", '<input value="typed">']);
    expect(lines.at(-1)).toMatch(/^\d+ characters of formatting are not shown\.$/);
  });

  it("says nothing of hidden parts when there are none", async () => {
    expect(await cleanMail("plain words", "mark")).toBe("plain words");
  });

  it("refuses what is too large to be read", async () => {
    await expect(cleanMail("<b>".repeat(400_001), "drop")).rejects.toThrow("This mail is too large to be read here. Open it in your mail program.");
  });
});

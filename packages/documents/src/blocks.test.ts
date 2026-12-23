import { describe, expect, it } from "vitest";
import { blocksOf, isDrawn, markdownReader, safeLink, simpleTagsOnly } from "./blocks.ts";

const texts: Record<string, string> = {
  "headings": "# A\n\nB\n\nUnder\n=====\n## C ##\ntext right behind\n",
  "nested lists": "- a\n  - b\n    1. c\n\n       more of c\n- d\n\n\n1. x\n2. y",
  "a table": "| a | b |\n|---|:-:|\n| 1 | 2 |\n| 3 |\n\nAfter",
  "a quote with a list": "> A quote\n> - one\n> - two\ngoes on\n\nAfter\n",
  "code with marks inside": "Before\n\n```md\n---\n$$\nx\n$$\n\n\n# no heading\n```\n---\n",
  "code that is not closed": "~~~ JS title\nlet a;\n\n\n",
  "indented code": "Text\n\n    one\n\n    two\n\n\nText",
  "maths in both forms": "$$\na < b\n\nc\n$$\n\nIn a line $x^2$ and \\(y\\).\n\\[\nz\n\\]\n\nend",
  "raw HTML": "<div class=\"a\">\n<b>x</b>\n</div>\n\n<!-- one\n\ntwo -->\n\na<br>b\n",
  "lines and definitions": "[a]: https://example.org 'A'\n\n[a] and [b]\n\n***\n[b]: /b\nend",
  "empty lines and blanks": "\n  \n\none  \ntwo  \n \t \n\n   three\n\n\n",
  "other writing": "# \u00dcber \ud83d\ude00\n\n\u65e5\u672c\u8a9e \ud83d\ude00\n\n- \ud83d\ude00\n\n```\n\ud83d\ude00\n```",
  "nothing": "",
};

describe("the blocks of a document", () => {
  for (const [name, text] of Object.entries(texts)) {
    it(`finds ${name} where they stand`, () => {
      const drawn = markdownReader({ image: () => "" }).lexer(text).filter(isDrawn), blocks = blocksOf(text);
      expect(blocks).toHaveLength(drawn.length);
      let at = 0;
      blocks.forEach(({ from, to }, index) => {
        // Only empty lines and definitions of links lie between blocks.
        expect(text.slice(at, from).replace(/^\[\w\]: .*$/gm, "").trim()).toBe("");
        expect(from).toBeGreaterThanOrEqual(at);
        const source = text.slice(from, to);
        expect(drawn[index]?.raw.startsWith(source)).toBe(true);
        expect(drawn[index]?.raw.slice(source.length).trim()).toBe("");
        expect(source).not.toMatch(/\n\s*$/);
        at = to;
      });
      expect(text.slice(at).replace(/^\[\w\]: .*$/gm, "").trim()).toBe("");
    });
  }
  it("says what they are and where", () => {
    expect(blocksOf("# A\n\nB\n")).toEqual([{ kind: "heading", from: 0, to: 3, text: "A", level: 1 }, { kind: "paragraph", from: 5, to: 6, text: "B" }]);
    expect(blocksOf("- a\n\n> b\n\n|a|\n|-|\n\n---\n\n<div>\n").map(({ kind }) => kind)).toEqual(["list", "quote", "table", "rule", "html"]);
  });
  it("gives code and formulas without their marks", () => {
    expect(blocksOf("```JS title\n---\n```")).toEqual([{ kind: "code", from: 0, to: 19, text: "---", language: "js" }]);
    expect(blocksOf("$$\nx\n$$")).toEqual([{ kind: "maths", from: 0, to: 7, text: "x" }]);
  });
  it("keeps the places right where the library adds or leaves out line ends", () => {
    const sources = (text: string): string[] => blocksOf(text).map(({ from, to }) => text.slice(from, to));
    expect(sources("a \\[b\nc\n\n# d\n")).toEqual(["a \\[b\nc", "# d"]);
    expect(sources("*\\[b\n$$$ c\n\n\n- d\n\n    e")).toEqual(["*\\[b\n$$$ c", "- d\n\n    e"]);
    expect(sources("a  \r\nb\r\n\r\n# c\r\n\r\n```\r\nd\r\n```\r\n")).toEqual(["a  \r\nb", "# c", "```\r\nd\r\n```"]);
  });
  it("keeps the places right behind text that is too much to read", () => {
    const text = `Before.\n\n${">".repeat(5000)} end\n\nAfter.\n`, blocks = blocksOf(text);
    expect(blocks[0]).toMatchObject({ from: 0, to: 7 });
    expect(text.slice(blocks.at(-1)?.from, blocks.at(-1)?.to)).toMatch(/After\.$/);
  });
});

const image = (): string => "[picture]";
const drawnWith = (text: string, html?: (source: string) => string): string => {
  const reader = markdownReader(html ? { image, html } : { image });
  return reader.parser(reader.lexer(text));
};

describe("raw HTML where no sanitiser follows", () => {
  const hostile = ["<br onclick=x>", "<a href=\"file://x\">", "<form>", "<meta http-equiv=refresh>", "<b style=\"position:fixed\">", "<script>", "<img src=x onerror=alert(1)>", "<!-- x -->", "<?x ?>"];
  it("keeps a simple tag and escapes everything else", () => {
    expect(drawnWith("a<br>b", simpleTagsOnly)).toBe("<p>a<br>b</p>\n");
    expect(drawnWith("<kbd>A</kbd> x<BR/>", simpleTagsOnly)).toBe("<p><kbd>A</kbd> x<BR/></p>\n");
    for (const tag of hostile) {
      const drawn = drawnWith(`a ${tag} b`, simpleTagsOnly);
      expect(drawn).toContain("a &lt;");
      expect(drawn.replace(/<\/?p>/g, "")).not.toContain("<");
      expect(simpleTagsOnly(`<br>${tag}`)).not.toContain("<");
      expect(simpleTagsOnly(`${tag}<br>`)).not.toContain("<");
    }
  });
  it("passes it on as it was without `html`", () => {
    for (const tag of ["<br>", ...hostile]) expect(drawnWith(`a ${tag} b`)).toBe(`<p>a ${tag} b</p>\n`);
    expect(drawnWith("<form>\n<b>x</b>\n</form>")).toBe("<form>\n<b>x</b>\n</form>");
  });
  it("escapes the beginning of a tag between tags whose content the library leaves alone", () => {
    // The browser would take the end of the next tag for the end of this one.
    for (const around of ["kbd", "code", "pre", "script"]) {
      expect(drawnWith(`a <${around}><img src=x onerror=alert(1) </${around}>`, simpleTagsOnly)).toContain("&lt;img src=x onerror=alert(1) ");
      expect(drawnWith(`a <${around}>&lt;img src=x&gt;</${around}>`, simpleTagsOnly)).toContain("&lt;img src=x&gt;");
    }
  });
  it("lets no other tag through, however the pieces are put together", () => {
    const pieces = ["<kbd>", "</kbd>", "<pre>", "</pre>", "<script>", "</script>", "<img src=x onerror=a() ", "<a href='", "javascript:a()", "\"", "'", ">", "<", "/>", "<!--", "-->", "<b", "[", "](", ")", "![", "`", "```", "\n", "\n\n", "- ", "> ", "|", "|-|\n", "*", "~~", "$", "$$", "\\(", "\\)", "\\", "&lt;", "&", " ", "x", "https://a.b/", "[x]: "];
    const ours = /<\/?(?:p|h[1-6]|blockquote|ul|li|pre|em|strong|del|table|thead|tbody|hr)>|<\/?(?:br|b|kbd)\s*\/?>|<\/(?:ol|code|a|span|div|tr|th|td)>|<(?:ol(?: start="\d+")?|tr|t[hd](?: align="\w+")?|code(?: class="language-[^"<>]*")?|span class="nh-(?:math|plain)"|div class="nh-math-block"|a(?: href="(?:https?|mailto):[^"<>]*")? title="[^"<>]*")>/gi;
    let seed = 7;
    const next = (below: number): number => (seed = (seed * 48271) % 2147483647) % below;
    for (let round = 0; round < 20_000; round++) {
      const text = Array.from({ length: 2 + next(14) }, () => pieces[next(pieces.length)]).join("");
      const left = drawnWith(text, simpleTagsOnly).replace(ours, "");
      if (/[<>]/.test(left)) expect.fail(`${JSON.stringify(text)} leaves ${left}`);
    }
  });
});

describe("links", () => {
  it("lead only to addresses that open elsewhere", () => {
    for (const address of ["javascript:alert(1)", "JaVaScRiPt:alert(1)", " javascript:x", "java\nscript:x", "data:text/html,x", "/api/session", "//example.org", "file:///etc/passwd"]) expect(safeLink(address)).toBeNull();
    for (const text of ["[x](javascript:a)", "[x](file://x)", "[x](&#106;avascript:a)", "[x](<java\tscript:a>)", "<javascript:a>", "[x][y]\n\n[y]: javascript:a"]) expect(drawnWith(text, simpleTagsOnly)).not.toContain("href");
    expect(drawnWith("[x](https://a.b/\"onclick=c 'd\"e')", simpleTagsOnly)).toBe("<p><a href=\"https://a.b/%22onclick=c\" title=\"d&quot;e\">x</a></p>\n");
  });
});

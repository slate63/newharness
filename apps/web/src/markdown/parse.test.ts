import { describe, expect, it } from "vitest";
import { fenceClosed, imageAsLink, parseBlocks, safeLink } from "./parse.ts";

const html = (text: string): string => parseBlocks(text, false).map((block) => (block.type === "html" ? block.html : `[code ${block.language}]`)).join("");

describe("links and pictures", () => {
  it("keeps only addresses that open elsewhere", () => {
    expect(safeLink("https://example.org/a")).toBe("https://example.org/a");
    for (const address of ["javascript:alert(1)", "data:text/html,x", "/api/session", "//example.org", "file:///etc/passwd", "vbscript:x"]) expect(safeLink(address)).toBeNull();
    expect(html("[x](javascript:alert(1))")).toBe("<p>x</p>\n");
  });
  it("keeps the path of a file a link names, but as no address", () => {
    expect(html("[the table](/workspace/a.csv)")).toBe('<p><a title="/workspace/a.csv">the table</a></p>\n');
    expect(html('[x](<a "b.csv>)')).toBe('<p><a title="a &quot;b.csv">x</a></p>\n');
    for (const address of ["//example.org/a", "#part", "data:text/html,x"]) expect(html(`[x](${address})`)).toBe("<p>x</p>\n");
  });
  it("never writes a picture, only a link to it", () => {
    expect(html("![a chart](https://tracker.example/p.png)")).toBe('<p><a href="https://tracker.example/p.png">Image: a chart</a></p>\n');
    expect(imageAsLink("data:image/png;base64,AA", '"><script>')).toBe("Image: &quot;&gt;&lt;script&gt;");
  });
});

describe("maths", () => {
  it("recognises the usual marks", () => {
    expect(html("Given $x^2$ and \\(y\\).")).toBe('<p>Given <span class="nh-math">x^2</span> and <span class="nh-math">y</span>.</p>\n');
    expect(html("$$\na < b\n$$")).toBe('<div class="nh-math-block">a &lt; b</div>');
    expect(html("\\[\nx\n\\]")).toBe('<div class="nh-math-block">x</div>');
  });
  it("leaves money and code alone", () => {
    expect(html("It costs $5 or $10 today.")).toBe("<p>It costs $5 or $10 today.</p>\n");
    expect(html("`$x$`")).toBe("<p><code>$x$</code></p>\n");
  });
});

describe("blocks", () => {
  it("separates code from text and says whether it is finished", () => {
    expect(parseBlocks("Hi\n\n```mermaid\ngraph TD", true)).toMatchObject([{ type: "html" }, { type: "code", language: "mermaid", text: "graph TD", complete: false }]);
    expect(parseBlocks("```mermaid\ngraph TD\n```", true)).toMatchObject([{ complete: true }]);
    expect(parseBlocks("```js\nx", false)).toMatchObject([{ complete: true }]);
  });
  it("knows a closing fence from a fence inside", () => {
    expect(fenceClosed("````md\n```\ninner\n```")).toBe(false);
    expect(fenceClosed("````md\n```\n````")).toBe(true);
    expect(fenceClosed("```")).toBe(false);
    expect(fenceClosed("    indented")).toBe(true);
  });
  it("keeps earlier blocks unchanged while text is added", () => {
    const before = parseBlocks("One.\n\nTwo", true);
    const after = parseBlocks("One.\n\nTwo and more", true);
    expect(after[0]).toEqual(before[0]);
  });
});

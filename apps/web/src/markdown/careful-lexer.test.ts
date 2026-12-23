import { describe, expect, it } from "vitest";
import { speakableEnd, speakableText } from "../conversation/history.ts";
import { piecesOf } from "../voice/pieces.ts";
import { type Block, parseBlocks } from "./parse.ts";
import { restAfter } from "./rest.ts";

const longest = 200_000;
const fill = (unit: string, length = longest): string => unit.repeat(Math.ceil(length / unit.length)).slice(0, length);
const drawnIn = (blocks: Block[]): string => blocks.map((block) => (block.type === "html" ? block.html : block.text)).join("\n");
const draw = (text: string): string => drawnIn(parseBlocks(text, false));

/** Written to keep a reader busy: most of these took seconds or minutes before, or threw. */
const hostile: Record<string, string> = {
  "quotes in quotes": fill(">"),
  "quotes that go on without a mark": fill(`${"> ".repeat(20)}a\nb\n`),
  "lists in lists": fill("- - - a\nb\n"),
  "deep lists": fill(`${"- ".repeat(100)}a\nb\n`),
  "one endless entry": `- - - - - a\n${fill("b\n", longest - 20)}`,
  "opened formulas in lines": fill("\\[\n"),
  "dollars in lines": fill("$$\n"),
  "opened formulas in a line": fill("\\("),
  "dollars and ticks": fill("$", longest / 2) + fill("`", longest / 2),
  "a wide table with short rows": `${"|a".repeat(5000)}\n${"|-".repeat(5000)}\n${fill("|a\n", longest - 20_002)}`,
  "many tables with short rows": fill(`${"|a".repeat(140)}\n${"|-".repeat(140)}\n${"|a\n".repeat(140)}\n`),
  "an address drawn again and again": `[a]: http://a/${"b".repeat(longest / 2)}\n\n${fill("[a] ", longest / 2 - 20)}`,
  "emphasis in emphasis": fill("*(", longest / 2) + fill(")*", longest / 2),
  "pictures in pictures": fill("![", longest / 2) + fill("](a)", longest / 2),
  "stars behind stops": fill(`${"a.*".repeat(300)}\n\n`),
  "figures and lines": fill(`${"_1.".repeat(1000)}\n\n`),
  "lines of a table that is none": fill("|-\n|\n"),
  "backslashes behind brackets": fill("![", longest / 2) + fill("\\", longest / 2),
  "tags in tags": fill("<", longest / 2) + fill("a>", longest / 2),
  "opened tags": fill("<a"),
  "opened links": fill("[a]("),
  "opened fences": fill("```\n~~~\n"),
  "empty lines": fill("\n"),
  "many formulas": fill("$x^2+y$ "),
};

describe("text that was written to be slow", () => {
  // The time is far above what a slow computer needs, and far below what the worst of these took.
  for (const [name, text] of Object.entries(hostile)) {
    it(`draws ${name}`, { timeout: 5000 }, () => {
      const began = performance.now();
      expect(text.length).toBeLessThanOrEqual(longest);
      expect(draw(text).length).toBeLessThan(30 * longest);
      expect(performance.now() - began).toBeLessThan(5000);
    });
    it(`reads ${name} aloud`, { timeout: 10_000 }, () => {
      const began = performance.now();
      piecesOf(text);
      speakableText(text, "Code");
      speakableEnd(text, 0);
      expect(performance.now() - began).toBeLessThan(10_000);
    });
  }
  it("shows what goes too far as it was written", () => {
    const quotes = `Before.\n\n${">".repeat(5000)} end`;
    expect(draw(quotes)).toContain("<p>Before.</p>");
    expect(draw(quotes)).toContain(" end");
    const table = `${"|a".repeat(500)}\n${"|-".repeat(500)}\n${"|b\n".repeat(500)}`;
    expect(draw(table)).toBe(`<span class="nh-plain">${table.trimEnd()}</span>`);
    const passage = "*a <b ".repeat(20_000).trimEnd();
    expect(draw(`${passage}\n\n*After*`)).toBe(`<p><span class="nh-plain">${passage.replaceAll("<", "&lt;")}</span></p>\n\n<p><em>After</em></p>\n`);
    const formula = `$${"x".repeat(6000)}$`;
    expect(draw(formula)).toBe(`<p><span class="nh-plain">${formula}</span></p>\n`);
  });
  it("says the words of what is shown as it was written", () => {
    expect(piecesOf(`${">".repeat(5000)} end`).at(-1)?.text).toMatch(/end$/);
  });
  it("loses none of the lines behind the limit", () => {
    const drawn = draw(Array.from({ length: 20_000 }, (_, line) => `\\[ ${line};`).join("\n"));
    expect([...drawn.matchAll(/\[ (\d+);/g)].map(([, line]) => Number(line))).toEqual(Array.from({ length: 20_000 }, (_, line) => line));
  });
});

describe("ordinary replies", () => {
  it("draws a long one without reaching a limit", () => {
    const part = "## A heading\n\nOne *two* **three** `four` [five](https://example.org/a), $x^2$ and \\(y\\) for $5.\nA second line.\n\n- a\n  - b\n    1. c\n\n> A quote\n> goes on\n\n| a | b | c |\n|---|:-:|---|\n| 1 | 2 | 3 |\n| 4 |\n\n$$\nx\n$$\n\n```js\nlet a;\n```\n\n[a]\n\n";
    const definition = "[a]: https://example.org/b 'B'\n", times = 800;
    const withoutKeys = (text: string): object[] => parseBlocks(text, false).map(({ key: _, ...block }) => block);
    const once = withoutKeys(part + definition), many = withoutKeys(part.repeat(times) + definition);
    expect(part.length * times).toBeGreaterThan(180_000);
    expect(JSON.stringify(once)).not.toContain("nh-plain");
    expect(many).toEqual(Array.from({ length: times }, () => once).flat());
  });
  it("draws a long printout with lines of dashes as code", () => {
    const printout = `${`${"-".repeat(80)}\n+${"-".repeat(40)}+\n- one\n| two | 1.5 |\n`.repeat(1000)}`;
    expect(parseBlocks(`Before.\n\n\`\`\`\n${printout}\`\`\`\n\nAfter.`, false)).toMatchObject([{ html: "<p>Before.</p>\n" }, { type: "code", text: printout.trimEnd() }, { html: "<p>After.</p>\n" }]);
  });
  it("finds formulas where they end", () => {
    expect(draw("$$\na\n\nb\n$$ \nc")).toBe('<div class="nh-math-block">a\n\nb</div>\n<p>c</p>\n');
    expect(draw("a $$b$$ c")).toBe('<p>a\n\n<span class="nh-math">b</span> c</p>\n');
    expect(draw("\\[ a \\] b \\]\nc")).toBe('<div class="nh-math-block">a \\] b</div>\n<p>c</p>\n');
    expect(draw("a \\(b\nc\\) d")).toBe("<p>a (b\nc) d</p>\n");
    expect(draw("a \\[b\\] \\(\\) c")).toBe('<p>a\n\n<span class="nh-math">b</span> () c</p>\n');
  });
});

describe("a growing text", () => {
  it("rests longer the longer it takes to draw", () => {
    expect(restAfter(5)).toBe(0);
    expect(restAfter(100)).toBe(400);
    expect(restAfter(60_000)).toBe(3000);
  });
});

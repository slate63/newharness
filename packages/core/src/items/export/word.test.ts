import { unzipSync } from "fflate";
import { describe, expect, it } from "vitest";
import { png } from "../../../../../tests/fixtures/pictures.ts";
import { extractText } from "../../knowledge/extract.ts";
import { type ExportInput, runExport } from "./run-export.ts";
import { word } from "./word.ts";

const input = (content: string, change: Partial<ExportInput> = {}): ExportInput => ({ type: "markdown", title: "Plan", language: "", content, format: "docx", paper: "a4", pictures: [], today: "2026-12-23", ...change });
/** The file made of a text: its parts, what it says, and what it lacks. */
async function made(content: string, change?: Partial<ExportInput>) {
  const { bytes, lost } = await word(input(content, change));
  const parts = Object.fromEntries(Object.entries(unzipSync(bytes)).map(([name, part]) => [name, new TextDecoder().decode(part)]));
  const read = await extractText(bytes, "a.docx");
  return { parts, everything: Object.values(parts).join("\n"), body: parts["word/document.xml"] ?? "", notes: parts["word/footnotes.xml"] ?? "", links: parts["word/_rels/document.xml.rels"] ?? "", text: read.kind === "text" ? read.text : "", lost };
}
const words = (xml: string): string => xml.split(/<[^>]+>/).join("");
const count = (text: string, piece: string): number => text.split(piece).length - 1;

describe("a document as a Word file", () => {
  it("is made in the process that makes files, under the title of the item", async () => {
    const { bytes, ...file } = await runExport(input("# One\n\ntwo\n", { title: "Plán" }), () => undefined);
    expect(file).toEqual({ name: "Plán.docx", mediaType: "application/vnd.openxmlformats-officedocument.wordprocessingml.document", lost: [] });
    expect(await extractText(bytes, "a.docx")).toEqual({ kind: "text", text: expect.stringMatching(/^# One\s+two/) });
  });

  it("holds headings, lists, a table whose head repeats, and code with its lines", async () => {
    const { text, body, lost } = await made("# One\n\n## Two\n\n### Three\n\nA **bold** word\n\n1. first\n2. second\n   - inner\n\n- [x] done\n\n| Item | Cost |\n|---|--:|\n| Tea | 3 |\n\n```js\nlet a;\n  let b;\n```\n");
    expect(text).toMatch(/# One\s+## Two\s+### Three\s+A bold word/);
    expect(text).toMatch(/Item\s+\| Cost\s+\|\s+Tea\s+\| 3\s+\|/);
    expect(text).toContain("let a;\n  let b;");
    expect(text).toContain("☑ done");
    expect(count(body, "<w:tblHeader/>")).toBe(1);
    expect(body).toContain('<w:ilvl w:val="1"/>');
    expect(lost).toEqual([]);
  });

  it("has the paper that was asked for, the number of the page at its foot, and the title of the item", async () => {
    const { body, parts } = await made("a", { title: "Tea & cake" });
    expect(body).toMatch(/<w:pgSz w:w="11906" w:h="16838"/);
    expect((await made("a", { paper: "letter" })).body).toMatch(/<w:pgSz w:w="12240" w:h="15840"/);
    expect(parts["word/footer1.xml"]).toContain("PAGE");
    expect(parts["docProps/core.xml"]).toContain("<dc:title>Tea &amp; cake</dc:title>");
    expect(parts["docProps/core.xml"]).not.toContain("Un-named");
  });

  it("can be made of an empty text and of one with signs that no Word file may hold", async () => {
    expect((await made("")).body).toContain("<w:p");
    const { everything, text } = await made("a\u0000b\u000bc\uffff", { title: "x\u0001y" });
    for (const sign of ["\u0000", "\u0001", "\u000b", "\uffff"]) expect(everything).not.toContain(sign);
    expect(text).toMatch(/a.?b/);
  });
});

describe("footnotes in a Word file", () => {
  it("stand at the foot of the page, also one that is only an address", async () => {
    const { body, notes, text } = await made("One[^1] and two[^Two].\n\n[^1]: The **first**.\n\n    It goes on.\n[^two]: https://example.com/a\n\nEnd.\n");
    expect(count(body, "<w:footnoteReference ")).toBe(2);
    expect(words(notes)).toMatch(/The first\.\s*It goes on\..*https:\/\/example\.com\/a/);
    expect(text).not.toContain("[^");
    expect(text).toContain("End.");
  });

  it("are named by their number when they are used again", async () => {
    const { body } = await made("One[^a] two[^b] three[^a].\n\n[^a]: A\n[^b]: B\n");
    expect(count(body, "<w:footnoteReference ")).toBe(2);
    expect(body).toMatch(/three<\/w:t><\/w:r><w:r><w:rPr><w:vertAlign w:val="superscript"\/><\/w:rPr><w:t[^>]*>1</);
  });

  it("stay in the text where nothing refers to them, and code stays code", async () => {
    const { text, body } = await made("See `[^1]`.\n\n[^1]: Nobody asks for this.\n\n```\n[^2]: code\n```\n\nx[^3]\n");
    expect(body).not.toContain("<w:footnoteReference ");
    expect(text).toContain("See [^1].");
    expect(text).toContain("[^1]: Nobody asks for this.");
    expect(text).toContain("[^2]: code");
    expect(text).toContain("x[^3]");
  });
});

describe("formulas in a Word file", () => {
  it("are equations that can be edited", async () => {
    const { body, lost } = await made("So $x^2$ and\n\n$$\n\\frac{a < b}{2}\n$$\n");
    expect(count(body, "<m:oMath>")).toBe(2);
    expect(body).toContain("<m:sSup>");
    expect(body).toMatch(/<m:f>.*&lt;.*<\/m:f>/);
    expect(lost).toEqual([]);
  });

  it("stand as their source when Word cannot take them, and are counted", async () => {
    const one = await made("a $\\nosuchcommand$ b");
    expect(one.body).not.toContain("<m:oMath>");
    expect(one.body).toMatch(/Courier New.*\\nosuchcommand/);
    expect(one.lost).toEqual(["1 formula is shown as its source."]);
    const three = await made("$\\nosuch$ $\\nosuch$ $x$\n\n[^1]: And $\\nosuch$\n\nWord[^1]");
    expect(three.lost).toEqual(["3 formulas are shown as their source."]);
  });

  it("stand as their source when they are nested too deep for a program to open", async () => {
    const { body, lost } = await made(`$${"\\sqrt{".repeat(400)}x${"}".repeat(400)}$`);
    expect(body).not.toContain("<m:oMath>");
    expect(lost).toEqual(["1 formula is shown as its source."]);
  });
});

describe("what a Word file never does", () => {
  it("has no address that opens by itself, and links only where a browser may go", async () => {
    const { everything, links, text, parts } = await made('[x](javascript:alert(1)) ![p](https://example.com/a.png) ![q](file:///etc/a.png) [m](mailto:a@example.com) <a href="file://x">y</a> <img src="https://example.com/b.png">');
    expect(everything).not.toContain("javascript:");
    const outside = [...links.matchAll(/<Relationship [^>]*TargetMode="External"[^>]*>/g)].map(([tag]) => [/relationships\/(\w+)"/.exec(tag)?.[1], /Target="([^"]*)"/.exec(tag)?.[1]]);
    expect(outside).toEqual([["hyperlink", "https://example.com/a.png"], ["hyperlink", "mailto:a@example.com"]]);
    expect(Object.keys(parts).filter((name) => name.startsWith("word/media/"))).toEqual([]);
    expect(text).toContain('<a href="file://x">y</a>');
    expect(text).toContain('<img src="https://example.com/b.png">');
    expect(text).toMatch(/x p q m/);
  });

  it("keeps simple tags, and shows other HTML as it was written", async () => {
    const { body, text, lost } = await made("a<br>b <sub>c</sub>\n\n<div class=x>\nd\n</div>\n");
    expect(body).toContain("<w:br/>");
    expect(body).toContain('<w:vertAlign w:val="subscript"/>');
    expect(text).toContain("<div class=x>\nd\n</div>");
    expect(lost).toEqual(["Some HTML is shown as its source."]);
  });

  it("ends a tag that was left open with its block", async () => {
    const { body } = await made("a <b>bold <sub>low\n\nplain\n\n<b>\n\nlast\n");
    for (const plain of ["plain", "last"]) expect(body).toMatch(new RegExp(`<w:r><w:t[^>]*>${plain}<`));
  });
});

describe("diagrams in a Word file", () => {
  const drawing = (name: string) => `\`\`\`mermaid\ngraph ${name}\n\`\`\`\n`;
  it("are pictures, each in its place, that fit on the page", async () => {
    const { body, parts, lost, text } = await made(`${drawing("A")}\nbetween\n\n${drawing("B")}`, { pictures: [png(400, 200), png(1000, 4000)] });
    expect(Object.keys(parts).filter((name) => name.endsWith(".png"))).toHaveLength(2);
    const sizes = [...body.matchAll(/<wp:extent cx="(\d+)" cy="(\d+)"/g)].map(([, width, height]) => [Number(width) / 9525, Number(height) / 9525]);
    // They are drawn at twice their size.
    expect(sizes[0]).toEqual([200, 100]);
    expect(sizes[1]?.[1]).toBeLessThan(900);
    expect(Number(sizes[1]?.[1]) / Number(sizes[1]?.[0])).toBeCloseTo(4, 1);
    expect(body.indexOf("<wp:extent")).toBeLessThan(body.indexOf("between"));
    expect(text).not.toContain("graph");
    expect(lost).toEqual([]);
  });

  it("stand as their source when there is no picture", async () => {
    const { text, lost } = await made(`${drawing("A")}\n${drawing("B")}\n- x\n\n  ${drawing("C").replaceAll("\n", "\n  ")}`, { pictures: [new Uint8Array(0), png(4, 4)] });
    expect(text).toContain("graph A");
    expect(text).not.toContain("graph B");
    expect(text).toContain("graph C");
    // The one in the list is not drawn on the screen either.
    expect(lost).toEqual(["1 diagram is shown as its source."]);
    expect((await made(drawing("A") + drawing("B"))).lost).toEqual(["2 diagrams are shown as their source."]);
  });
});

describe("what Word itself cannot hold", () => {
  it("keeps a paragraph between two tables, or Word would join them", async () => {
    const table = "| a |\n|---|\n| b |\n";
    expect((await made(`${table}\n${table}`)).body).toMatch(/<\/w:tbl><w:p>.*<\/w:p><w:tbl>.*<\/w:tbl><w:p>/);
  });

  it("writes a table with more columns than Word takes as its source", async () => {
    const row = (cell: string, cells: number) => `|${` ${cell} |`.repeat(cells)}\n`;
    const table = (cells: number) => row("a", cells) + row("---", cells) + row("b", cells);
    expect((await made(table(63))).body).toContain("<w:tbl>");
    const { body, text, lost } = await made(table(64));
    expect(body).not.toContain("<w:tbl>");
    expect(text).toContain("| b | b |");
    expect(lost).toEqual(["1 table is shown as its source: Word takes at most 63 columns."]);
  });

  it("keeps lists that are nested deeper than Word counts", async () => {
    const { text, body } = await made(Array.from({ length: 14 }, (_, depth) => `${"  ".repeat(depth)}- level ${depth}`).join("\n"));
    expect(text).toContain("level 13");
    for (const [, level] of body.matchAll(/<w:ilvl w:val="(\d+)"/g)) expect(Number(level)).toBeLessThan(9);
  });
});

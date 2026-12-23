import { strFromU8, unzipSync } from "fflate";
import { describe, expect, it } from "vitest";
import { extractText } from "../../knowledge/extract.ts";
import { presentation } from "./presentation.ts";
import { fixedParts } from "./presentation-parts.ts";
import { type ExportInput, runExport } from "./run-export.ts";

const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==", "base64");
const input = (content: string, change: Partial<ExportInput> = {}): ExportInput => ({ type: "slides", title: "Plan", language: "", content, format: "pptx", paper: "a4", pictures: [], today: "2026-12-23", ...change });
const diagram = "```mermaid\ngraph TD; A-->B\n```";
const bullets = (count: number): string => Array.from({ length: count }, (_, index) => `- point ${index + 1}`).join("\n");

async function make(content: string, pictures: Uint8Array[] = []) {
  const made = await presentation(input(content, { pictures }));
  const packed = unzipSync(made.bytes);
  const text = Object.fromEntries(Object.entries(packed).filter(([name]) => !name.endsWith(".png")).map(([name, bytes]) => [name, strFromU8(bytes)]));
  const part = (name: string): string => text[name] ?? "";
  const relations = (number: number): string => part(`ppt/slides/_rels/slide${number}.xml.rels`);
  /** The name of the layout that a slide uses. */
  const layout = (number: number): string => /<p:cSld name="([^"]*)"/.exec(part(`ppt/${/slideLayouts\/slideLayout\d+\.xml/.exec(relations(number))?.[0]}`))?.[1] ?? "";
  return { ...made, packed, text, slide: (number: number) => part(`ppt/slides/slide${number}.xml`), relations, part, layout };
}
const words = (xml: string): string => [...xml.matchAll(/<a:t>([^<]*)<\/a:t>/g)].map(([, text]) => text).join("|");

/** Whether every tag is closed in its place, and every sign is one that XML allows. */
function isXml(xml: string): boolean {
  const open: string[] = [];
  // Each piece begins where a tag does, right after its first sign.
  for (const piece of xml.replace(/^<\?xml [^?]*\?>/, "").split("<").slice(1)) {
    const [tag, closing, name = "", empty] = /^(\/?)([\w:]+)(?: [\w:]+="[^"]*")*(\/?)>/.exec(piece) ?? [];
    if (tag === undefined || (closing && open.pop() !== name)) return false;
    if (!closing && !empty) open.push(name);
  }
  // eslint-disable-next-line no-control-regex
  return open.length === 0 && !/&(?!(?:amp|lt|gt|quot);)/.test(xml) && !/[\u0000-\u0008\u000b\u000c\u000e-\u001f\ufffe\uffff]/.test(xml);
}

describe("making a presentation", () => {
  it("makes a slide of each, with its title in a title placeholder", async () => {
    const { name, mediaType, lost, text, slide, layout } = await make("# Trip\n\nIn spring\n---\n# Budget\n- one\n---\n# Thanks");
    expect({ name, mediaType, lost }).toEqual({ name: "Plan.pptx", mediaType: "application/vnd.openxmlformats-officedocument.presentationml.presentation", lost: [] });
    expect(Object.keys(text)[0]).toBe("[Content_Types].xml");
    expect(Object.keys(text).filter((part) => part.startsWith("ppt/slides/slide"))).toEqual(["ppt/slides/slide1.xml", "ppt/slides/slide2.xml", "ppt/slides/slide3.xml"]);
    expect([1, 2, 3].map(layout)).toEqual(["Title slide", "Title and content", "Title only"]);
    expect([1, 2, 3].map((number) => /<p:ph type="(title|ctrTitle)"\/>[^]*?<a:t>([^<]*)/.exec(slide(number))?.slice(1))).toEqual([["ctrTitle", "Trip"], ["title", "Budget"], ["title", "Thanks"]]);
    expect(slide(2)).toContain('<p:ph idx="1"/>');
  });

  it("has every part that it names, and names every part", async () => {
    const { packed, text } = await make(`# A\n\n[x](https://example.com/)\n\nNotes:\nSay it\n---\n# B\n\n${diagram}`, [png]);
    const reached = new Set(["[Content_Types].xml"]);
    for (const [name, xml] of Object.entries(text)) {
      if (!name.endsWith(".rels")) continue;
      reached.add(name);
      const owner = name.replace("_rels/", "").replace(/\.rels$/, "");
      const named = [...xml.matchAll(/<Relationship Id="([^"]+)"[^>]* Target="([^"]+)"( TargetMode="External")?/g)];
      for (const [, , target = "", outside] of named) if (!outside) reached.add(new URL(target, `file:///${owner}`).pathname.slice(1));
      const ids = named.map(([, id]) => id);
      for (const [, used] of (text[owner] ?? "").matchAll(/ r:(?:id|embed)="([^"]+)"/g)) expect(ids).toContain(used);
    }
    expect([...reached].sort()).toEqual(Object.keys(packed).sort());
    for (const name of Object.keys(packed)) if (name !== "[Content_Types].xml" && !/\.(rels|png)$/.test(name)) expect(text["[Content_Types].xml"]).toContain(`PartName="/${name}"`);
  });

  it("writes valid XML, whatever the text holds", async () => {
    const { text, slide } = await make("# A & B < C \u0001\"q\"\n\n- x & y \ud800 &amp; &eacute; `&amp;`\n\n|a & b|\n|-|\n|\u0001<c|\n\nNotes:\n\u0001 & <");
    for (const [name, xml] of Object.entries(text)) expect([name, isXml(xml)]).toEqual([name, true]);
    expect(words(slide(1))).toContain("A &amp; B &lt; C &quot;q&quot;");
    expect(words(slide(1))).toContain("&amp; é |&amp;amp;");
  });

  it("puts two columns into the layout for two columns", async () => {
    const { slide, layout, lost } = await make("# A\n\nBoth\n\n### L\n\n- left\n\n### R\n\n|a|\n|-|\n|b|");
    expect(layout(1)).toBe("Two columns");
    expect(slide(1)).toContain('<p:ph sz="half" idx="1"/>');
    expect(slide(1)).toContain("<a:t>left<");
    expect(words(slide(1))).toBe("A|Both|L|left|R|a|b|1");
    expect(lost).toEqual([]);
  });

  it("gives a line above the columns only the room it needs", async () => {
    const { slide, lost } = await make(`# A\n\nBoth\n\n### L\n\n${bullets(7)}\n\n### R\n\n${bullets(3)}`);
    const [above, left] = [...slide(1).matchAll(/<a:off x="\d+" y="(\d+)"\/><a:ext cx="\d+" cy="(\d+)"/g)].slice(1).map(([, y, height]) => ({ y: Number(y), height: Number(height) }));
    expect(above && left && above.y + above.height).toBeLessThan(left?.y ?? 0);
    expect(slide(1)).not.toContain(' sz="1400"');
    expect(lost).toEqual([]);
  });

  it("makes the type smaller where there is much, and names a slide that is still too full", async () => {
    const { slide, lost } = await make(`# A\n${bullets(5)}\n---\n# B\n${bullets(14)}\n---\n# C\n${bullets(40)}`);
    const sizes = (number: number) => [...slide(number).matchAll(/<a:rPr[^>]* sz="(\d+)"/g)].map(([, size]) => Number(size));
    expect(sizes(1)).toEqual([]);
    expect(sizes(2)).toHaveLength(14);
    expect(Math.min(...sizes(2))).toBeGreaterThanOrEqual(1400);
    expect(new Set(sizes(3))).toEqual(new Set([1400]));
    expect(words(slide(3))).toContain("point 40");
    expect(lost).toEqual(["Slide 3 is too full."]);
    // In Arial this title takes three lines at the smallest size, and four have room.
    expect((await make(`# ${"The quick brown fox jumps over the lazy dog while the Morning Mist WAITS above 1,234 hills. ".repeat(4)}\n- a`)).lost).toEqual([]);
  });

  it("keeps lists, emphasis and code", async () => {
    const { slide } = await make("# A\n\n3. **b** *i* ~~s~~ H<sub>2</sub>O<br>next\n   - in\n4. four\n\n- [x] done\n\n```js\na\n  b\n```");
    const xml = slide(1);
    expect(xml).toMatch(/<a:pPr marL="342900" indent="-342900">[^/]*\/><a:buAutoNum type="arabicPeriod" startAt="3"\/>/);
    expect(xml).toMatch(/<a:pPr marL="685800" indent="-342900" lvl="1">/);
    expect(xml).toMatch(/<a:rPr[^>]* b="1"[^>]*\/><a:t>b</);
    expect(xml).toMatch(/<a:rPr[^>]* i="1"[^>]*\/><a:t>i</);
    expect(xml).toMatch(/<a:rPr[^>]* strike="sngStrike"[^>]*\/><a:t>s</);
    expect(xml).toMatch(/<a:rPr[^>]* baseline="-25000"[^>]*\/><a:t>2</);
    expect(xml).toMatch(/<a:br>.*?<\/a:br><a:r>(?:<a:rPr[^>]*\/>)?<a:t>next/);
    expect(xml).toContain('<a:buChar char="☑"/>');
    expect(xml).toMatch(/Courier New[^]*<a:t>a<\/a:t>[^]*<a:br>[^]*<a:t>  b<\/a:t>/);
  });

  it("writes a table as a table with a head", async () => {
    const { slide, layout } = await make("# A\n\n| Item | Cost |\n|---|--:|\n| Tea | 3 |");
    expect(layout(1)).toBe("Title and table or picture");
    expect(slide(1)).toContain('<a:tblPr firstRow="1"');
    expect(slide(1).match(/<a:tr /g)).toHaveLength(2);
    expect(slide(1).match(/<a:gridCol /g)).toHaveLength(2);
    expect(slide(1)).toMatch(/<a:pPr[^>]* algn="r"[^]*<a:t>Cost</);
  });

  it("keeps a link readable in the head of a table", async () => {
    const { slide, part } = await make("# A\n\n| [Item](https://example.com/) |\n|---|\n| Tea |");
    const colour = (name: string) => new RegExp(`<a:${name}><a:srgbClr val="(\\w+)"`).exec(part("ppt/theme/theme1.xml"))?.[1];
    const fill = /<\/a:lnB><a:solidFill><a:schemeClr val="(\w+)"/.exec(slide(1))?.[1] ?? "";
    expect(fill).toBe("bg2");
    expect(colour("lt2")).not.toBe(colour("hlink"));
  });

  it("puts in a diagram that was drawn, and the source of one that was not", async () => {
    const { slide, relations, packed, lost, layout } = await make(`# A\n\n${diagram}\n---\n# B\n\n${diagram}`, [new Uint8Array(0), png]);
    expect(Buffer.from(packed["ppt/media/image1.png"] as Uint8Array).equals(png)).toBe(true);
    expect(words(slide(1))).toContain("graph TD; A--&gt;B");
    expect(layout(2)).toBe("Title and table or picture");
    expect(slide(2)).toMatch(/<p:pic>.*descr="Diagram"/);
    expect(relations(2)).toContain('Target="../media/image1.png"');
    expect(lost).toEqual(["1 diagram is shown as its source."]);
  });

  it("counts the pictures in the order of the whole text, with those in the notes", async () => {
    const { slide } = await make(`# A\n\nNotes:\n${diagram}\n---\n# B\n\n${diagram}`, [new Uint8Array(0), png]);
    expect(slide(2)).toContain("<p:pic>");
  });

  it("says how many formulas and pieces of HTML stand as their source", async () => {
    const { slide, lost } = await make("# A\n\n$x^2$ and $y$\n\n$$\nz\n$$\n\n<!-- a comment -->\n\n<div>q</div>\n\n- end");
    expect(words(slide(1))).toBe("A|x^2| and |y|z|&lt;div&gt;q&lt;/div&gt;|end|1");
    expect(lost).toEqual(["3 formulas are shown as their source.", "1 piece of HTML is shown as its source."]);
  });

  it("holds no address that opens by itself or runs something", async () => {
    const { text, relations, slide } = await make("# A\n\n[a](javascript:alert(1)) [b](file:///etc/passwd) [c](https://example.com/?q=a|b&r=%zz#1#2) ![p](https://example.com/a.png) ![d](data:image/png;base64,AAAA) <a href=\"file://x\">y</a>");
    const targets = Object.values(text).flatMap((xml) => [...xml.matchAll(/<Relationship [^>]*Target="([^"]*)" TargetMode="External"/g)].map(([, target]) => target));
    expect(targets).toEqual(["https://example.com/?q=a%7Cb&amp;r=%25zz#1%232", "https://example.com/a.png"]);
    expect(relations(1)).not.toContain("relationships/image");
    expect(words(slide(1))).toMatch(/p\|.*d/);
  });

  it("gives the notes to the speaker, and all of it can be read back", async () => {
    const { bytes, part } = await make("# A &amp; B\n\n- one\n\nNotes:\nSay *this*.\n\n- and that\n---\n# C");
    expect(words(part("ppt/notesSlides/notesSlide1.xml"))).toBe("Say |this|.|and that");
    expect(part("ppt/notesSlides/notesSlide2.xml")).toBe("");
    expect(await extractText(bytes, "a.pptx")).toMatchObject({ text: expect.stringMatching(/^## Slide 1\nA & B\none\n1\nNotes: Say this\.\nand that\n\n## Slide 2\nC/) });
  });

  it("makes a file of a text without slides and of slides without a title", async () => {
    expect((await make("")).part("ppt/presentation.xml")).not.toContain("sldIdLst");
    const { slide } = await make("Only text\n---\n\nNotes:\nOnly notes");
    expect(slide(1)).toContain('<p:ph type="title"/>');
    expect(slide(2)).toContain('<p:ph type="title"/>');
  });

  it("lists more slides than a function takes arguments", () => {
    const parts = fixedParts({ slides: 200_000, notes: [], title: "a", today: "2026-12-23" });
    expect(parts["ppt/_rels/presentation.xml.rels"]).toContain("slides/slide200000.xml");
  });

  it("works in the process that converts, which can only read", async () => {
    const { name, lost } = await runExport(input("# A\n\n&hellip; $x$"), () => {});
    expect({ name, lost }).toEqual({ name: "Plan.pptx", lost: ["1 formula is shown as its source."] });
  });
});

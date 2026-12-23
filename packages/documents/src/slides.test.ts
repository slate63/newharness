import { describe, expect, it } from "vitest";
import { checkSlides, type Slide, splitSlides } from "./slides.ts";

const titles = (text: string): string[] => splitSlides(text).map(({ title }) => title);
const sources = (text: string, blocks: Slide["blocks"] | undefined): string[] => (blocks ?? []).map(({ from, to }) => text.slice(from, to));
const bullets = (count: number): string => "- point\n".repeat(count);
const words = (count: number): string => "word ".repeat(count).trimEnd();

describe("splitting a text into slides", () => {
  it("starts a slide at each line of three dashes, also right below text", () => {
    const text = "# A\n\nOne\n---\n# B\n- two\n---  \r\n# C\n", slides = splitSlides(text);
    expect(slides.map(({ title }) => title)).toEqual(["A", "B", "C"]);
    expect(slides.map(({ from, to }) => text.slice(from, to))).toEqual(["# A\n\nOne", "# B\n- two", "# C"]);
    expect(slides.map(({ blocks }) => sources(text, blocks))).toEqual([["# A", "One"], ["# B", "- two"], ["# C"]]);
    expect(slides[0]?.blocks.map(({ kind }) => kind)).toEqual(["heading", "paragraph"]);
    const [noted] = splitSlides("# A\n\n[x]: https://a.b\nNotes:\nSay it.\n---\n# B"), alone = splitSlides("# A\nNotes:")[0];
    expect([noted?.end, alone?.end]).toEqual(["# A\n\n[x]: https://a.b".length, "# A".length]);
  });
  it("does not split at other lines, or inside a code fence", () => {
    for (const text of [
      "# A\n\n```\n---\n```\n", "# A\n\n~~~ md\n```\n---\n~~~~\n", "# A\n\n````\n```\n---\n````\n", "# A\n\n```\n---\n", "# A\r\n\r\n~~~ md\r\n---\r\n~~~\r\n",
      "# A\n\n- code\n  ```\n  ---\n  ```\n", "# A\n\n----\n\n***\n\n--- x\n\n|a|\n|---|\n|b|\n",
    ]) expect(titles(text)).toEqual(["A"]);
    expect(titles("# A\n```\n---\n```\n---\n# B")).toEqual(["A", "B"]);
    // This is code in a line, not a fence.
    expect(titles("# A\n```x```\n---\n# B")).toEqual(["A", "B"]);
  });
  it("ignores front matter, and only that", () => {
    const text = "---\ntitle: x\n---\n# A", slides = splitSlides(text);
    expect(slides).toHaveLength(1);
    expect(slides[0]).toMatchObject({ title: "A", from: 17, to: 20 });
    expect(titles("---\r\ntitle: x\r\n\r\ntheme:\r\n---\r\n# A\r\n---\r\n# B")).toEqual(["A", "B"]);
    expect(splitSlides("---\nJust text\n---\n# A")).toHaveLength(2);
    expect(splitSlides("---\ntitle: x\n# A")).toHaveLength(1);
    expect(splitSlides("# A\n---\ntitle: x\n---\n# B")).toHaveLength(3);
  });
  it("makes no slide of nothing", () => {
    expect(splitSlides("")).toEqual([]);
    expect(splitSlides(" \n---\n\n---\n")).toEqual([]);
    expect(titles("---\n# A\n---\n---\n# B\n---\n")).toEqual(["A", "B"]);
  });
  it("takes the first heading as the title, as plain words", () => {
    expect(titles("Text\n\n## The **big** `plan` for [us](https://a.b) and $x^2$\n\n# Other")).toEqual(["The big plan for us and x^2"]);
    expect(titles("Only text")).toEqual([""]);
  });
  it("makes two columns of exactly two headings of the third level", () => {
    const text = "# A\n\nBoth\n\n### L\n\nleft\n\n### R\n\nright\n\nmore";
    const [slide] = splitSlides(text);
    expect(slide?.columns?.map((blocks) => sources(text, blocks))).toEqual([["### L", "left"], ["### R", "right", "more"]]);
    expect(slide?.blocks).toHaveLength(7);
    expect(splitSlides("# A\n### 1\n### 2\n### 3")[0]?.columns).toBeNull();
    expect(splitSlides("# A\n### 1\n")[0]?.columns).toBeNull();
  });
  it("keeps the notes out of the blocks", () => {
    const text = "# A\n- one\nNotes:\nSay *this*.\n\nNotes:\n```\n---\n```\n---\n# B\n\n```\nNotes:\n```\n\nNotes: are good", [first, second] = splitSlides(text);
    expect(sources(text, first?.blocks)).toEqual(["# A", "- one"]);
    expect(first?.notes).toBe("Say *this*.\n\nNotes:\n```\n---\n```");
    expect(text.slice(first?.from, first?.to)).toMatch(/^# A[^]*```$/);
    expect(second?.notes).toBe("");
    expect(second?.blocks).toHaveLength(3);
    expect(splitSlides("Notes:\nOnly this")).toMatchObject([{ title: "", blocks: [], notes: "Only this" }]);
  });
});

describe("checking slides", () => {
  it("names a slide with too many bullets", () => {
    expect(checkSlides(bullets(11))).toEqual(["Slide 1 has 11 bullets. Split it: more than 7 are hard to read."]);
    expect(checkSlides(`# A\n---\n# B\n${bullets(5)}  - in\n    1. deeper\n\n> - quoted`)).toEqual(["Slide 2 has 8 bullets. Split it: more than 7 are hard to read."]);
    expect(checkSlides(bullets(7))).toEqual([]);
  });
  it("names a slide with too many words, and counts only what is read as words", () => {
    expect(checkSlides(`# Title\n\n${words(70)}`)).toEqual(["Slide 1 has 71 words. Split it: more than 70 are hard to read."]);
    const others = `![${words(20)}](a.png)\n\n\`\`\`\n${words(80)}\n\`\`\`\n\n|a|\n|-|\n|${words(80)}|\n\n1. - [x] **wo**rd\n\n- & <br>\n\nNotes:\n${words(200)}`;
    expect(checkSlides(`${words(69)}\n\n${others}`)).toEqual([]);
    expect(checkSlides(`${words(70)}\n\n${others}`)).toEqual(["Slide 1 has 71 words. Split it: more than 70 are hard to read."]);
  });
  it("names a slide with too many rows in its tables", () => {
    const table = (rows: number): string => `|a|\n|-|\n${"|b|\n".repeat(rows)}`;
    expect(checkSlides(table(8))).toEqual([]);
    expect(checkSlides(table(9))).toEqual(["Slide 1 has 9 table rows. Split it: more than 8 are hard to read."]);
  });
  it("answers with at most five lines", () => {
    const lines = checkSlides(Array.from({ length: 9 }, () => bullets(8)).join("---\n"));
    expect(lines).toHaveLength(5);
    expect(lines[4]).toMatch(/^Slide 5 /);
  });
});

describe("slides that were written to be slow", () => {
  const longest = 400_000;
  const fill = (unit: string): string => unit.repeat(Math.ceil(longest / unit.length)).slice(0, longest);
  const texts: Record<string, string> = {
    "slides of one letter": fill("a\n---\n"),
    "empty slides": fill("---\n"),
    "front matter without an end": `---\n${fill("a: b\n")}`,
    "blanks": fill(" "),
    "rows of ticks": fill(`${"`".repeat(5000)}x\`\n`),
    "stars in every slide": fill(`${"a.*".repeat(1000)}\n---\n`),
    "brackets in every slide": fill(`${"[a".repeat(2000)}\n---\n`),
    "quotes in every slide": fill(`${"> ".repeat(20)}a\nb\n`.repeat(50) + "---\n"),
    "deep lists in every slide": fill(`${`${"- ".repeat(100)}a\nb\n`.repeat(20)}---\n`),
    "wide tables in every slide": fill(`${"|a".repeat(140)}\n${"|-".repeat(140)}\n${"|a\n".repeat(140)}---\n`),
    "backslashes in every slide": fill(`${"\\[a".repeat(1700)}\n---\n`),
    "tags in every slide": fill(`${"<a b='".repeat(1000)}\n---\n`),
  };
  for (const [name, text] of Object.entries(texts)) {
    // The time is far above what a slow computer needs.
    it(`reads ${name} in good time`, () => {
      const began = performance.now();
      checkSlides(text);
      expect(performance.now() - began).toBeLessThan(10_000);
    });
  }
  it("counts the work for all slides together, and shows the rest as it was written", () => {
    const slide = `${"*a <!b ".repeat(1500).trimEnd()}\n---\n`, text = `${slide.repeat(100)}# *End*`;
    const last = splitSlides(text).at(-1);
    expect(last?.blocks).toMatchObject([{ kind: "heading", text: "*End*" }]);
    expect(last?.title).toBe("*End*");
  });
});

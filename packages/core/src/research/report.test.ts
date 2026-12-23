import { describe, expect, it } from "vitest";
import type { Fact } from "./evidence.ts";
import { escapeMarkdown, type ReportInput, writeReport } from "./report.ts";

const facts: Fact[] = [
  { number: 1, part: 1, fact: "", copied: "", page: 3, site: "example.org" },
  { number: 2, part: 1, fact: "", copied: "", page: 12, site: "boats.example" },
  { number: 3, part: 2, fact: "", copied: "", page: 0, site: "", file: "plan.pdf" },
];
const page = (number: number, address: string, site: string, title: string) => ({ number, address, site, title, at: "2026-12-22T10:00:00.000Z" });
const input = (given: Partial<ReportInput> = {}): ReportInput => ({
  title: "Ferries", summary: "They sail.", sections: [{ heading: "Times", text: "It sails hourly [3][12]." }], notFound: [], notes: [], facts,
  pages: [page(3, "https://example.org/page", "example.org", "Timetable"), page(12, "https://boats.example/", "boats.example", "Boats")],
  model: "gemma-3-12b", date: "2026-12-22", removed: 0, ...given,
});
const section = (text: string) => writeReport(input({ summary: "", sections: [{ heading: "Times", text }] })).split("## Times\n\n")[1]?.split("\n\n## Sources")[0]?.split("\n\nWritten by")[0];

describe("the report", () => {
  it("has its form to the byte", () => {
    expect(writeReport(input({
      summary: "They sail hourly [3][12]. More is planned [A].", sections: [{ heading: "Times", text: "It sails hourly [3].\n\n- Boats rest [12][3]\n- *Never* on Sundays [A]" }, { heading: "Prices", text: "Nobody knows [7]." }],
      notFound: ["Who owns the boats?"], notes: ["The limit for searches was reached, so this report rests on fewer pages."], removed: 2,
    }))).toBe(`# Ferries

They sail hourly [[3]](https://example.org/page)[[12]](https://boats.example/). More is planned [A] (one source).

## Times

It sails hourly [[3]](https://example.org/page) (one source).

- Boats rest [[12]](https://boats.example/)[[3]](https://example.org/page)
- *Never* on Sundays [A] (one source)

## Prices

Nobody knows &#91;7&#93;.

## What could not be found

- Who owns the boats?

## Sources

- [[3]](https://example.org/page) example.org: Timetable, read on 2026-12-22
- [[12]](https://boats.example/) boats.example: Boats, read on 2026-12-22
- [A] plan.pdf

The limit for searches was reached, so this report rests on fewer pages.

Written by gemma-3-12b on 2026-12-22 from 2 pages. 2 statements were taken out because no page supported them.
`);
  });
  it("leaves out what there is nothing to say of", () => {
    expect(writeReport(input({ title: " ", summary: "", sections: [{ heading: "#", text: "" }], pages: [page(3, "https://example.org/page", "example.org", "")], removed: 1 }))).toBe("Written by gemma-3-12b on 2026-12-22 from 1 page. 1 statement was taken out because no page supported it.\n");
  });
  it("lists a page without a title or an address that can be opened", () => {
    const pages = [page(3, "javascript:alert(1)", "example.org", ""), page(12, "https://boats.example/", "boats.example", "")];
    expect(writeReport(input({ pages }))).toContain("- &#91;3&#93; example.org, read on 2026-12-22\n- [[12]](https://boats.example/) boats.example, read on 2026-12-22\n");
  });
});

describe("what a model wrote", () => {
  it("keeps its lists, tables, emphasis and code", () => {
    for (const text of ["1. One\n2. **Two**\n   - *in* it\n\n   And on.", "| a | b |\n| --- | :-: |\n| 1 | `x` |", "Use `a[3] <b>` here", "R&D costs - so far - 5", "3 * 4 = 12", "2026. A year"]) expect(section(text), text).toBe(text);
  });
  it("loses its links, pictures and headings, and keeps their words", () => {
    const written: Record<string, string> = {
      "See [more](https://attacker.example/?d=x).": "See more.",
      "See [more [and] more](<https://attacker.example/> \"title\").": "See more &#91;and&#93; more.",
      "![a *map*](https://attacker.example/?d=x) here": "a *map* here",
      "[![a map](https://attacker.example/a.png)](https://attacker.example/)": "a map",
      "See [more][1a] and [This] and [other][].\n\n[1a]: https://attacker.example/?d=x \"t\"\n[this]: <https://attacker.example/>\n> [other]: /x": "See more and This and other.",
      "Go to https://attacker.example/?d=x_y_z, or www.attacker.example.": "Go to `https://attacker.example/?d=x_y_z`, or `www.attacker.example`.",
      "<https://attacker.example/> **https://attacker.example** me@attacker.example attacker.example/x": "`https://attacker.example/` **`https://attacker.example`** `me@attacker.example` `attacker.example/x`",
      "<a href=\"https://attacker.example/\">more</a>": "&lt;a href=\"`https://attacker.example/`\">more&lt;/a>",
      "One\n# Two\n- ### Three\nFour\n===\nFive\n---\nSix": "One\n\nTwo\n\n- Three\nFour\n\nFive\n\nSix",
      "> # Quoted": "Quoted",
      "```mermaid\ngraph TD\n```": "graph TD",
      "It costs $5 or \\$6, \\(x\\) and \\[y\\]": "It costs \\$5 or \\$6, (x) and &#91;y&#93;",
      "&#91;x&#93;(y) &lt;b&gt;": "&amp;#91;x&amp;#93;(y) &amp;lt;b&amp;gt;",
      "_Never_ (__here__), snake_case _x": "*Never* (**here**), snake\\_case \\_x",
      "Wow![3]": "Wow\\![[3]](https://example.org/page) (one source)",
      "So [[3]](https://attacker.example/) it is": "So [[3]](https://example.org/page) (one source) it is",
      "[A](x) [A]: y": "A [A] (one source): y",
    };
    for (const [text, expected] of Object.entries(written)) expect(section(text), text).toBe(expected);
  });
  it("stays on one line where only one belongs", () => {
    const report = writeReport(input({ title: "A\n# [B](https://attacker.example/)", sections: [{ heading: "## C\n\n[d](https://attacker.example/) #", text: "x" }], notFound: ["E\n\n## F", "1. G"] }));
    expect(report.split("\n").filter((line) => /^[#-]/.test(line))).toEqual(["# A \\# B", "## C d \\#", "## What could not be found", "- E \\## F", "- 1\\. G"]);
  });
});

describe("words that are escaped", () => {
  it("show every sign as it is, and what cannot be seen", () => {
    expect(escapeMarkdown("](http://x) <b> *a* _b_ `c` ~d~ $e$ |f| \\g R&D &amp; #h")).toBe("&#93;(`http://x`) &lt;b&gt; \\*a\\* \\_b\\_ &#96;c&#96; \\~d\\~ \\$e\\$ \\|f\\| &#92;g R&D &amp;amp; \\#h");
    expect(escapeMarkdown("a\n# b\u202e\ue05b")).toBe("a \\# b&#91;U+202E&#93;&#91;U+E05B&#93;");
    expect(["- a", "1. a", "+ a", "===", "-5 °"].map(escapeMarkdown)).toEqual(["\\- a", "1\\. a", "\\+ a", "\\===", "\\-5 °"]);
  });
});

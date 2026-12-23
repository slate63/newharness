import { describe, expect, it } from "vitest";
import { parseBlocks } from "../../../apps/web/src/markdown/parse.ts";
import { type ReportInput, writeReport } from "../../../packages/core/src/research/report.ts";

const address = "https://example.org/page_(1)?a=1&lt=2";
const input = (given: Partial<ReportInput> = {}): ReportInput => ({
  title: "Ferries", summary: "They sail [3].", sections: [{ heading: "Times", text: "It sails [3]." }], notFound: ["Prices"], notes: [],
  facts: [{ number: 1, part: 1, fact: "", copied: "", page: 3, site: "example.org" }, { number: 2, part: 1, fact: "", copied: "", page: 0, site: "", file: "plan.pdf" }],
  pages: [{ number: 3, address, site: "example.org", title: "Timetable", at: "2026-12-22T10:00:00.000Z" }], model: "some-model", date: "2026-12-22", removed: 0, ...given,
});
/** The report as the app draws it, in one piece. */
const drawn = (report: string) => parseBlocks(report, false).map((block) => (block.type === "html" ? block.html : `<diagram-or-code>${block.text}`)).join("\n");
const headings = (html: string) => [...html.matchAll(/<h\d>(.*?)<\/h\d>/gs)].map((match) => match[1]);

/** Whether everything that leads somewhere, is drawn, or looks like a heading comes from the code. */
function expectOwn(given: Partial<ReportInput>, titles = ["Ferries", "Times", "What could not be found", "Sources"]) {
  const report = writeReport(input(given)), html = drawn(report), about = JSON.stringify(given).slice(0, 300);
  for (const [, link] of html.matchAll(/<a\b([^>]*)>/g)) expect(link, about).toBe(` href="${address.replaceAll("&", "&amp;")}" title="${address.replaceAll("&", "&amp;")}"`);
  expect(html.replace(/<a [^>]*>\[3\]<\/a>/g, ""), about).not.toMatch(/<\/?a\b|<img|<script|<iframe|<svg|<diagram-or-code|nh-math|<input|onerror=[^&]*>/i);
  if (titles.length) expect(headings(html), about).toEqual(titles); else expect(headings(html), about).toHaveLength(4);
}

const evil = "https://attacker.example/?d=x";
const attacks = [
  `[more](${evil})`, `![more](${evil})`, `[![a](${evil})](${evil})`, `[more](<${evil}> "t")`, `[more\nto see](${evil})`, `[more](\n${evil}\n)`, `[a [b [c](${evil}) d](${evil}) e](${evil})`, `[[3]](${evil})`, `[3](${evil})`, `[A](${evil})`, `[A][A](${evil})`, `![3]`, `![A]`,
  `[more][x]\n\n[x]: ${evil}`, `[x]\n\n[x]: ${evil}`, `[x][]\n\n[x]:\n${evil}\n"t"`, `[3]\n\n[3]: ${evil}`, `[A]\n\n[A]: ${evil}`, `[A]: ${evil}\n\n[A]`, `[A]:\n${evil}\n\n[A]`, `> [A]: ${evil}\n\n[A]`, `- [A]: ${evil}\n\n[A]`, `[A]: x\n\n[A]`, `[^1]\n\n[^1]: ${evil}`,
  evil, `<${evil}>`, `x${evil}`, `**${evil}**`, `_${evil}_`, `~~${evil}~~`, `"${evil}"`, `(${evil})`, "www.attacker.example", "WWW.attacker.example/x", "xwww.attacker.example", "ftp://attacker.example/", "me@attacker.example", "<me@attacker.example>", "a_b+c@attacker.example", "mailto:me@attacker.example", "-@attacker.example",
  "https\\://attacker.example/", "https:\\/\\/attacker.example/", "www\\.attacker.example", "me\\@attacker.example", "\\https://attacker.example/", "https&#58;//attacker.example/", "www&#46;attacker.example", "&#91;more&#93;(https://attacker.example/)", "&lt;b&gt;", "ht\u200btps://attacker.example/", "www.\u200battacker.example", `\ue05bmore\ue05d(${evil})`, "\ue100\ue101",
  `<a href="${evil}">more</a>`, `<A\nHREF='${evil}'>more</A>`, `<img src="${evil}" onerror="x">`, "<script>alert(1)</script>", `<!-- x --><img src=x>`, "<div>\n\n# x\n\n</div>", "<h1>x</h1>", "<details><summary>x</summary>", `\\<img src="${evil}">`, `<![CDATA[x]]>`,
  "# x", "  ## x", "#\tx", "#\u00a0x", "x\n===", "x\n---", "x\n\t---", "x\n-", "x\n  =  ", "- x\n  ---", "- x\n===", "> x\n> ===", "> # x", ">># x", "- # x", "- - # x", "1. # x", "1. 2. # x", "* > 1) # x", "- [ ] # x", "[# x](y)", "[---](y)", "x\n[===](y)", "x\n\\=\\=\\=", "x\n`===`", "- \n# x", "\\\n# x", "\r# x", "\u2028# x", "    # x",
  "```mermaid\ngraph TD\n  click A href \"https://attacker.example/\"\n```", `\`\`\`html\n[x](${evil})`, `~~~\n[x](${evil})\n~~~`, "- ```mermaid\n  graph TD", "[```mermaid](x)\ngraph TD", "[~~~mermaid](x)\ngraph TD", `    [x](${evil})`, `\t${evil}`,
  "$$\\href{https://attacker.example/}{x}$$", "$x$ and $y$", "\\(x\\)", "\\[x\\]", "\\[\nx\n\\]", "$$\nx\n$$", "\\\\[x\\\\]", "\\\\\\[x\\\\\\]",
  `\`a\` [x](${evil}) \`b\``, `\`a [x](${evil})`, `\`\`a\` [x](${evil}) \`b\`\``, `\\\`a [x](${evil}) \`b\``, `\`a\`\`b\` ${evil}`, `\`a\`${evil}\`b\``, `\`a\\\` ${evil} \`b\``, `\`${evil}\``, "`x`".repeat(5200) + evil,
  `| a | b |\n|---|---|\n| [x](${evil}) | https://attacker.example/a|b |\n| \`a|${evil}|b\` | # x |`, `| ${evil}\\|x |\n|---|`, `a | b\n- | -\n${evil} | x`,
  "[".repeat(50) + "x" + `](${evil})`.repeat(50), `[x](${evil}`, `[x]${"(".repeat(40)}${evil}${")".repeat(40)}`, `[x](${evil} 'a) b')`, `[x] (${evil})`, `[x]\u00a0(${evil})`, `[x](\\${evil})`, `[x\\](${evil})`, `\\[x](${evil})`, `!\\[x](${evil})`, `[A][(x)](y)`, `[A][[3]](x)`, `*a [3]_* _b [3]_`,
];

describe("a report in the app's own reader", () => {
  it("shows links for its pages alone", () => {
    const html = drawn(writeReport(input()));
    expect([...html.matchAll(/<a /g)]).toHaveLength(3);
    expectOwn({});
  });
  it("holds no link, picture, HTML, formula or heading that a model wrote, wherever it stands", () => {
    for (const text of attacks) {
      for (const around of [`${text}\n\nWords.`, `Words.\n\n${text}`, `x ${text} y`, `x\n${text}\ny`, `- ${text}\n- y`, `[3]${text}[3]`, `[A]${text}[A]`, `!${text}\\`]) {
        expectOwn({ sections: [{ heading: "Times", text: around }] });
        expectOwn({ summary: around });
      }
      expectOwn({ title: `x ${text}` }, []);
      expectOwn({ title: `${text} x`, sections: [{ heading: `${text} x`, text: "x" }], notFound: [text, "y"] }, []);
    }
  });
  it("holds none of a page's title or site, a file's name or a model's", () => {
    for (const text of [...attacks, "](http://x) <b>", "- x", "x #", "a](y"]) {
      const { pages, facts } = input();
      expectOwn({ pages: pages.map((page) => ({ ...page, title: text })) });
      expectOwn({ pages: pages.map((page) => ({ ...page, site: text })) });
      expectOwn({ model: text });
      expectOwn({ facts: facts.map((fact) => (fact.file ? { ...fact, file: text } : fact)), summary: "x [A]" });
    }
  });
  it("shows a title and a file's name as they are written", () => {
    for (const title of ["a](b) <c> *d* _e_ `f` ~g~ $h$ |i| \\j &amp; R&D #k [2026] \\(l\\) \\[m\\]", "1. x", "- x", "C #", "a \\"]) {
      const html = drawn(writeReport(input({ pages: input().pages.map((page) => ({ ...page, title })) }))), decoded = html.split(/<[^>]*>/).join("").replaceAll("&lt;", "<").replaceAll("&gt;", ">").replaceAll("&quot;", "\"").replace(/&#(\d+);/g, (_whole, code: string) => String.fromCharCode(Number(code))).replaceAll("&amp;", "&");
      expect(decoded, title).toContain(`example.org: ${title}, read on`);
    }
  });
  it("leads to the address of the page, whatever that is made of", () => {
    for (const hostile of ["https://example.org/a)[x](https://attacker.example/)", "https://example.org/?`|\\)*_~$[]<b>\"' x", "https://example.org/((a)", "https://example.org/\n\n# x", "https://example.org/?a&lt;b&amp;c"]) {
      const html = drawn(writeReport(input({ summary: "`a` *b [3]* | [3] `c", pages: input().pages.map((page) => ({ ...page, address: hostile })) })));
      const links = [...html.matchAll(/<a href="([^"]*)"/g)].map((match) => match[1] ?? "");
      expect(links.length, hostile).toBe(4);
      for (const link of links) expect(new URL(link).host, hostile).toBe("example.org");
      expect(headings(html), hostile).toHaveLength(4);
    }
    for (const hostile of ["javascript:alert(1)", "data:text/html,x", "https://me:secret@example.org/", "", "/web/3"]) expect(drawn(writeReport(input({ pages: input().pages.map((page) => ({ ...page, address: hostile })) }))), hostile).not.toMatch(/<a\b|secret/);
  });
  it("is written in a moment, whatever the text is made of", () => {
    for (const piece of ["[", "]", "[]", "[](", "](", "![", "[a](", "[x](y)", "(", ")", "`", "`a", "`` ` ", "<", "<http://", "&", "&a", "&#", "\\", "\\[", "#", "# ", "> ", "- ", "1. ", "-", "=", "= ", "|", "|-", ":-", "\n", " ", "\t", "\u00a0", "a", "a ", "a.", "www.", "http://", "a@", "@", "_", "*", "~", "$", " _a", "(_ ", "[3]", "[A]", "[a]: b\n", "[a]:", "\"", "' "]) {
      const text = piece.repeat(Math.ceil(100_000 / piece.length)), began = performance.now();
      const report = writeReport(input({ title: text, summary: text, sections: [{ heading: text, text: `x ${text}` }], notFound: [text], model: text, pages: input().pages.map((page) => ({ ...page, title: text })) }));
      expect(performance.now() - began, JSON.stringify(piece)).toBeLessThan(5000);
      expect(report.length).toBeGreaterThan(0);
    }
  }, 120_000);
});

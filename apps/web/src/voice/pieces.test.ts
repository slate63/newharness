import { afterEach, describe, expect, it, vi } from "vitest";
import { parseBlocks } from "../markdown/parse.ts";
import { guessLanguage, piecesOf } from "./pieces.ts";

const read = (markdown: string): string[] => piecesOf(markdown).map(({ text }) => text);
const lines = (count: number): string => Array.from({ length: count }, (_, index) => `line ${index}`).join("\n");
const table = (columns: number, rows: number): string => {
  const row = (text: string): string => `|${Array.from({ length: columns }, (_, index) => ` ${text}${index} `).join("|")}|`;
  return [row("h"), `|${"---|".repeat(columns)}`, ...Array.from({ length: rows }, (_, index) => row(`r${index}c`))].join("\n");
};

describe("what of a reply is read", () => {
  it("reads text, headings and list entries as they are", () => {
    expect(read("# The plan\n\nWe go **now**, with `npm test`.\n\n- One\n- Two\n  1. Inner\n- [x] Done\n\n> Quoted *words*\n\n---")).toEqual(["The plan", "We go now, with npm test.", "One", "Two", "Inner", "Done", "Quoted words"]);
  });
  it("reads code only by the number of its lines", () => {
    expect(read(`\`\`\`js\n${lines(12)}\n\`\`\``)).toEqual(["Code, 12 lines."]);
    expect(read("```\nx\n```")).toEqual(["Code, 1 line."]);
    expect(read("```\n```")).toEqual(["Code, 0 lines."]);
    expect(read("    indented\n")).toEqual(["Code, 1 line."]);
    expect(read("- Run this:\n\n  ```sh\n  a\n  b\n  ```")).toEqual(["Run this:", "Code, 2 lines."]);
  });
  it("reads each row of a small table with the names of its columns", () => {
    expect(read("| Name | Age |\n|---|---|\n| Anna | 4 |\n| **Ben** | |")).toEqual(["Name: Anna, Age: 4.", "Name: Ben."]);
    expect(read(table(3, 3))).toEqual(["h0: r0c0, h1: r0c1, h2: r0c2.", "h0: r1c0, h1: r1c1, h2: r1c2.", "h0: r2c0, h1: r2c1, h2: r2c2."]);
    expect(read("| | Says |\n|---|---|\n| Anna | No. |")).toEqual(["Anna, Says: No."]);
    expect(read("| No. | Says |\n|---|---|\n| See this. Then that. | Wait... |")).toEqual(["No: See this.", "Then that, Says: Wait..."]);
    expect(read("| Where | What |\n|---|---|\n| https://x.example | $x$ |")).toEqual(["Where: Link, What: Formula."]);
  });
  it("reads a larger table only by the number of its rows", () => {
    expect(read(table(2, 8))).toEqual(["Table with 8 rows."]);
    expect(read(table(3, 4))).toEqual(["Table with 4 rows."]);
    expect(read(table(4, 1))).toEqual(["Table with 1 row."]);
    expect(read(table(2, 0))).toEqual(["Table with 0 rows."]);
  });
  it("reads the words of a link, never its address", () => {
    expect(read("See [the plan](https://x.example).")).toEqual(["See the plan."]);
    for (const address of ["https://x.example/a?b=c", "<https://x.example>", "www.x.example", "[https://x.example](https://x.example)", "ftp://x.example/a", "ada@x.example"]) expect(read(address), address).toEqual(["Link."]);
    expect(read("See https://x.example/a. Then [look at https://y.example/b, please](https://y.example).")).toEqual(["See Link.", "Then look at Link, please."]);
  });
  it("reads a formula as a word", () => {
    expect(read("$$\na < b\n$$")).toEqual(["Formula."]);
    expect(read("$x^2$")).toEqual(["Formula."]);
    expect(read("Here $x^2$ grows.")).toEqual(["Here Formula grows."]);
    expect(read("It costs $5 or $10 today.")).toEqual(["It costs $5 or $10 today."]);
  });
  it("reads the description of a picture", () => {
    expect(read("![a chart](https://x.example/p.png)")).toEqual(["a chart"]);
    expect(read("![](https://x.example/p.png)")).toEqual(["Picture."]);
    expect(read(`One <img alt="a &amp; b > c" src="x"> two <img src=x alt='the logo'/> three <IMG ALT=map> four <img alt="">`)).toEqual(["One a & b > c two the logo three map four Picture"]);
    expect(read('<p><img src="x" alt="a chart"></p>')).toEqual(["a chart"]);
    expect(read("[![the logo](https://x.example/p.png)](https://x.example)")).toEqual(["the logo"]);
  });
  it("reads what is drawn of HTML, and none of its marks", () => {
    expect(read("a &amp; b &lt; c&nbsp;d &#35; <b>W</b>ord<br>next \\* `&amp;`")).toEqual(["a & b < c d # Word next * &amp;"]);
    expect(read("<p>&#65; &#x42; &#1114112; &constructor; &amp;lt;</p>")).toEqual(["A B &#1114112; &constructor; &lt;"]);
    expect(read('<details>\n<summary title="a > b">More</summary>\n<p>One<p>Two <!-- not this -->\n</details>')).toEqual(["More", "One", "Two"]);
    expect(read("Before <script>bad()</script> after <!-- no --> it")).toEqual(["Before after it"]);
    expect(read("<style>\np { color: red }\n</style>")).toEqual([]);
    expect(read("<pre>\na\nb\n</pre>")).toEqual(["Code, 2 lines."]);
    expect(read("<div>5 < 6 <img src=x> <a href='https://x.example'>https://x.example</a></div>")).toEqual(["5 < 6 Picture Link"]);
  });
  it("has nothing to read in an empty reply", () => {
    for (const text of ["", " \n\n", "---", "[a]: https://x.example"]) expect(piecesOf(text)).toEqual([]);
  });
});

describe("the blocks of the pieces", () => {
  it("counts them as they are drawn", () => {
    const text = "# Title\n\n```js\nx\n```\n\n| a |\n|---|\n| 1 |";
    expect(piecesOf(text).map(({ block }) => block)).toEqual([0, 1, 2]);
    expect(piecesOf(text).map(({ block }) => String(block))).toEqual(parseBlocks(text, false).map(({ key }) => key));
  });
  it("counts blocks that have nothing to read, and no definitions of links", () => {
    const text = "One.\n\n[a]: https://x.example\n\n---\n\nTwo. Three.";
    expect(piecesOf(text)).toEqual([{ block: 0, text: "One." }, { block: 2, text: "Two." }, { block: 2, text: "Three." }]);
    expect(parseBlocks(text, false).map(({ key }) => key)).toEqual(["0", "1", "2"]);
  });
});

describe("the length of a piece", () => {
  afterEach(() => vi.unstubAllGlobals());

  const sentences = "First one. Second one! Is it 3.5 or\nfour? Yes";
  it("is one sentence", () => {
    expect(read(sentences)).toEqual(["First one.", "Second one!", "Is it 3.5 or four?", "Yes"]);
  });
  it("is one sentence in a browser that cannot find sentences", () => {
    vi.stubGlobal("Intl", {});
    expect(read(sentences)).toEqual(["First one.", "Second one!", "Is it 3.5 or four?", "Yes"]);
  });
  it("is at most 200 characters, cut at a space", () => {
    const text = "word ".repeat(90).trim() + "s";
    expect(text).toHaveLength(450);
    const pieces = read(text);
    expect(pieces).toHaveLength(3);
    for (const piece of pieces) expect(piece.length).toBeLessThanOrEqual(200);
    expect(pieces.join(" ")).toBe(text);
    expect(read(`${"a".repeat(200)} b`)).toEqual(["a".repeat(200), "b"]);
  });
  it("cuts a word without an end, but no character in two", () => {
    const text = `a${"\u{1F600}".repeat(250)}`;
    const pieces = read(text);
    for (const piece of pieces) {
      expect(piece.length).toBeLessThanOrEqual(200);
      expect(piece.isWellFormed()).toBe(true);
    }
    expect(pieces.join("")).toBe(text);
  });
});

describe("the language of a reply", () => {
  it("is found by common words", () => {
    expect(guessLanguage("Das ist nicht der Weg, den wir gehen")).toBe("de");
    const texts = {
      de: "Ich habe die Datei gelesen und finde, dass sie noch nicht fertig ist.",
      en: "I have read the file and I think that it is not ready for you yet.",
      fr: "J'ai lu le fichier et je pense qu'il n'est pas encore prêt pour vous, mais les autres sont finis.",
      es: "He leído el archivo y creo que no está listo para los demás, pero las otras partes sí.",
      it: "Ho letto il file e penso che non sia ancora pronto per gli altri, ma sono quasi alla fine.",
      pt: "Eu li o arquivo e acho que não está pronto para os outros, mas você pode usar uma parte.",
      nl: "Ik heb het bestand gelezen en ik denk dat het nog niet klaar is voor de anderen.",
      pl: "Przeczytałem ten plik i myślę, że nie jest jeszcze gotowy dla innych, ale to się zmieni.",
      sv: "Jag har läst filen och jag tror att den inte är klar för de andra, men det är nära.",
    };
    for (const [language, text] of Object.entries(texts)) {
      expect(guessLanguage(text), language).toBe(language);
      expect(guessLanguage(text.normalize("NFD").toUpperCase()), language).toBe(language);
    }
  });
  it("is not guessed from little, or from a mixture", () => {
    for (const text of ["OK", "", "12 + 4 = 16", "the file and", "Das ist nicht the way and this"]) expect(guessLanguage(text), text).toBeNull();
  });
});

describe("a very long hostile reply", () => {
  it.each([
    ["letters", "a".repeat(200_000)], ["spaces", `a${" ".repeat(200_000)}b`], ["full stops", "a.".repeat(100_000)], ["stops and brackets", ". )".repeat(60_000)],
    ["open comments", `<div>${"<!--".repeat(50_000)}`], ["open tags", `<div>${"<a ".repeat(60_000)}`], ["open quotes", `<div>${"<a b='".repeat(30_000)}`],
    ["descriptions", `<img${" alt".repeat(50_000)}${" alt=\"".repeat(30_000)}>`], ["spaces in a picture", `<img alt${" ".repeat(200_000)}>`],
    ["ampersands", `x ${"&#".repeat(100_000)}`], ["addresses", `x ${"a://".repeat(50_000)}`], ["words", "der the ".repeat(25_000)],
  ])("is cut quickly: %s", (_, text) => {
    const from = performance.now();
    const pieces = piecesOf(text);
    guessLanguage(text);
    expect(performance.now() - from).toBeLessThan(3000);
    for (const piece of pieces) expect(piece.text.length).toBeLessThanOrEqual(200);
  });
});

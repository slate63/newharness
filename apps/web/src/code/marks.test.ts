import hljs from "highlight.js/lib/common";
import { describe, expect, it, vi } from "vitest";
import { languageOf, languageOfItem } from "./languages.ts";
import { type Mark, marksOf } from "./marks.ts";
import { coloured, marksInLines } from "./pieces.ts";

const together = (text: string, marks: readonly Mark[]) => coloured(text, marks).map((piece) => (typeof piece === "string" ? piece : piece.text)).join("");
/** Each coloured text with its kind. */
const seen = (text: string, language: string) => marksOf(text, language).map(({ from, to, kind }) => `${kind} ${text.slice(from, to)}`);

const samples: Record<string, string> = {
  bash: "#!/bin/bash\nfor f in *.txt; do echo \"$f & ${f%.txt}\" > /dev/null; done # each",
  c: "#include <stdio.h>\nint main(void) { char *s = \"a<b && c\"; return 0; } /* end */",
  cpp: "template<typename T> class Box { public: T value{42}; auto s = R\"(x)\"; }; // box",
  csharp: "public class A { string s = $\"{1 + 2} & <b>\"; } // note",
  css: "@media (min-width: 10px) { a > b#id.c::before { content: \"<&>\"; color: #fff; } } /* x */",
  diff: "--- a/x\n+++ b/x\n@@ -1 +1 @@\n-old <b>\n+new & 'better'\n",
  dockerfile: "FROM node:24 AS base\nRUN echo \"a && b\" \\\n  && ls\n# done\nCMD [\"node\", \"x\"]",
  go: "package main\nfunc main() { s := `raw <x>`; var n int = 0x1F; _ = s } // go",
  graphql: "query Q($id: ID!) { user(id: $id) { name @include(if: true) } } # q",
  ini: "; note\n[part]\nkey = \"a & b\"\nother = 12\non = true",
  java: "@Override\npublic String s() { return \"<\" + 1L + 'c'; } /** @param x */",
  javascript: "const s = `a ${b + 1} </span>`; const r = /<\\/x>/g; class A extends B {} // '",
  json: "{ \"a\": [1, true, null, \"x < y & z\"] }",
  kotlin: "fun main() { val s = \"a ${1 + 2} <T>\"; println(s) } // k",
  less: "@c: #fff; .a { .b(); &:hover { color: @c; width: ~\"calc(1px + @{w})\"; } } // l",
  lua: "local s = [[a <b>]] -- note\nfunction f(x) return x .. \"&\" end",
  makefile: "OUT := a.o\nall: $(OUT)\n\t@echo \"<$@>\" # note",
  markdown: "# Head & <b>\n\n- *one* `code` [link](http://a.b?c&d)\n\n> quote",
  nginx: "server {\n  listen 80;\n  location ~ ^/a(.*)$ { return 301 \"https://$host$1\"; } # n\n}",
  objectivec: "@interface A : NSObject\n- (void)go:(int)x; // <o>\n@end\nNSString *s = @\"&\";",
  perl: "my $s = \"a $b <x>\"; $s =~ s/a&/b/g; # p\nsub f { return 1 }",
  php: "<?php\n/** @return x */ function f($a) { return \"<b>$a</b>\" . 1; } ?>",
  "php-template": "<p class=\"a\"><?php echo $x & 1; ?></p>",
  plaintext: "nothing <here> & there",
  powershell: "function Get-A { param([string]$x) Write-Host \"a $x <b>\" -ForegroundColor Red } # ps",
  python: "@wraps\ndef f(x: int) -> str:\n    \"\"\"doc <b>\"\"\"\n    return f\"{x!r} & {1 + 2}\"  # p",
  "python-repl": ">>> print(\"<a>\")\n<a>\n>>> 1 + 1\n2",
  r: "f <- function(x) { x %in% c(\"a&b\", 1.5) } # r",
  ruby: "class A < B\n  def s = \"a #{1 + 2} <b>\" # r\n  X = :sym\nend",
  rust: "fn main() { let s: &str = \"a<b>\"; println!(\"{}\", s); } // r\n#[derive(Debug)] struct A<'a>;",
  scss: "$c: #fff; .a { &:hover { color: rgba($c, .5); } @include x(\"<\"); } // s",
  shell: "$ ls -l \"a & b\" > x\ntotal 0",
  sql: "SELECT a, COUNT(*) FROM t WHERE b <> 'x&y' AND c >= 1.5; -- s",
  swift: "func f(_ x: Int) -> String { return \"a \\(x + 1) <b>\" } // s\n@MainActor class A {}",
  typescript: "type A<T> = { a: T }; const f = (x: number): string => `${x}<b>`; /* \u{1f600} */",
  vbnet: "Dim s As String = \"a & <b>\" ' note\nIf x <> 1 Then Return",
  wasm: "(module (func $f (param i32) (result i32) local.get 0) (data \"<&>\")) ;; w",
  xml: "<!DOCTYPE html><!-- c --><p class=\"a\" id='b'>x &amp; y</p><style>a { color: red }</style><script>let a = 1 < 2;</script>",
  yaml: "a: &x \"b < c\" # y\nlist:\n  - 1\n  - *x\ntext: |\n  <b> & more",
};

it("has a sample of every language there is", () => expect(Object.keys(samples).toSorted()).toEqual(hljs.listLanguages().toSorted()));

describe.each(Object.entries(samples))("%s", (language, text) => {
  it("keeps the text as it is", () => expect(together(text, marksOf(text, language))).toBe(text));
  it("keeps line ends of Windows, tabs and characters of two halves", () => {
    const other = `${text.replaceAll("\n", "\r\n")}\r\n\t\u{1f600} "\\\u{1f600}" \u00a0\u2028 é`;
    const marks = marksOf(other, language);
    expect(together(other, marks)).toBe(other);
    for (const piece of coloured(other, marks)) expect((typeof piece === "string" ? piece : piece.text).isWellFormed()).toBe(true);
  });
  it("has the same colours where nothing can end a job from outside", () => expect(marksOf(text, language, { milliseconds: 5000 })).toEqual(marksOf(text, language)));
  it.skipIf(language === "plaintext")("has colours", () => expect(marksOf(text, language)).not.toEqual([]));
  it("has marks in their order, none empty and none over another", () => {
    let end = 0;
    for (const { from, to } of marksOf(text, language)) {
      expect(from).toBeGreaterThanOrEqual(end);
      expect(to).toBeGreaterThan(from);
      end = to;
    }
    expect(end).toBeLessThanOrEqual(text.length);
  });
});

it("tells the kinds apart", () => {
  expect(seen("const answer = 42; // why", "typescript")).toEqual(["keyword const", "number 42", "comment // why"]);
  expect(seen("def add(a):\n    return 'x'", "python")).toEqual(["keyword def", "name add", "keyword return", "string 'x'"]);
  expect(seen("<b>x</b>", "html")).toEqual(["tag <b>", "tag </b>"]);
});
it("leaves what is worked out inside a string without the colour of the string", () => {
  expect(seen("`a ${b} c`", "javascript")).toEqual(["string `a ", "string  c`"]);
});
it("takes markup in a string for text", () => {
  const attack = "</span><script>alert(1)</script>";
  expect(seen(`const s = "${attack}";`, "javascript")).toEqual(["keyword const", `string "${attack}"`]);
});
it("takes the entities of a page for what they are", () => {
  const text = "// &lt;b&gt; &amp;amp; &quot; &#x27; <i class=\"hljs-keyword\">";
  expect(seen(text, "javascript")).toEqual([`comment ${text}`]);
});
it.each(["", "klingon", "constructor", "__proto__", "ts title=x"])("guesses nothing for the language %j", (language) => expect(marksOf("const a = 1;", language)).toEqual([]));
it("knows the other names of a language", () => {
  for (const name of ["ts", "TypeScript", "js"]) expect(seen("const", name)).toEqual(["keyword const"]);
});

it("leaves everything after 100,000 characters plain", () => {
  const text = `//${"x".repeat(99_999)}`;
  expect(text).toHaveLength(100_001);
  expect(marksOf(text, "javascript")).toEqual([{ from: 0, to: 100_000, kind: "comment" }]);
  expect(together(text, marksOf(text, "javascript"))).toBe(text);
});
it("does not end the colours in the middle of a character", () => {
  const text = `//${"x".repeat(99_997)}\u{1f600}`;
  expect(marksOf(text, "javascript")).toEqual([{ from: 0, to: 99_999, kind: "comment" }]);
  expect(marksOf("//\ud83d", "javascript")).toEqual([{ from: 0, to: 2, kind: "comment" }]);
});
it.each([["perl", "my $\u{1f600} = 1;"], ["ruby", "$\u{1f600} = 1"], ["css", "a > b#\\\u{1f600} { color: red; }"]])("keeps a character whole that the library cuts in two, in %s", (language, text) => {
  const pieces = coloured(text, marksOf(text, language)).map((piece) => (typeof piece === "string" ? piece : piece.text));
  expect(pieces.length).toBeGreaterThan(1);
  expect(pieces.filter((piece) => !piece.isWellFormed())).toEqual([]);
  expect(pieces.join("")).toBe(text);
});
it.each([["other words", "CONST"], ["less", "cons"], ["more", "constant"], ["markup that is not the library's", "<b>const</b>"]])("gives no colours when the library answers with %s", (_what, inside) => {
  const highlight = vi.spyOn(hljs, "highlight").mockReturnValue({ ...hljs.highlight("const", { language: "typescript" }), value: `<span class="hljs-keyword">${inside}</span>` });
  try {
    expect(marksOf("const", "typescript")).toEqual([]);
    expect(highlight).toHaveBeenCalled();
  } finally {
    highlight.mockRestore();
  }
});
it("leaves everything after 20,000 coloured pieces plain", () => {
  const text = "1,".repeat(30_000);
  const marks = marksOf(text, "javascript");
  expect(marks).toHaveLength(20_000);
  expect(marks.at(-1)).toEqual({ from: 39_998, to: 39_999, kind: "number" });
  expect(together(text, marks)).toBe(text);
});

it("loses and doubles nothing while a text grows and its colours are those of an earlier part", () => {
  const source = `const s = "</span>"; /* a & b */ if (a < 1) { b(\`\${c}\`); }\n`.repeat(17).slice(0, 1000);
  expect(source).toHaveLength(1000);
  let marks: Mark[] = [];
  for (let step = 1; step <= 200; step++) {
    const text = source.slice(0, step * 5);
    expect(together(text, marks)).toBe(text);
    if (step % 3 === 0) marks = marksOf(text, "typescript");
    expect(together(text, marks)).toBe(text);
  }
});

describe("the language of a file", () => {
  it.each([
    ["/workspace/src/main.py", "python"], ["a.TSX", "typescript"], ["b.mjs", "javascript"], ["page.html", "xml"], ["drawing.svg", "xml"], ["Dockerfile", "dockerfile"], ["build/Dockerfile.dev", "dockerfile"],
    ["Makefile", "makefile"], ["run.ps1", "powershell"], ["etc/nginx.conf", "nginx"], ["compose.yaml", "yaml"], [".bashrc", "bash"], ["a.b.json", "json"], ["x.h", "c"],
  ])("%s is %s", (path, language) => expect(languageOf(path)).toBe(language));
  it.each(["notes.txt", "LICENSE", "", "/", "py", "src.py/readme", "a.constructor", "archive.zip", "x."])("%j has none", (path) => expect(languageOf(path)).toBe(""));
});
it.each([["html", "", "xml"], ["svg", "", "xml"], ["markdown", "", "markdown"], ["code", "ts", "ts"], ["code", "", ""], ["diagram", "", ""]] as const)("the source of an item of the type %s in the language %j is coloured as %j", (type, language, expected) => expect(languageOfItem({ type, language })).toBe(expected));

describe("where nothing can end a job from outside", () => {
  it("keeps a comment and a string open over the parts that a long text is read in", () => {
    const text = `/*\n${"const a = 1;\n".repeat(1000)}*/\nconst b = \`\n${"const c = 2;\n".repeat(1000)}\`;\n`;
    const marks = marksOf(text, "ts", { milliseconds: 5000 });
    expect(together(text, marks)).toBe(text);
    const kinds = new Set(marks.filter(({ from }) => from < text.indexOf("const b")).map(({ kind }) => kind));
    expect([...kinds]).toEqual(["comment"]);
    expect(marks.filter(({ kind }) => kind === "keyword")).toHaveLength(1);
    expect(marks.at(-1)).toMatchObject({ kind: "string", to: text.lastIndexOf("`") + 1 });
  });
  it.each([["one letter", "java", "a"], ["words with stops", "ini", "a."], ["openings that nothing closes", "shell", "${"], ["many short lines", "ini", "a.\n"]])("ends in time and leaves the rest plain when the text is %s", (_what, language, unit) => {
    const text = `x = 1\n${unit.repeat(50_000 / unit.length)}`;
    const began = performance.now();
    const marks = marksOf(text, language, { milliseconds: 100 });
    // Far more than it takes, because the computer that tests may be slow and busy. Without an end it is many times that.
    expect(performance.now() - began).toBeLessThan(1000);
    expect(together(text, marks)).toBe(text);
  });
  it("colours nothing once the time is over, and as much as it is told", () => {
    expect(marksOf("const a = 1;", "ts", { milliseconds: -1 })).toEqual([]);
    expect(marksOf(`//${"x".repeat(100)}`, "ts", { characters: 50, milliseconds: 5000 })).toEqual([{ from: 0, to: 50, kind: "comment" }]);
  });
});

describe("the marks of a text that is shown line by line", () => {
  it("are cut at the ends of the lines", () => {
    const lines = ["let a = 1; /* one", "", "two */ let b", "end"];
    const cut = marksInLines(lines, marksOf(lines.join("\n"), "ts"));
    expect(cut.map((marks, index) => marks.map(({ from, to, kind }) => `${kind} ${lines[index]?.slice(from, to)}`))).toEqual([["keyword let", "number 1", "comment /* one"], [], ["comment two */", "keyword let"], []]);
  });
  it("are none for no marks", () => expect(marksInLines(["a", "b"], [])).toEqual([[], []]));
});

import { execFile } from "node:child_process";
import { readdirSync, readFileSync } from "node:fs";
import { join, matchesGlob } from "node:path";
import { promisify } from "node:util";
import { describe, expect, it } from "vitest";
import { fitsPattern } from "./file-patterns.ts";
import { parseSkill } from "./format.ts";

const root = join(import.meta.dirname, "../../../..");
/** How a skill's pattern was compared before: as it stands, and below any folder. */
const before = (path: string, pattern: string) => matchesGlob(path, pattern) || matchesGlob(path, `**/${pattern}`);

/** Tries patterns in a program of its own, which is killed after 10 seconds: one that never ends would hold this test too. */
async function outside(tries: [path: string, pattern: string][]): Promise<{ fits: boolean; took: number }[]> {
  const code = `
    import { readFileSync } from "node:fs";
    import { fitsPattern } from ${JSON.stringify(join(import.meta.dirname, "file-patterns.ts"))};
    fitsPattern("src/a.ts", "**/*.{ts,tsx}");
    console.log(JSON.stringify(JSON.parse(readFileSync(0, "utf8")).map(([path, pattern]) => {
      const started = performance.now();
      const fits = fitsPattern(path, pattern);
      return { fits, took: performance.now() - started };
    })));`;
  const running = promisify(execFile)(process.execPath, ["--input-type=module", "-e", code], { timeout: 10_000, killSignal: "SIGKILL" });
  running.child.stdin?.end(JSON.stringify(tries));
  const { stdout } = await running;
  return JSON.parse(stdout) as { fits: boolean; took: number }[];
}

const paths = [
  "a", "a.ts", "b.ts", "ab.ts", "a.tsx", "a.test.ts", "report.csv", "Makefile", "Dockerfile.dev", ".env", ".env.local", "é.md", "my file.md",
  "src/a.ts", "src/b.js", "src/.hidden.ts", "src/deep/er/a.ts", "src/deep/er/index.test.tsx", "packages/core/src/a.ts", "packages/core/.env", ".github/workflows/ci.yml",
  "app/(shop)/page.tsx", "app/[id]/page.tsx", "app/i/page.tsx", "docs/2026-12/notes.md", "docs/a1.md", "docs/a-.md", "x/docs/notes.md", "x/.git/docs/notes.md",
  "/attachments/report.csv", "/skills/one/notes.md", "./src/a.ts", "src/./a.ts", "src/x/../a.ts", "../a.ts", "src//a.ts", "src/", "src", "a]b.md", "{a}.md", "a,b.md", "a-b!.md", "-.md", "^.md",
];
const patterns = [
  "a.ts", "*.ts", "*", "**", "**/*", "*.*", ".*", ".env*", "a*", "*a*", "*.test.*", "*.csv", "Makefile", "Dockerfile*", "my file.md", "é.*", "?.ts", "??.ts", "?.md", "*.t?",
  "src", "src/", "src/*", "src/**", "src/**/", "src/**/*", "src/**/*.ts", "src/**/a.ts", "**/src/**", "**/src/**/*.ts", "**/**/a.ts", "src/*/*/a.ts", "s*/**/e?/*.ts", "a**.ts", "src**/a.ts", "***",
  "./src/*.ts", "/src/*.ts", "/attachments/*", "/**/*.csv", "src/./*.ts", "src//*.ts", "src\\*.ts", "packages/*/src/**", "packages/**/.env", "**/packages/**/.env", ".github/**", ".github/**/*.yml", "**/.github/**", "**/docs/**/*.md",
  "app/(shop)/*.tsx", "app/[id]/*", "[ab].ts", "[!a].ts", "[^a].ts", "[a-c].ts", "[!a-c]*", "docs/a[0-9].md", "docs/a[0-9-].md", "[.]env", "[.e]env", "[a]*.ts", "a[]]b.md", "[!]]*.md", "[b-a].ts", "[b-ac].ts", "[-].md", "[a^].md", "[", "[a.ts", "*[*]*",
  "*.{ts,tsx}", "*.{ts,js,md}", "{a,b}.ts", "{src,docs}/**", "{src,docs}/**/*.{ts,md}", "a.{ts,}", "a{,.test}.ts", "{a,{b,c}}.{t,j}s", "**/{docs,x}/*.md", "{a}.md", "{}", "{a,b", "a,b.md", "{src/deep,docs}/**/*.{ts,md}", "{**/a,b}.ts", "{a}{.md,.ts}", "",
];

describe("the file patterns of a skill", () => {
  it("fit the same files as before", () => {
    for (const pattern of patterns) for (const path of paths) expect(fitsPattern(path, pattern), `${path} and ${pattern}`).toBe(before(path, pattern));
  });
  it("fit the same files as before for thousands of patterns put together from pieces", () => {
    let seed = 7;
    const pick = <T>(list: readonly T[]) => list[(seed = (seed * 48_271) % 2_147_483_647) % list.length] as T;
    const some = (list: readonly string[], most: number) => Array.from({ length: 1 + pick([...Array(most).keys()]) }, () => pick(list)).join("");
    for (let i = 0; i < 20_000; i++) {
      const pattern = some(["a", "b", ".", "*", "?", "/", "/", "**/", "/**", "[ab]", "[!a]", "[a-c]", "{a,b}", "{.a,*b}", "{a/b,b}"], 6);
      const path = some(["a", "b", "c", "ab", ".", "/", "/"], 7);
      // A pattern that goes up a folder is not understood any more.
      if (/(^|\/)\.\.(\/|$)/.test(pattern)) continue;
      expect(fitsPattern(path, pattern), `${path} and ${pattern}`).toBe(before(path, pattern));
    }
  });
  it("tell capital letters apart, as file names on the server do", () => {
    expect(fitsPattern("README.md", "*.MD")).toBe(false);
    expect(fitsPattern("README.md", "[r]*.md")).toBe(false);
    expect(fitsPattern("README.md", "README.*")).toBe(true);
  });
  it("are answered at once, whatever they are", async () => {
    const a = "a".repeat(1000);
    const tries: [string, string][] = [
      [`${"a".repeat(80)}c`, `${"*a".repeat(20)}b`], [`${"a".repeat(80)}c`, `${"*(a|a)".repeat(20)}b`], [`${"a".repeat(80)}c`, `${"+(a|aa)".repeat(20)}b`],
      [a, `${"*a".repeat(400)}b`], [a, `*${"a".repeat(499)}b*`], [a, `*${"?".repeat(499)}b*`], [a, `*${"[ab]".repeat(200)}c*`], [a, `*[${"b-c".repeat(300)}]*`],
      ["a/".repeat(500), `${"**/a/".repeat(150)}b`], ["a/".repeat(500), `${"**/*/".repeat(150)}b`], [`${"a/".repeat(500)}b`, `**/${"a/".repeat(249)}c/**`],
      [a, "{a,b}".repeat(150)], [a, `${"{*a,*b}".repeat(6)}c`], [a, "{*a,*b}".repeat(300)], [a, `*{${"a".repeat(30)},${"a".repeat(31)}}`.repeat(6) + "b*"], [a, "{".repeat(1000)], [a, `${"{".repeat(400)}a,b${"}".repeat(400)}`], [a, `${"{a,".repeat(249)}b${"}".repeat(249)}`],
      [a, "{1..100000000}"], [a, "{1..9}".repeat(30)], [a, "[".repeat(1000)], [a, `${"*".repeat(999)}b`], ["a".repeat(5_000_000), "*a*b"], ["/".repeat(5_000_000), "**/b"], [a, "*a".repeat(3_000_000)],
      ["x/../".repeat(200), "**/b"], [a, `*${"a".repeat(20)}{${Array(90).fill("b").join(",")}}*`], ["a/".repeat(500), `**/${"a/".repeat(10)}{${Array(90).fill("b").join(",")}}/**`],
    ];
    const answers = await outside(tries);
    for (const [index, { fits, took }] of answers.entries()) {
      const name = JSON.stringify(tries[index]).slice(0, 80);
      expect(fits, name).toBe(false);
      // About 30 ms on a quick computer. One that never ends would take years, so a slow and busy computer gets time.
      expect(took, name).toBeLessThan(500);
    }
  });
  it("fit nothing when they are too long, name too many alternatives, or use what is not known", () => {
    const names = (count: number) => `{${Array.from({ length: count }, (_, index) => `n${index}`).join(",")}}`;
    expect(fitsPattern("n1", names(100))).toBe(true);
    for (const pattern of [names(101), "{a,n1}".repeat(8), `{n1,${"n".repeat(1000)}}`, "{n1..n3}n1", "{1..3}", "n{1..3}", "n{a..c}", "@(n1|n2)", "!(a)", "n+(1)", "n*(1)", "n?(1)", "n[[:digit:]]", "../n1", "a/../n1", "${n1,n2}", "{n1", "n1}"]) {
      expect(fitsPattern("n1", pattern), pattern).toBe(false);
    }
    expect(fitsPattern("$n1", "${n1,n2}")).toBe(false);
  });
  it("still offer the skills that come with the app for the same files", () => {
    let seen = 0;
    for (const folder of ["skills", "tests/fixtures/skills"]) for (const name of readdirSync(join(root, folder))) {
      for (const pattern of parseSkill(readFileSync(join(root, folder, name, "SKILL.md"), "utf8"), name).header.pathTriggers) {
        seen++;
        for (const path of [...paths, "data/table.csv", "table.xlsx", "/attachments/table.csv"]) expect(fitsPattern(path, pattern), `${name}: ${path}`).toBe(before(path, pattern));
      }
    }
    expect(seen).toBeGreaterThan(0);
    expect(fitsPattern("data/table.csv", "*.csv")).toBe(true);
  });
});

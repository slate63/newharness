import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { readConfig } from "../../apps/server/src/config.ts";
import { extractText } from "../../packages/core/src/knowledge/extract.ts";
import { builtInSource } from "../../packages/core/src/workspace/engines/built-in.ts";
import type { CommandEngine, EnginePlace } from "../../packages/core/src/workspace/engines/engine.ts";
import { sandboxSource } from "../../packages/core/src/workspace/engines/sandbox.ts";

const read = readConfig({});
const config = (read.ok && read.config.core.engine) || { deno: "", folder: "", start: "" };
const builtIn = builtInSource({ config, mayRun: () => true, whyNoSandbox: () => "", log: () => undefined, atOnce: 2, keepsPython: true });

const markdown = "# Title é\n\nHello **bold** and *it*.\n\n- a\n- b\n\n1. x\n2. y\n\n| A | B |\n|---|---|\n| 1 | 2 |\n\n---\n\n## More\n\nText <b>&\n";
const deck = { title: "T", slides: [
  { title: "P", bullets: ["a"], notes: "n" }, { title: "C", chart: { type: "pie", categories: ["x"], series: { s: [1] } } }, { title: "T", table: [["a"], ["b"]] }, { section: "S" }, { title: "2", left: ["l"], right: ["r"] },
] };
const book = `import sys; sys.path.insert(0, "/skills/spreadsheets/scripts")
import openpyxl; from look import tidy
b = openpyxl.Workbook(); w = b.active
for r in (["Item", "Cost"], ["a", 1], ["b", 2], ["Total", "=SUM(B2:B3)"]): w.append(r)
tidy(w); b.save("s.xlsx"); w["B4"] = "=SUM(B2:B4)"; b.save("bad.xlsx")
`;
const adds = `import sys; sys.path.insert(0, "/skills/data-and-charts/scripts")
from profile import read
print(*(table["Umsatz"].sum() for table in read("de.csv").values()))
`;
const given: Record<string, string> = {
  "d.md": markdown, "k.json": JSON.stringify(deck), "book.py": book, "adds.py": adds, "de.csv": "Monat;Umsatz\nJan;1.234,50\nFeb;765,50\n", "two.csv": "x,y,g\n1,2,a\n2,3,b\n3,5,a\n4,4,b\n",
  "my-skill/SKILL.md": "---\nname: my-skill\ndescription: Does a thing. Use when asked.\n---\n\nDo the thing step by step.\n",
};
const s = "python3 /skills";
/** What is run, how it must end, and what must stand in what it prints. */
const steps: [command: string, exitCode?: number, prints?: string][] = [
  [`${s}/word-documents/scripts/from_markdown.py d.md d.docx`], [`${s}/word-documents/scripts/show.py d.docx`, 0, "| 1 | 2 |"],
  [`${s}/pdf-files/scripts/from_markdown.py d.md d.pdf`], [`${s}/pdf-files/scripts/pages.py text d.pdf`, 0, "Title é"],
  [`${s}/pdf-files/scripts/pages.py merge m.pdf d.pdf d.pdf`], [`${s}/pdf-files/scripts/pages.py take m.pdf 2,1 t.pdf`], [`${s}/pdf-files/scripts/pages.py rotate m.pdf 1 90 r.pdf`], [`${s}/pdf-files/scripts/pages.py info r.pdf`, 0, "4 pages"],
  ["python3 book.py"], [`${s}/spreadsheets/scripts/check.py s.xlsx`, 0, "OK"], [`${s}/spreadsheets/scripts/check.py bad.xlsx`, 1], [`${s}/spreadsheets/scripts/show.py s.xlsx --formulas`, 0, "SUM"],
  [`${s}/presentations/scripts/build.py k.json k.pptx`], [`${s}/presentations/scripts/show.py k.pptx`, 0, "Notes: n"],
  [`${s}/write-a-skill/scripts/check.py /skills/plan-in-parallel`], [`${s}/write-a-skill/scripts/check.py my-skill`],
  [`${s}/data-and-charts/scripts/profile.py de.csv`, 0, "1234.5"], [`${s}/data-and-charts/scripts/profile.py s.xlsx`, 0, "Cost"], ["python3 adds.py", 0, "2000.0"],
  ...["line", "bar", "scatter"].map((kind): [string] => [`${s}/data-and-charts/scripts/chart.py two.csv --kind ${kind} --x x --y y --group g --title Größe --out ${kind}.png`]),
  [`${s}/data-and-charts/scripts/chart.py two.csv --kind histogram --x y --title T --out histogram.png`],
  [`${s}/data-and-charts/scripts/chart.py de.csv --kind bar --x Monat --y umsatz2 --title T --out no.png`, 2, 'There is no column "umsatz2". Columns: Monat, Umsatz.'],
];

type Result = { command: string; exitCode: number | null; output: string };
const places: Record<string, { host: string; engine: CommandEngine; results: Result[] }> = {};
/** One after the other in one place, because later ones use what earlier ones made. */
async function runAll(name: string, open: (place: EnginePlace) => CommandEngine): Promise<void> {
  const base = mkdtempSync(`/data/scripts-${name}-`);
  const [host, skills, temporary] = ["workspace", "skills", "tmp"].map((each) => join(base, each)) as [string, string, string];
  for (const folder of [host, temporary, join(host, "my-skill")]) mkdirSync(folder, { recursive: true });
  cpSync("skills", skills, { recursive: true });
  for (const [file, text] of Object.entries(given)) writeFileSync(join(host, file), text);
  const engine = open({
    userId: name, conversationId: "c", workspaceId: null, folder: "/workspace", files: null, spillFolder: base, egressSocket: async () => undefined, refusedHosts: () => [], hosts: () => [],
    roots: () => [{ inside: "/workspace", host, writable: true }, { inside: "/skills", host: skills, writable: false }, { inside: "/tmp", host: temporary, writable: true }],
  });
  const results: Result[] = [];
  for (const [command] of steps) results.push({ command, ...(({ exitCode, output }) => ({ exitCode, output }))(await engine.run(command, { signal: new AbortController().signal })) });
  places[name] = { host, engine, results };
}

beforeAll(async () => {
  await builtIn.check();
  expect(builtIn.status(null, null)).toMatchObject({ engine: "built-in" });
  await Promise.all([runAll("sandbox", sandboxSource(() => ({ available: true })).open), runAll("shell", builtIn.open)]);
}, 300_000);
afterAll(() => builtIn.close());

describe("the scripts of the skills that come with the app", () => {
  it("are all tried here", () => {
    const scripts = readdirSync("skills").flatMap((skill) => (existsSync(`skills/${skill}/scripts`) ? readdirSync(`skills/${skill}/scripts`).filter((file) => file.endsWith(".py")).map((file) => `${skill}/scripts/${file}`) : []));
    const used = [...steps.map(([command]) => command), "/skills/spreadsheets/scripts/look.py"].join("\n");
    expect(scripts.filter((script) => !used.includes(script))).toEqual([]);
  });
  it.each(["sandbox", "shell"])("do their work: %s", (name) => {
    const results = places[name]?.results ?? [];
    expect(results).toHaveLength(steps.length);
    for (const [index, [command, exitCode = 0, prints = ""]] of steps.entries()) {
      expect(results[index]?.exitCode, `${command}\n${results[index]?.output}`).toBe(exitCode);
      expect(results[index]?.output, command).toContain(prints);
    }
  });
  it("say the same in both places", () => {
    expect(places["shell"]?.results).toEqual(places["sandbox"]?.results);
  });
  it("make files with the same text in both places", async () => {
    const made = (name: string) => readdirSync(places[name]?.host ?? "").toSorted();
    expect(made("shell").filter((file) => file !== "__pycache__")).toEqual(made("sandbox").filter((file) => file !== "__pycache__"));
    const documents = made("sandbox").filter((file) => /\.(docx|pdf|xlsx|pptx)$/.test(file));
    expect(documents).toHaveLength(8);
    for (const file of documents) {
      const [shell, sandbox] = await Promise.all(["shell", "sandbox"].map((name) => extractText(readFileSync(join(places[name]?.host ?? "", file)), file)));
      expect(sandbox?.kind, file).toBe("text");
      expect(shell, file).toEqual(sandbox);
    }
  });
  it.each(["sandbox", "shell"])("draw pictures of 1600 by 1000 points: %s", (name) => {
    for (const kind of ["line", "bar", "scatter", "histogram"]) {
      const picture = readFileSync(join(places[name]?.host ?? "", `${kind}.png`));
      expect([picture.subarray(1, 4).toString(), picture.readUInt32BE(16), picture.readUInt32BE(20)], kind).toEqual(["PNG", 1600, 1000]);
    }
  });
});

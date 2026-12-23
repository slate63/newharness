/** The files made of items, opened by other programs. Build the image first, then: node tests/container/exports.ts. The container has no network at all. */
import { execFileSync } from "node:child_process";

let failures = 0;
const check = (name: string, ok: boolean, detail = "") => { console.log(`${ok ? "pass" : "FAIL"}  ${name}${ok ? "" : `  [${detail.slice(0, 400)}]`}`); if (!ok) failures++; };

/** Makes a file as the server does, and gives what the Python program says of it, which finds it as `made`. */
function opened(input: { type: string; content: string; format: string }, python: string): string {
  const whole = { title: "Plan", language: "", paper: "a4", pictures: [], today: "2026-12-23", ...input };
  const make = `import { writeFileSync } from "node:fs";
    import { runExport } from "/app/packages/core/src/items/export/run-export.ts";
    writeFileSync("/tmp/made", (await runExport(${JSON.stringify(whole)}, console.error)).bytes);`;
  try {
    return execFileSync("docker", ["run", "--rm", "--network", "none", "-i", "--entrypoint", "sh", process.env.NH_IMAGE ?? "newharness-server", "-c", 'node --input-type=module -e "$0" && python3 -c "$1"', make, python], { encoding: "utf8" }).trim();
  } catch (error) { return String((error as { stderr?: string }).stderr || error); }
}

const headings = opened(
  { type: "markdown", format: "docx", content: "# One\n\n## Two\n\n### Three\n\n| Item | Cost |\n|---|---|\n| Tea | 3 |\n\nA word[^1] and $x^2$.\n\n[^1]: A note.\n" },
  "import docx, json; made = docx.Document('/tmp/made'); print(json.dumps([[p.style.name, p.text] for p in made.paragraphs if p.style.name.startswith('Heading')] + [[c.text for c in r.cells] for r in made.tables[0].rows]))",
);
check("python-docx opens a Word file and finds its headings and its table", headings === JSON.stringify([["Heading 1", "One"], ["Heading 2", "Two"], ["Heading 3", "Three"], ["Item", "Cost"], ["Tea", "3"]]).replaceAll(",", ", "), headings);

process.exit(failures ? 1 : 0);

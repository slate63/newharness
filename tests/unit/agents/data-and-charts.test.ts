import { existsSync, readdirSync, readFileSync } from "node:fs";
import { basename, join } from "node:path";
import { expect, it } from "vitest";
import { estimateTokens } from "../../../packages/core/src/conversation/tokens.ts";
import { parseSkill } from "../../../packages/core/src/skills/format.ts";

const bundled = join(import.meta.dirname, "../../../skills");
const folder = join(bundled, "data-and-charts");
const file = (path: string) => readFileSync(join(folder, path), "utf8");
const read = (name: string) => parseSkill(readFileSync(join(bundled, name, "SKILL.md"), "utf8"), name);

it("the skill for data and charts is read without warnings and is short", () => {
  const { header, instructions, warnings } = parseSkill(file("SKILL.md"), basename(folder));
  expect(warnings).toEqual([]);
  expect(header).toMatchObject({ name: "data-and-charts", modelMayActivate: true, userMayActivate: true, unsupported: [] });
  // The list of skills shows the model 200 characters; what comes after them would be lost.
  expect(header.description.length).toBeLessThanOrEqual(200);
  expect(estimateTokens(instructions)).toBeLessThan(1200);
});

it("it looks at the file before it calculates and draws, and names only scripts that are there", () => {
  const { instructions } = read("data-and-charts");
  const named = [...instructions.matchAll(/\/skills\/data-and-charts\/scripts\/(\w+\.py)/g)].map((match) => match[1] as string);
  expect(new Set(named)).toEqual(new Set(readdirSync(join(folder, "scripts")).filter((name) => name.endsWith(".py"))));
  expect(named.indexOf("profile.py")).toBeLessThan(named.indexOf("chart.py"));
  for (const name of named) expect(existsSync(join(folder, "scripts", name))).toBe(true);
});

it("it says what to do where its scripts cannot run", () => {
  const { instructions } = read("data-and-charts");
  const without = instructions.split("## If the scripts cannot run")[1] ?? "";
  expect(without).toContain("Tell the user");
  expect(without).toContain("/panel-lib/chart.js");
});

it("the scripts start no program and use only pandas, matplotlib and what Python brings", () => {
  const allowed = ["argparse", "codecs", "csv", "math", "os", "re", "sys", "warnings", "pandas", "matplotlib", "profile"];
  for (const name of ["profile.py", "chart.py"]) {
    const modules = [...file(`scripts/${name}`).matchAll(/^\s*(?:import|from) (\w+)/gm)].map((match) => match[1] as string);
    expect(modules).toContain("pandas");
    expect(modules.filter((module) => !allowed.includes(module))).toEqual([]);
  }
});

it("the skills for Word and PowerPoint say that a PDF does not keep the layout", () => {
  for (const name of ["word-documents", "presentations"]) expect(read(name).instructions).toContain("I can take over the text and tables, not the exact layout.");
});

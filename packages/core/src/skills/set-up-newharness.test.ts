import { readFileSync } from "node:fs";
import { basename, join } from "node:path";
import { expect, it } from "vitest";
import { changeTools } from "../built-in/change-tools.ts";
import { readGuide } from "../built-in/guide.ts";
import { readTools } from "../built-in/read-tools.ts";
import { estimateTokens } from "../conversation/tokens.ts";
import { parseSkill } from "./format.ts";

const folder = join(import.meta.dirname, "../../../../skills/set-up-newharness");
const tools = [...readTools, ...changeTools].map(({ name }) => name);

it("the setup skill is short, names only tools that exist, and covers every step", () => {
  const { header, instructions, warnings } = parseSkill(readFileSync(join(folder, "SKILL.md"), "utf8"), basename(folder));
  expect(warnings).toEqual([]);
  expect(header).toMatchObject({ userMayActivate: true, modelMayActivate: true });
  expect(estimateTokens(instructions)).toBeLessThan(1200);
  const named = [...instructions.matchAll(/newharness\.(\w+)/g)].map((match) => match[1] as string);
  expect(named.filter((name) => !tools.includes(name))).toEqual([]);
  // What is ready-made is looked for before anybody has to know an address.
  expect(named.indexOf("list_services")).toBeGreaterThan(-1);
  expect(named.indexOf("list_services")).toBeLessThan(named.indexOf("add_mcp_server"));
  for (const step of ["Model and test", "Which model does what", "Certificate", "Second factor", "Invite people", "MCP servers", "Project", "Memory", "Backup"]) expect(instructions).toContain(`| ${step} |`);
});

it("the guide has something to say on every topic the skill asks for", () => {
  const guide = join(import.meta.dirname, "../../../../docs/administration.md");
  const titles = ["home network", "private network", "internet", "backup"].map((topic) => readGuide(guide, topic).split("\n")[0]);
  expect(titles).toEqual(["From your home network", "With a certificate, for an office or private network", "From the internet", "Backup and restore"]);
});

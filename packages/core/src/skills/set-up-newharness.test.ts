import { readFileSync } from "node:fs";
import { basename, join } from "node:path";
import { expect, it } from "vitest";
import { estimateTokens } from "../conversation/tokens.ts";
import { parseSkill } from "./format.ts";

const folder = join(import.meta.dirname, "../../../../skills/set-up-newharness");
/** The tools of the built-in MCP server that this skill may name. */
const tools = [
  "setup_status", "get_settings", "list_models", "list_mcp_servers", "list_work", "guide", "save_model_connection", "test_model", "remove_model_connection", "set_model_roles", "change_settings", "change_server_settings",
  "add_mcp_server", "switch_mcp_server", "switch_skill", "create_project", "create_workspace", "create_job", "create_schedule",
];

it("the setup skill is short, names only tools that exist, and covers every step", () => {
  const { header, instructions, warnings } = parseSkill(readFileSync(join(folder, "SKILL.md"), "utf8"), basename(folder));
  expect(warnings).toEqual([]);
  expect(header).toMatchObject({ userMayActivate: true, modelMayActivate: true });
  expect(estimateTokens(instructions)).toBeLessThan(1200);
  const named = [...instructions.matchAll(/newharness\.(\w+)/g)].map((match) => match[1] as string);
  expect(named.filter((name) => !tools.includes(name))).toEqual([]);
  for (const step of ["Model and test", "Which model does what", "Certificate", "Second factor", "Invite people", "MCP servers", "Project", "Memory", "Backup"]) expect(instructions).toContain(`| ${step} |`);
});

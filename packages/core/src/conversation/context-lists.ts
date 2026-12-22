import type { ContextItem, ContextLists } from "@newharness/protocol";
import type { Services } from "../server/services.ts";
import { helperNames } from "../helpers/kinds.ts";
import { memoryLine } from "../memory/memories.ts";
import { catalogueLine } from "../skills/service.ts";
import { describeTool } from "../tools/call-tool.ts";
import type { UserSpace } from "../users/space.ts";
import { estimateTokens } from "./tokens.ts";

/**
 * What the conversation was given by name, and what the assistant can still look up. Read from the prefix as it was built, because that
 * is what the model has: a tool or skill added since is only there on demand. Starts no MCP server.
 */
export function contextLists(s: Services, space: UserSpace, id: string): ContextLists {
  const conversation = space.conversation(id);
  const store = space.storeFor(id);
  const event = store.path(id).findLast((each) => each.kind === "prefix");
  if (!event) return { tools: [], mcpTools: [], mcpToolsOnDemand: [], skills: [], skillsOnDemand: [], memories: [], helpers: [] };
  const { system, background, tools } = store.prefix(event.id);
  const { model } = event.body.model;
  const sized = (name: string, text: string): ContextItem => ({ name, tokens: estimateTokens(text, model) });
  const has = new Set(tools.map((tool) => tool.function.name));
  const split = <T>(all: readonly T[], inPrefix: (entry: T) => boolean, item: (entry: T) => ContextItem) => {
    const { yes = [], no = [] } = Object.groupBy(all, (entry) => (inPrefix(entry) ? "yes" : "no"));
    return [yes.map(item), no.map(item)] as const;
  };
  const lines = new Set(system.split("\n"));
  const [mcpTools, mcpToolsOnDemand] = split(has.has("call_tool") ? s.connectors.readyNow(space.id).filter((found) => found.setting !== "block") : [], (found) => lines.has(found.full), (found) => sized(found.full, describeTool(found)));
  const [skills, skillsOnDemand] = split(has.has("activate_skill") ? s.skills.library(space).usable(conversation.projectId).filter((skill) => skill.modelMayActivate) : [], (skill) => lines.has(catalogueLine(skill)), (skill) => sized(skill.name, catalogueLine(skill)));
  const remembered = new Set(background.split("\n"));
  return {
    tools: tools.map((tool) => sized(tool.function.name, JSON.stringify(tool))),
    mcpTools, mcpToolsOnDemand, skills, skillsOnDemand,
    memories: s.memories.list(space).flatMap((memory) => (remembered.has(memoryLine(memory)) ? [sized(memory.text, memoryLine(memory))] : [])),
    helpers: has.has("delegate") ? [...helperNames] : [],
  };
}

import type { ContextItem, ContextLists } from "@newharness/protocol";
import type { Services } from "../server/services.ts";
import { helperNames, mayReach } from "../helpers/kinds.ts";
import { helpersPart } from "../helpers/offer.ts";
import { catalogueLine } from "../skills/service.ts";
import { describeTool } from "../tools/call-tool.ts";
import type { UserSpace } from "../users/space.ts";
import { estimateTokens } from "./tokens.ts";

/**
 * What the conversation was given by name, and what the assistant can still look up. The first is what was noted when the prefix was
 * built, because that is what the model has: a memory deleted since is still in it, and a skill added since is only there on demand.
 * Starts no MCP server.
 */
export function contextLists(s: Services, space: UserSpace, id: string): ContextLists {
  const conversation = space.conversation(id);
  const store = space.storeFor(id);
  const event = store.path(id).findLast((each) => each.kind === "prefix");
  if (!event) return { tools: [], mcpTools: [], mcpToolsOnDemand: [], skills: [], skillsOnDemand: [], memories: [], helpers: [] };
  const { tools, parts } = store.prefix(event.id);
  const { model } = event.body.model;
  const sized = (name: string, text: string): ContextItem => ({ name, tokens: estimateTokens(text, model) });
  const has = new Set(tools.map((tool) => tool.function.name));
  const given = (part: string) => parts.find((each) => each.name === part)?.items ?? [];
  const [mcpTools, skills] = [given("Connector schemas"), given("Skill catalogue")];
  const others = (items: ContextItem[], from: ContextItem[]) => items.filter((item) => !from.some((each) => each.name === item.name));
  return {
    tools: tools.map((tool) => sized(tool.function.name, JSON.stringify(tool))), mcpTools, skills, memories: given("Memories"),
    mcpToolsOnDemand: has.has("call_tool") ? others(s.connectors.readyNow(space.id, conversation.workspaceId).filter((found) => found.setting !== "block" && mayReach(conversation, found)).map((found) => sized(found.full, describeTool(found))), mcpTools) : [],
    skillsOnDemand: has.has("activate_skill") ? others(s.skills.library(space).usable(conversation.projectId).filter((skill) => skill.modelMayActivate).map((skill) => sized(skill.name, catalogueLine(skill))), skills) : [],
    helpers: has.has("delegate") ? [...helperNames, ...given(helpersPart).map(({ name }) => name)] : [],
  };
}

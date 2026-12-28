import type { StartDraft } from "@newharness/protocol";
import type { FoundTool } from "../connectors/manager.ts";
import { toolHash } from "../connectors/history.ts";
import type { EngineHooks } from "../conversation/engine.ts";
import type { StoredConversation } from "../conversation/store.ts";
import { holdsWebText } from "../conversation/web-text.ts";
import { UserError } from "../errors.ts";
import { underWay } from "../jobs/jobs.ts";
import { rootOf } from "../online/root.ts";
import type { LeaveAnswer } from "../permissions/leaving.ts";
import { privateSources } from "../permissions/private-material.ts";
import type { Services } from "../server/services.ts";
import type { Answer, Ask } from "../tools/tool.ts";
import type { UserSpace } from "../users/space.ts";
import { nobodyThere, startIdOf } from "./present.ts";
import { startsOf } from "./starts.ts";

export { present } from "./present.ts";

const nobodyAnswers = "Nobody is there to answer. Take the simplest meaning and say so.";
const no = (request: Ask): Answer | undefined => {
  // It waits for a computer and not for a person.
  if (request.kind === "device") return undefined;
  if (request.kind === "question") return { kind: "question", text: nobodyAnswers };
  return request.kind === "permission" || request.kind === "change" ? { kind: request.kind, allow: false } : { kind: request.kind, accept: false };
};

/**
 * Answers in place of a person for work that began by itself. It only ever says no, or how to go on without an answer. Nothing means that the
 * question waits for the person: they chose that for this start, or they have written here and count as there.
 * While a job that belongs to a feature is at work, nobody counts as there.
 */
export const unattended = (services: Services): EngineHooks["unattended"] => (space: UserSpace, { id }: StoredConversation, request: Ask) => {
  const { jobs } = services, root = rootOf(space, id), owned = jobs.ownerOf(space, root) && jobs.forConversation(space, root);
  if (owned && underWay.includes(owned.state)) return no(request);
  if (!nobodyThere(space, id)) return undefined;
  // The app itself is changed only with somebody there who asked for it, whatever was chosen for the start.
  if (request.kind === "change") return no(request);
  const startId = startIdOf(space, id);
  return startsOf(services).list(space).find((start) => start.id === startId)?.whenAsked === "refuse" ? no(request) : undefined;
};

/** A tool that a start may use without asking, as it was when the person named it. Another connection can take over a name, and a server can change what a tool does. */
export type NamedTool = Pick<FoundTool, "full" | "connectorId"> & { hash: string };

/** Looks up the tools that the person names in a start. `before`: those it had, which stay while their MCP server is not running. */
export async function nameTools({ connectors }: Pick<Services, "connectors">, userId: string, { does, tools }: Pick<StartDraft, "does" | "tools">, before: readonly NamedTool[]): Promise<NamedTool[]> {
  if (!tools.length) return [];
  if (does.kind !== "agent" && does.kind !== "chat") throw new UserError("invalid", "Only agent work and chats use MCP tools.");
  const there = await connectors.tools(userId, does.kind === "agent" ? does.workspaceId : null);
  return [...new Set(tools)].map((full) => {
    const found = there.find((tool) => tool.full === full);
    if (!found) {
      const known = before.find((tool) => tool.full === full);
      if (known) return known;
      throw new UserError("not-found", `There is no MCP tool ${full} now. Its MCP server has to be running, and the tool must not be blocked.`);
    }
    if (found.builtIn || alwaysAsks(found)) throw new UserError("refused", `${full} always asks you, so a start cannot use it without asking.`);
    return { full, connectorId: found.connectorId, hash: toolHash(found.tool) };
  });
}
const alwaysAsks = (tool: FoundTool): boolean => tool.alwaysAsks || tool.asksItself === true;

/**
 * Whether the start that this conversation, or the one it helps, belongs to named the tool, so that its usual card is answered already. The person
 * agreed to the tool, the task and the place together, so it is no longer so when anything else has come in: another message, text from the web, or
 * something private but the start's own workspace or project and what the tool's own MCP server said.
 */
export function mayRunNamed(services: Services, space: UserSpace, conversationId: string, tool: FoundTool, leaving: LeaveAnswer): boolean {
  if ((!leaving.ok && ("refuse" in leaving || leaving.ask.personOnly)) || tool.builtIn || alwaysAsks(tool) || !nobodyThere(space, conversationId)) return false;
  const root = rootOf(space, conversationId);
  const starts = startsOf(services), startId = startIdOf(space, root), start = starts.list(space).find((each) => each.id === startId);
  if (!start || !starts.namedTools(space, start.id).some((each) => each.full === tool.full && each.connectorId === tool.connectorId && each.hash === toolHash(tool.tool))) return false;
  // A program with a key can write here too, and those words were not agreed to.
  const messages = space.storeFor(root).events(root).filter((event) => event.kind === "user");
  if (messages.length !== 1 || messages[0]?.body.text !== start.prompt) return false;
  if (holdsWebText(space, conversationId)) return false;
  const { does } = start;
  const own = does.kind === "agent" ? { workspaceId: does.workspaceId } : does.kind === "chat" && does.projectId !== null ? { projectId: does.projectId } : {};
  return privateSources(services, space, conversationId, own).every((source) => source.connectorId === tool.connectorId);
}

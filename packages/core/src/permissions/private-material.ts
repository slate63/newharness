import type { ConversationEvent } from "@newharness/protocol";
import { builtInId } from "../built-in/server.ts";
import { slug } from "../connectors/manager.ts";
import type { Services } from "../server/services.ts";
import type { UserSpace } from "../users/space.ts";

const plain = (name: string) => name.replace(/\s+/g, " ").trim();
/** The full name of the tool a call asked for, when its result does not say. */
function toolAsked(path: readonly ConversationEvent[], callId: string): string {
  const call = path.flatMap((event) => (event.kind === "assistant" ? event.body.toolCalls : [])).findLast((each) => each.id === callId);
  try { return String((JSON.parse(call?.arguments ?? "{}") as { name?: unknown } | null)?.name ?? ""); } catch { return ""; }
}

/**
 * Names of what the conversation holds of the person's own, each once: whatever carries words out of it asks first when there are any.
 * - `workspace <name>`: the workspace of agent work. No other entry begins with `workspace `, so a caller can leave it out.
 * - `file <name>`: an attached file, also one that waits to be sent, because the model can read it already; and a reference file of the project,
 *   also when the conversation has left the project since.
 * - `MCP server <name>`: what a server that somebody added answered, also with an error, and a prompt of it. A call that was refused brought nothing.
 * - `the chat it continues`: a summary took the place of that chat, and it does not say what the chat had read.
 * - what features add by their `privateText`; one that cannot answer is named too, so that nothing leaves unasked.
 * A helper holds everything that the conversation it works for holds.
 */
export function privateMaterial(services: Services, space: UserSpace, conversationId: string): string[] {
  const { kind, workspaceId, projectId, parentId, seed } = space.conversation(conversationId);
  const store = space.storeFor(conversationId);
  const path = store.path(conversationId);
  const names: string[] = [];
  if (kind === "agent" && workspaceId) names.push(`workspace ${plain(services.workspaceName(space, workspaceId))}`);
  if (seed) names.push("the chat it continues");
  names.push(...store.attachments(conversationId).map((file) => `file ${plain(file.name)}`));

  const references = projectId ? services.projects.get(space, projectId).files.map((file) => file.name) : [];
  let hadReferences = false;
  const server = (called: string) => `MCP server ${plain(services.connectors.list(space.id).find((each) => slug(each.name) === slug(called))?.name ?? called)}`;
  for (const event of path) {
    if (event.kind === "prefix") hadReferences ||= store.prefix(event.id).parts.some((part) => part.name === "Reference files");
    if (event.kind === "notice") { const [, from] = /^prompt:([^:]+):/.exec(event.body.label) ?? []; if (from) names.push(server(from)); }
    if (event.kind !== "tool") continue;
    const detail = (event.body.detail ?? {}) as { connector?: string; builtIn?: boolean; invalid?: boolean; notAllowed?: boolean; sources?: string[] };
    if (event.body.name === "find") references.push(...(detail.sources ?? []));
    if (event.body.name !== "call_tool" || detail.builtIn || detail.invalid || detail.notAllowed) continue;
    if (detail.connector) names.push(`MCP server ${plain(detail.connector)}`);
    else if (event.body.summary === "failed") {
      // The call broke off, and what the server said about it is in the result. Only the call itself still says which server it was.
      // It can be the tool's name alone, as call_tool takes it.
      const asked = toolAsked(path, event.body.callId);
      const tool = services.connectors.readyNow(space.id).find((each) => each.full === asked || each.tool.name === asked);
      const from = tool ? tool.full.slice(0, tool.full.indexOf(".")) : (asked.split(".")[0] ?? "");
      if (from && from !== builtInId) names.push(server(from));
    }
  }
  if (hadReferences && !references.length) names.push("file of a project this was in");
  names.push(...references.map((name) => `file ${plain(name)}`));

  names.push(...services.privateText(space, conversationId).map(plain).filter(Boolean).map((name) => (/^workspace\b/i.test(name) ? `material of ${name}` : name)));
  if (parentId) names.push(...privateMaterial(services, space, parentId));
  return [...new Set(names)];
}

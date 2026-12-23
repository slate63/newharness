import { isServerOf } from "@newharness/protocol";
import { asSource, quoteOutside } from "../conversation/source.ts";
import type { StoredConversation } from "../conversation/store.ts";
import { UserError } from "../errors.ts";
import type { ReadAddress } from "../feature.ts";
import { modelName } from "../files/made.ts";
import { limitsServers, mayReach } from "../helpers/kinds.ts";
import { decide } from "../permissions/permissions.ts";
import type { Services } from "../server/services.ts";
import type { ToolContext, ToolOutput } from "../tools/tool.ts";
import type { UserSpace } from "../users/space.ts";
import { PermissionMissing, ServerHeld, SignInLapsed } from "./manager.ts";
import { placesOf, readResult } from "./results.ts";

type Answer = Awaited<ReturnType<ReadAddress["read"]>>;
/** A link as the result that brought it keeps it. `connector` is what its server was called there. */
type Given = { key: string; connectorId: string; uri: string; title: string; connector: string; /** When it was given. */ at: string };
type Detail = { connector?: string; links?: Omit<Given, "connector" | "at">[] };

/** Said by the app itself. Nobody was asked for the link. */
const refused = (text: string): ToolOutput => ({ ok: false, text, summary: "link not read", detail: { builtIn: true, notAllowed: true } });

/** The link with this key that a tool gave this conversation, or the one it helps. */
function linkOf(space: UserSpace, conversationId: string, key: string): Given | undefined {
  for (const { kind, at, body } of space.storeFor(conversationId).path(conversationId).toReversed()) {
    if (kind !== "tool" || body.name !== "call_tool") continue;
    const { connector = "", links = [] } = (body.detail ?? {}) as Detail;
    const link = links.find((each) => each.key === key);
    if (link) return { ...link, connector, at };
  }
  const { parentId } = space.conversation(conversationId);
  return parentId ? linkOf(space, parentId, key) : undefined;
}

/** Links that tools returned, as addresses of `read`. The MCP server that gave one is asked for it. Nothing is ever fetched from the link's own address. */
export function linkReads(services: Pick<Services, "config" | "connectors" | "spaces">): ReadAddress {
  const { config, connectors, spaces } = services;
  /** Why the server of a link is not asked now. */
  async function problemOf(userId: string, conversation: StoredConversation, { connectorId }: Given): Promise<string | undefined> {
    // One that is on and not running, such as after a restart, is started by this.
    await connectors.tools(userId, conversation.workspaceId);
    const server = connectors.list(userId).find((each) => each.id === connectorId);
    if (!server) return "The MCP server that gave this link was removed, so the link cannot be read.";
    if (!isServerOf(server, conversation.workspaceId)) return "The MCP server that gave this link belongs to another workspace, so the link cannot be read.";
    if (!server.enabled) return server.problem || `The MCP server ${server.name} is switched off, so its link cannot be read.`;
    if (server.state === "needs-sign-in") return `The user has to sign in to ${server.name} before its link can be read. Tell them; do not try again.`;
    return server.state === "ready" ? undefined : `The MCP server ${server.name} is not running, so its link cannot be read. The user can look at it on the MCP screen.`;
  }

  async function read(path: string, { userId, conversation, signal }: ToolContext): Promise<Answer> {
    const space = spaces.get(userId);
    const link = linkOf(space, conversation.id, path.slice("/links/".length));
    const missing = refused(`There is no link ${path} in this conversation.`);
    if (!link) return missing;
    // A link of the conversation it works for can be from a server that a helper does not reach.
    if (limitsServers(conversation) && !(await connectors.tools(userId, conversation.workspaceId)).some((tool) => tool.connectorId === link.connectorId && mayReach(conversation, tool))) return missing;
    const mode = conversation.kind === "agent" ? space.conversation(conversation.id).mode : "ask";
    if (decide({ kind: "connector", name: link.connector, setting: "allow" }, mode) === "block") return refused("Plan mode is on: MCP servers are not used.");
    const problem = await problemOf(userId, conversation, link);
    if (problem !== undefined) return refused(problem);

    const { connector, connectorId, uri } = link;
    const source = { name: `${connector}: ${link.title}` };
    const log = (error: unknown) => config.log(`A link of the MCP server ${connector}: ${error instanceof Error ? (error.stack ?? error.message) : String(error)}`);
    const failed = (text: string): ToolOutput => ({ ok: false, text, summary: "failed", detail: { connector, connectorId } });
    try {
      const contents = await connectors.resourceContents(userId, connectorId, uri, { signal, given: link.at });
      const places = placesOf(services, space, { conversationId: conversation.id, connectorId, from: `A link of the MCP server ${connector}`, signal });
      const { text, made, toModel } = await readResult({ content: contents.map((resource) => ({ type: "resource", resource })) }, "link", places);
      return { text, summary: `read the link ${quoteOutside(modelName(link.title))} from ${connector}`, detail: { connector, connectorId, ...(made && { made }), ...(toModel && { toModel }) }, source };
    } catch (error) {
      if (signal.aborted) throw error;
      if (error instanceof ServerHeld) return refused(error.message);
      if (error instanceof SignInLapsed) return failed(error.forModel);
      if (error instanceof UserError || error instanceof PermissionMissing) return failed(error.message);
      log(error);
      // The server chooses the words of its errors too.
      return failed(`The link could not be read: ${asSource(source.name, error instanceof Error ? error.message : String(error))}`);
    }
  }
  // Each result that brings a link says how to read it, so the definition of `read` says nothing of them.
  return { takes: (path) => path.startsWith("/links/"), describe: "", read };
}

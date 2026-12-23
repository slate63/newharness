import type { ConversationEvent } from "@newharness/protocol";
import { isPublicStart, isUnread } from "../attachments/attachments.ts";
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

/** Something of the person's own. The name is for people: two connections can have the same one. */
export type PrivateSource = { name: string; /** The connection a result came from; null for everything else. */ connectorId: string | null };
/** Stands for what a helper read when nothing says what it was. */
export const unknownSource: PrivateSource = { name: "what a helper read", connectorId: null };
const once = (sources: readonly PrivateSource[]): PrivateSource[] => [...new Map(sources.map((source) => [JSON.stringify([source.name, source.connectorId]), source])).values()];
/** What helpers read, for whoever gets their reports. One that worked and does not say what it read counts too. */
export const readByHelpers = (outcomes: readonly { turns: number; private?: PrivateSource[] }[]): PrivateSource[] =>
  once(outcomes.flatMap((outcome) => outcome.private ?? (outcome.turns > 0 ? [unknownSource] : [])));

/** Only the entry of the conversation's own workspace begins with `workspace `. */
const notWorkspace = (name: string) => (/^workspace\b/i.test(name) ? `material of ${name}` : name);

/**
 * What the conversation holds of the person's own, each once: whatever carries words out of it asks first when there is any.
 * - `workspace <name>`: the workspace of agent work. No other entry begins with `workspace `, so a caller can leave it out.
 * - `file <name>`: an attached file, also one that waits to be sent, because the model can read it already; one that the model read while it waited,
 *   also when it was taken away since or stayed behind in the conversation this is a fork of; and a reference file of the project, also when the
 *   conversation has left the project since. What started work by itself counts unless it was public, such as an entry of a feed.
 * - `MCP server <name>`: what a server that somebody added answered, also with an error, and a prompt of it. A call that was refused brought nothing.
 * - `the chat it continues`: a summary took the place of that chat, and it does not say what the chat had read.
 * - what features add by their `privateText`; one that cannot answer is named too, so that nothing leaves unasked.
 * - what a helper read whose report is in the conversation, or in a helper's brief, by the names it had there. The helper itself is gone by then.
 * A helper holds everything that the conversation it works for holds.
 * `without` leaves out this workspace and the reference files of this project, wherever they would be named, and with `unread` the
 * files that wait to be sent and that the model has not read. It leaves out nothing else.
 */
export function privateSources(services: Services, space: UserSpace, conversationId: string, without: { workspaceId?: string; projectId?: string; unread?: boolean } = {}): PrivateSource[] {
  const { kind, workspaceId, projectId, parentId, seed, helper, filesRead = [] } = space.conversation(conversationId);
  const store = space.storeFor(conversationId);
  const path = store.path(conversationId);
  const sources: PrivateSource[] = [];
  const add = (name: string, connectorId: string | null = null) => { sources.push({ name, connectorId }); };
  const passedOn = (read: readonly PrivateSource[]) => { for (const { name, connectorId } of read) add(notWorkspace(name), connectorId); };
  if (kind === "agent" && workspaceId && workspaceId !== without.workspaceId) add(`workspace ${plain(services.workspaceName(space, workspaceId))}`);
  if (seed) add("the chat it continues");
  passedOn(helper?.private ?? []);
  const events = without.unread ? store.events(conversationId) : [];
  for (const file of store.attachments(conversationId)) if (!isPublicStart(file) && (!without.unread || !isUnread(events, file))) add(`file ${plain(file.name)}`);
  for (const name of filesRead) add(`file ${plain(name)}`);

  // Only the id tells whether something came from the project that is left out. What was written down without one counts as from another.
  const leftOut = (from: string | undefined) => from !== undefined && from === without.projectId;
  const references = projectId && !leftOut(projectId) ? services.projects.get(space, projectId).files.map((file) => file.name) : [];
  let hadReferences = false;
  /** Of a server that is known only by what it was called, so its connection is not known. */
  const called = (name: string) => add(`MCP server ${plain(services.connectors.list(space.id).find((each) => slug(each.name) === slug(name))?.name ?? name)}`);
  for (const event of path) {
    if (event.kind === "prefix") hadReferences ||= store.prefix(event.id).parts.some((part) => part.name === "Reference files" && !leftOut(part.projectId));
    if (event.kind === "notice") { const [, from] = /^prompt:([^:]+):/.exec(event.body.label) ?? []; if (from) called(from); }
    if (event.kind !== "tool") continue;
    const detail = (event.body.detail ?? {}) as {
      connector?: string; connectorId?: string; builtIn?: boolean; invalid?: boolean; notAllowed?: boolean; sources?: string[]; projectId?: string; private?: PrivateSource[]; forked?: boolean; reports?: unknown; turns?: number;
    };
    if (event.body.name === "find" && !leftOut(detail.projectId)) references.push(...(detail.sources ?? []));
    // From before it was written down, such a result does not say what its helpers read.
    if ((event.body.name === "delegate" && (detail.reports !== undefined || detail.turns !== undefined)) || (event.body.name === "activate_skill" && detail.forked)) passedOn(detail.private ?? [unknownSource]);
    if (event.body.name === "read" && detail.connectorId && !detail.notAllowed) add(`MCP server ${plain(detail.connector ?? services.connectors.list(space.id).find((each) => each.id === detail.connectorId)?.name ?? "that was removed")}`, detail.connectorId);
    if (event.body.name !== "call_tool" || detail.builtIn || detail.invalid || detail.notAllowed) continue;
    if (detail.connector) add(`MCP server ${plain(detail.connector)}`, detail.connectorId ?? null);
    else if (event.body.summary === "failed") {
      // The call broke off, and what the server said about it is in the result. Only the call itself still says which server it was.
      // It can be the tool's name alone, as call_tool takes it.
      const asked = toolAsked(path, event.body.callId);
      const tool = services.connectors.readyNow(space.id, workspaceId).find((each) => each.full === asked || each.tool.name === asked);
      const from = tool ? tool.full.slice(0, tool.full.indexOf(".")) : (asked.split(".")[0] ?? "");
      if (from && from !== builtInId) called(from);
    }
  }
  if (hadReferences && !references.length) add("file of a project this was in");
  for (const name of references) add(`file ${plain(name)}`);

  for (const name of services.privateText(space, conversationId).map(plain).filter(Boolean)) add(notWorkspace(name));
  if (parentId) sources.push(...privateSources(services, space, parentId, without));
  return once(sources);
}

/** The names of all that, each once. */
export const privateMaterial = (services: Services, space: UserSpace, conversationId: string): string[] =>
  [...new Set(privateSources(services, space, conversationId).map((source) => source.name))];

import { builtInEngine } from "@newharness/protocol";
import { notFound, UserError } from "../errors.ts";
import type { Panel } from "../panel/panel.ts";
import type { UserSpace } from "../users/space.ts";

/** Inside a text the quotation marks would be escaped, so this can only be the mark itself. */
const marked = `body LIKE '%"shelf":true%'`;

/** Where the items lie that belong to no chat: a conversation that is never shown as one. It is made when it is first needed, also without any model. */
export function shelfOf(space: UserSpace): string {
  const row = space.db.get(`SELECT id FROM conversations WHERE ${marked}`);
  if (row) return String(row.id);
  // This connection leads nowhere.
  const model = { connectionId: builtInEngine, model: "" };
  return space.createConversation({ kind: "chat", title: "Library", pinned: false, incognito: false, projectId: null, workspaceId: null, model, window: "chat", effort: "off", mode: "ask", instructions: "", shelf: true }).id;
}
export const isShelf = (space: UserSpace, id: string): boolean => space.db.get(`SELECT 1 AS one FROM conversations WHERE id = ? AND ${marked}`, id) !== undefined;

/** Puts all items of a chat into the library, or none. Says how many. */
export function moveToShelf(panel: Panel, space: UserSpace, conversationId: string): number {
  // Its items are only in memory and in a folder that is wiped. Moving them out would keep what the person was told is never kept.
  if (space.conversation(conversationId).incognito) throw new UserError("invalid", "What was made in an incognito conversation ends with it. Copy what you want to keep to the library first.");
  return panel.list(space, conversationId).length ? panel.moveAll(space, conversationId, shelfOf(space)) : 0;
}

type Named = { id?: unknown; conversationId?: unknown; itemId?: unknown; to?: unknown };
/** The requests that work on one item, wherever it lies. To all others the library is no conversation. */
export function takesShelf(method: string, params: object): boolean {
  return method.startsWith("panel.") || ((method === "shares.preview" || method === "shares.create") && (params as Named).itemId !== undefined);
}
/** Asked for every request, so that a new one which names a conversation is covered too. */
export function refuseShelf(space: UserSpace, method: string, params: object): void {
  const { id, conversationId, to } = params as Named;
  const target = method === "panel.copyTo" ? (to as { id?: unknown } | undefined)?.id : undefined;
  const named = [target, ...(method.startsWith("conversations.") ? [id] : []), ...(takesShelf(method, params) ? [] : [conversationId])];
  if (named.some((each) => typeof each === "string" && isShelf(space, each))) throw notFound("conversation");
}

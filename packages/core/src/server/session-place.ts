import type { StoredConversation } from "../conversation/store.ts";
import { UserError } from "../errors.ts";
import type { UserSpace } from "../users/space.ts";
import { branchOf } from "../workspace/manager.ts";
import type { Services } from "./services.ts";

/*
 * Several conversations can work in one workspace, and its git branch can change under each of them. A conversation remembers where git stood when
 * it last worked (`place`) and since which of its events (`placeSince`). Snapshots from before that event are of another branch's files.
 */

const label = "branch";
const said = (place: string | null | undefined) => { const name = branchOf(place); return name ? `the git branch "${name}"` : place === "detached" ? "a commit that is on no branch" : place === "" ? "no git repository" : "another git branch"; };

function placeOf(s: Services, space: UserSpace, { kind, workspaceId }: StoredConversation): string | undefined {
  return kind === "agent" && workspaceId && s.workspaceExists(space, workspaceId) ? s.workspaceManager.place(space, workspaceId) : undefined;
}

/** Where the workspace stands now, if that is not where this conversation, which is not at work, left it. */
export function movedTo(s: Services, space: UserSpace, conversationId: string): string | undefined {
  const conversation = space.conversation(conversationId);
  // While it works, it may change the branch itself.
  if (conversation.place === null || s.engine.isRunning(conversationId)) return undefined;
  const now = placeOf(s, space, conversation);
  return now === conversation.place ? undefined : now;
}
/** Files of one branch must not be put back over those of another. */
export function mustNotHaveMoved(s: Services, space: UserSpace, conversationId: string): void {
  const now = movedTo(s, space, conversationId);
  if (now !== undefined) throw new UserError("conflict", `This conversation worked on ${said(space.conversation(conversationId).place)}, and the workspace is on ${said(now)} now. Switch back first.`);
}

/** Takes note of a move since the conversation last worked. `since`: the first event that belongs to the new place. */
export function noteMove(s: Services, space: UserSpace, conversationId: string, since: number): void {
  const conversation = space.conversation(conversationId);
  const now = placeOf(s, space, conversation);
  if (now === undefined || now === conversation.place) return;
  space.storeFor(conversationId).update(conversationId, { place: now, ...(conversation.place === null ? {} : { placeSince: since }) });
}

/** At the start of any run. Returns the notice for a model whose earlier replies were about another branch's files, unless it has had it. */
export function arrive(s: Services, space: UserSpace, conversationId: string): { label: string; text: string } | undefined {
  const store = space.storeFor(conversationId);
  noteMove(s, space, conversationId, 1 + Number(store.db.get("SELECT coalesce(max(seq), 0) AS last FROM events WHERE conversation_id = ?", conversationId)?.last));
  const { place, placeSince } = store.get(conversationId);
  const path = placeSince ? store.path(conversationId) : [];
  if (!path.some((event) => event.kind === "assistant" && event.seq < placeSince)) return undefined;
  if (path.some((event) => event.kind === "notice" && event.body.label === label && event.seq >= placeSince)) return undefined;
  return { label, text: `The workspace is on ${said(place)} now, and was not earlier in this conversation. Its files are different: read them again before you rely on them.` };
}

/** At the end of any run. A branch the agent changed to itself is its own doing, of which nobody has to be told. */
export function leave(s: Services, space: UserSpace, conversation: StoredConversation): void {
  const now = placeOf(s, space, conversation);
  if (now === undefined || now === conversation.place) return;
  space.storeFor(conversation.id).update(conversation.id, { place: now });
  if (conversation.place !== null) s.bus.toUser(space.id, { type: "workspaces.changed" });
}

const inWorkspace = (space: UserSpace, workspaceId: string) => [...space.conversations.all(), ...space.incognitoConversations()].filter((conversation) => conversation.workspaceId === workspaceId);

/** Why all of a workspace's files cannot be replaced now, or undefined. */
export function inUse(s: Services, space: UserSpace, workspaceId: string): string | undefined {
  const using = inWorkspace(space, workspaceId);
  if (using.some(({ id }) => s.engine.isRunning(id))) return "An agent is working in this workspace. Wait until it is done, or stop it first.";
  if (using.some(({ id }) => s.workspaces.opened(id)?.background().some((command) => command.running))) return "A command is still running in the background in this workspace. Stop it first.";
  return undefined;
}
/** Before a workspace is moved: conversations from before places were remembered still have to notice it. */
export function rememberPlaces(s: Services, space: UserSpace, workspaceId: string): void {
  const now = s.workspaceManager.place(space, workspaceId);
  if (now === undefined) return;
  for (const { id, place } of inWorkspace(space, workspaceId)) if (place === null) space.storeFor(id).update(id, { place: now });
}

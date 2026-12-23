import type { Conversation, Params } from "@newharness/protocol";
import { attempt, call } from "./calls.ts";
import { onLeft, onPushed } from "./session.ts";
import { createStore } from "./store.ts";

/** The conversation list. Archived ones are loaded only when asked for, and kept in the same map. */
type ListState = { byId: Record<string, Conversation>; loaded: boolean; archiveLoaded: boolean };
const empty: ListState = { byId: {}, loaded: false, archiveLoaded: false };
export const conversations = createStore<ListState>(empty);
onLeft(() => conversations.set(empty));

const put = (state: ListState, list: Conversation[]): Record<string, Conversation> => {
  const byId = { ...state.byId };
  for (const conversation of list) {
    // Answers and pushed changes can cross on the way; the higher version is the newer one.
    const known = byId[conversation.id];
    if (!known || known.version <= conversation.version) byId[conversation.id] = conversation;
  }
  return byId;
};
export const putConversation = (conversation: Conversation): void => conversations.set((state) => ({ ...state, byId: put(state, [conversation]) }));

export async function loadConversations(): Promise<void> {
  const list = await call("conversations.list", {});
  conversations.set((state) => {
    // A full answer: anything not in it was deleted elsewhere while this page was away.
    const kept = Object.values(state.byId).filter((conversation) => conversation.archived || conversation.incognito);
    return { ...state, loaded: true, byId: put({ ...state, byId: Object.fromEntries(kept.map((each) => [each.id, each])) }, list) };
  });
}

export async function loadArchive(): Promise<void> {
  const list = await call("conversations.list", { archived: true });
  conversations.set((state) => ({ ...state, archiveLoaded: true, byId: put(state, list) }));
}

export const updateConversation = (change: Params<"conversations.update">): Promise<void | undefined> =>
  attempt(async () => putConversation(await call("conversations.update", change)));

export function dropConversation(id: string): void {
  conversations.set((state) => {
    const { [id]: _gone, ...byId } = state.byId;
    return { ...state, byId };
  });
}

onPushed((event) => {
  if (event.type === "conversation.changed") putConversation(event.conversation);
  if (event.type === "conversation.deleted") dropConversation(event.id);
});

export type Group = { key: "incognito" | "pinned" | "today" | "earlier"; list: Conversation[] };

export function groupConversations(all: Conversation[], now = new Date()): Group[] {
  const midnight = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
  const groups: Record<Group["key"], Conversation[]> = { incognito: [], pinned: [], today: [], earlier: [] };
  for (const conversation of all.toSorted((a, b) => b.updatedAt.localeCompare(a.updatedAt))) {
    if (conversation.archived || conversation.isJob) continue;
    const recent = Date.parse(conversation.updatedAt) >= midnight;
    groups[conversation.incognito ? "incognito" : conversation.pinned ? "pinned" : recent ? "today" : "earlier"].push(conversation);
  }
  return (["incognito", "pinned", "today", "earlier"] as const).map((key) => ({ key, list: groups[key] })).filter((group) => group.list.length > 0);
}

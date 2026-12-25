import type { StoredConversation } from "../conversation/store.ts";
import { isTerminalBusy } from "../terminals/terminals.ts";
import type { UserSpace } from "../users/space.ts";
import { sameWork, type Stand, shownBranch } from "../workspace/git/git-work.ts";
import { checkpointsOf, isUsable } from "./checkpoints.ts";
import type { Services } from "./services.ts";

/*
 * Several conversations can work in one workspace, and its git branch can change under each of them. So where git stood is written down beside the
 * events of a conversation: with every message, and whenever it is seen to have changed. Everything follows from the path that is being read:
 * a model is told when the files are not those its earlier replies were about, and a snapshot is used only where its files belong.
 */

export const said = (place: string): string => { const name = shownBranch(place); return name ? `the git branch "${name}"` : place.startsWith("detached:") ? "a commit that is on no branch" : place === "" ? "no git branch" : "another git branch"; };

export { sameWork };

export function standNow(s: Services, space: UserSpace, { kind, workspaceId }: StoredConversation): Stand | undefined {
  return kind === "agent" && workspaceId && s.workspaceExists(space, workspaceId) ? s.workspaceManager.stand(space, workspaceId) : undefined;
}
/** Where git stood at the events of a conversation where that was written down. */
export function standsOf(space: UserSpace, conversationId: string): Map<string, Stand> {
  return new Map(space.storeFor(conversationId).db.all("SELECT event_id, place, move FROM stands WHERE conversation_id = ?", conversationId).map((row) => [String(row.event_id), { place: String(row.place), move: String(row.move) }]));
}
function write(space: UserSpace, conversationId: string, eventId: string, { place, move }: Stand): void {
  space.storeFor(conversationId).db.run("INSERT INTO stands VALUES (?, ?, ?, ?) ON CONFLICT (event_id) DO UPDATE SET place = excluded.place, move = excluded.move", eventId, conversationId, place, move);
}
/** The last place written down on the path that is being read, before the event `until`. */
function lastStand(space: UserSpace, conversationId: string, until?: string): Stand | undefined {
  const stands = standsOf(space, conversationId);
  const path = space.storeFor(conversationId).path(conversationId);
  const end = until === undefined ? path.length : path.findIndex((event) => event.id === until);
  return stands.get(path.slice(0, end).findLast((event) => stands.has(event.id))?.id ?? "");
}

const news = (now: Stand) => ({ label: "branch", text: `The workspace is on ${said(now.place)} now, and was not earlier in this conversation. Its files are different: read them again before you rely on them.` });

/** So many failed snapshots are remembered for each conversation. */
const missesKept = 50;
/** Writes down where git stands at an event, with a snapshot of the files or why there is none. */
async function mark(s: Services, space: UserSpace, conversationId: string, eventId: string, at: string, now: Stand | undefined): Promise<void> {
  if (now) write(space, conversationId, eventId, now);
  const signal = s.engine.signalOf(conversationId);
  const taken = await checkpointsOf(s, space, conversationId)?.take({ signal });
  // Whoever stops the work before the state is saved gets it when the message is answered after all: see `isMarked`.
  if (!taken || ("missed" in taken && signal?.aborted)) return;
  const store = space.storeFor(conversationId);
  if ("snapshot" in taken) return void store.db.run("INSERT INTO checkpoints (event_id, conversation_id, snapshot, at) VALUES (?, ?, ?, ?) ON CONFLICT (event_id) DO NOTHING", eventId, conversationId, taken.snapshot, at);
  if (taken.missed === "failed") s.config.log(`Checkpoint: ${taken.reason}`);
  store.update(conversationId, { missedSnapshots: [...store.get(conversationId).missedSnapshots, { eventId, ...taken }].slice(-missesKept) });
}

type Event = { id: string; at: string };
type Append = (notice: { label: string; text: string }) => Event;

/**
 * Whether what a rewind to a message goes back to was written down when it was answered. Where only its place was, saving the files may have been
 * stopped or cut short. Until a model has said something since, the files are still those of the message.
 */
export function isMarked(space: UserSpace, conversationId: string, eventId: string): boolean {
  const store = space.storeFor(conversationId);
  if (store.db.get("SELECT 1 AS one FROM checkpoints WHERE event_id = ?", eventId) || store.get(conversationId).missedSnapshots.some((miss) => miss.eventId === eventId)) return true;
  return standsOf(space, conversationId).has(eventId) && store.events(conversationId, store.event(conversationId, eventId).seq).some((event) => event.kind === "assistant");
}
/** With a message, before the model answers: what a rewind to it goes back to. */
export async function atMessage(s: Services, space: UserSpace, conversation: StoredConversation, event: Event, append: Append): Promise<void> {
  // A helper works where its conversation does, which keeps the account for both.
  if (conversation.parentId) return;
  const now = standNow(s, space, conversation);
  // Whoever is first to work here after the upgrade does it for all, before anything can be moved.
  if (now && !standsOf(space, conversation.id).size) rememberPlaces(s, space, conversation.workspaceId as string);
  const before = lastStand(space, conversation.id, event.id);
  // Answered once more because saving the files was stopped: then it has been told.
  const own = standsOf(space, conversation.id).get(event.id);
  if (now && before && !sameWork(before, now) && !(own && sameWork(own, now))) append(news(now));
  await mark(s, space, conversation.id, event.id, event.at, now);
}
/**
 * Before each turn of a model. `own`: the round of tools before it may have moved git, which the model then knows.
 * Another agent in the same workspace may have done it just as well, so then it is told all the same.
 */
export async function atTurn(s: Services, space: UserSpace, conversation: StoredConversation, own: boolean, append: Append): Promise<void> {
  if (conversation.parentId) return;
  const now = standNow(s, space, conversation);
  if (now && !standsOf(space, conversation.id).size) rememberPlaces(s, space, conversation.workspaceId as string);
  const before = lastStand(space, conversation.id);
  if (!now || (before?.place === now.place && before.move === now.move)) return;
  if (own || before === undefined) s.bus.toUser(space.id, { type: "workspaces.changed" });
  const store = space.storeFor(conversation.id);
  const last = store.path(conversation.id).at(-1);
  if (!last) return;
  // Nothing is known of an older conversation, and a new branch from where it stood has the same files.
  if (!before || sameWork(before, now)) return write(space, conversation.id, last.id, now);
  const alone = !inWorkspace(space, conversation.workspaceId as string).some((each) => each.id !== conversation.id && each.parentId !== conversation.id && s.engine.isRunning(each.id));
  const event = own && alone ? last : append(news(now));
  await mark(s, space, conversation.id, event.id, event.at, now);
}

/** The first snapshot on the current path that everything since belongs to: what "changed in this session" is measured from. `since`: its time, when messages came before it. */
export function baseline(s: Services, space: UserSpace, conversationId: string): { snapshot: string; since: string | null } | undefined {
  const store = space.storeFor(conversationId);
  const now = standNow(s, space, store.get(conversationId));
  const stands = standsOf(space, conversationId);
  const path = store.path(conversationId);
  const belongs = (id: string) => { const then = stands.get(id); return !then || !now || sameWork(then, now); };
  for (const event of path.slice(path.findLastIndex((each) => !belongs(each.id)) + 1)) {
    const row = store.db.get("SELECT snapshot FROM checkpoints WHERE event_id = ?", event.id);
    if (row && isUsable(s, String(row.snapshot))) return { snapshot: String(row.snapshot), since: path.slice(0, path.indexOf(event)).some((each) => each.kind === "user") ? event.at : null };
  }
  return undefined;
}
/** Why files as they were at an event may not be put back now, or undefined. */
export function misplaced(s: Services, space: UserSpace, conversationId: string, eventId: string): string | undefined {
  const now = standNow(s, space, space.conversation(conversationId));
  const then = standsOf(space, conversationId).get(eventId);
  if (!now || !then || sameWork(then, now)) return undefined;
  return `The workspace was on ${said(then.place)} then, and is on ${said(now.place)} now. ${shownBranch(then.place) ? "Switch back to it first." : "Its files cannot be put over these."}`;
}

const inWorkspace = (space: UserSpace, workspaceId: string) => [...space.conversations.all(), ...space.incognitoConversations()].filter((conversation) => conversation.workspaceId === workspaceId);

/** Why files of a workspace cannot be replaced now, or undefined. `except`: a conversation whose own commands are about to be stopped. `rests`: whether one that is at work does nothing but wait. */
export function inUse(s: Services, space: UserSpace, workspaceId: string, except?: string, rests: (conversationId: string) => boolean = () => false): string | undefined {
  const using = inWorkspace(space, workspaceId).filter(({ id }) => id !== except);
  if (using.some(({ id }) => s.engine.isRunning(id) && !rests(id))) return "An agent is working in this workspace. Wait until it is done, or stop it first.";
  if (using.some(({ id }) => s.workspaces.opened(id)?.background().some((command) => command.running))) return "A command is still running in the background in this workspace. Stop it first.";
  if (isTerminalBusy(s, workspaceId)) return "A command is still running in a terminal of this workspace. Stop it first.";
  if (except === undefined && s.workspaces.commandWorks(workspaceId)) return "A command is still running in this workspace. Stop it first.";
  return undefined;
}
/** What conversations from before places were written down did in a workspace is taken to have been done where it stands now. Those that have any are left alone. */
export function rememberPlaces(s: Services, space: UserSpace, workspaceId: string): void {
  const now = s.workspaceManager.stand(space, workspaceId);
  if (!now) return;
  for (const { id } of inWorkspace(space, workspaceId)) {
    const { db } = space.storeFor(id);
    if (db.get("SELECT 1 AS one FROM stands WHERE conversation_id = ? LIMIT 1", id)) continue;
    for (const row of db.all("SELECT event_id FROM checkpoints WHERE conversation_id = ? AND event_id NOT LIKE 'rewind-%'", id)) write(space, id, String(row.event_id), now);
    for (const event of space.storeFor(id).events(id)) if (event.kind === "assistant" || event.kind === "user") write(space, id, event.id, now);
  }
}

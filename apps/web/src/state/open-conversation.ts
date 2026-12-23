import type { BackgroundCommand, ContextUse, ConversationEvent, ConversationView, HelperProgress, PendingRequest, PushedEvent, QueuedMessage, TodoItem } from "@newharness/protocol";
import { lastSeq, mergeEvents } from "../conversation/history.ts";
import { RequestError } from "../protocol-client.ts";
import { strings } from "../strings.ts";
import { call, explain } from "./calls.ts";
import { conversations, putConversation } from "./conversations.ts";
import { onLeft, onPushed } from "./session.ts";
import { createStore } from "./store.ts";

/** The conversation on screen. Its details live in the list store; this holds the history and what is happening now. */
export type Partial = { text: string; reasoning: string; tool: string; output: string };
export type OpenConversation = {
  id: string; status: "loading" | "ready" | "failed" | "gone"; problem: string | null;
  events: ConversationEvent[]; head: string | null; pending: PendingRequest[]; context: ContextUse | null; partial: Partial | null;
  /** Skills that fit the first message, offered when the model used none. */
  suggested: string[];
  /** Agent work: the task list, the commands still running, and the job this conversation is, if it is one. */
  todo: TodoItem[]; background: BackgroundCommand[]; jobId: string | null;
  /** The work waits until the state of the files is saved, and that takes a while. */
  saving?: boolean;
  /** Sent while the model works, and not read yet. */
  queued?: QueuedMessage[] | undefined;
  /** How far the helpers are, while there are any. */
  helpers?: HelperProgress | undefined;
  /** This browser's clock when that arrived. The times in it go on from there. */
  helpersAt?: number;
};
export const openConversation = createStore<{ current: OpenConversation | null }>({ current: null });

const fresh = (id: string): OpenConversation => ({ id, status: "loading", problem: null, events: [], head: null, pending: [], context: null, partial: null, suggested: [], todo: [], background: [], jobId: null });
const mostOutput = 20_000;
const nothingYet: Partial = { text: "", reasoning: "", tool: "", output: "" };

function change(id: string, update: (current: OpenConversation) => OpenConversation): void {
  openConversation.set((state) => (state.current?.id === id ? { current: update(state.current) } : state));
}

export function applyView(current: OpenConversation, opened: ConversationView): OpenConversation {
  return {
    ...current, status: "ready", problem: null, events: mergeEvents(current.events, opened.events), head: opened.head, pending: opened.pending, context: opened.context, suggested: opened.suggestedSkills,
    todo: opened.todo, background: opened.background, jobId: opened.jobId, helpers: opened.helpers, helpersAt: Date.now(), queued: opened.queued,
    // Its end can have been missed while there was no connection.
    saving: false,
    partial: opened.partial && { ...nothingYet, ...opened.partial },
  };
}

export async function open(id: string): Promise<void> {
  const previous = openConversation.get().current;
  if (previous?.id !== id) {
    openConversation.set({ current: fresh(id) });
    // Closing an incognito conversation wipes it, so that happens only when the user asks.
    if (previous?.status === "ready" && !conversations.get().byId[previous.id]?.incognito) call("conversations.close", { id: previous.id }).catch(() => undefined);
  }
  const afterSeq = lastSeq(openConversation.get().current?.events ?? []);
  try {
    const opened = await call("conversations.open", afterSeq === undefined ? { id } : { id, afterSeq });
    deltas = [];
    putConversation(opened.conversation);
    change(id, (current) => applyView(current, opened));
  } catch (error) {
    if (error instanceof RequestError && error.code === "disconnected") return; // Opened again after the reconnect.
    const gone = error instanceof RequestError && error.code === "not-found";
    change(id, (current) => ({ ...current, status: gone ? "gone" : "failed", problem: gone ? strings.chat.gone : explain(error) }));
  }
}

/** After a reconnect: asks for what was missed. */
export function reopen(): void {
  const { current } = openConversation.get();
  if (current && current.status !== "gone") void open(current.id);
}

export function leaveConversation(): void {
  const { current } = openConversation.get();
  if (!current) return;
  openConversation.set({ current: null });
  if (!conversations.get().byId[current.id]?.incognito) call("conversations.close", { id: current.id }).catch(() => undefined);
}

type Delta = Extract<PushedEvent, { type: "conversation.delta" }>;
let deltas: Delta[] = [];
let flushTimer: ReturnType<typeof setTimeout> | undefined;

/** Streamed pieces arrive far faster than a screen can show them, so they are gathered and applied together. */
function flush(): void {
  clearTimeout(flushTimer);
  flushTimer = undefined;
  const ready = deltas;
  deltas = [];
  const id = ready[0]?.id;
  if (id !== undefined) change(id, (current) => ({ ...current, partial: addDeltas(current.partial, ready) }));
}

export function addDeltas(partial: Partial | null, list: Pick<Delta, "part" | "text">[]): Partial {
  const next = { ...(partial ?? nothingYet) };
  for (const { part, text } of list) next[part] += text;
  // A chatty command can print without end; its result carries what matters.
  next.output = next.output.slice(-mostOutput);
  return next;
}

export function applyEvent(current: OpenConversation, event: ConversationEvent, head: string): OpenConversation {
  // A finished step replaces the text that was streaming; anything else leaves it alone.
  const finished = event.kind === "assistant" || event.kind === "tool";
  // The helpers of a call are shown until its result, which says how each of them ended, is here to take their place.
  const over = event.kind === "tool" && event.body.callId === current.helpers?.callId;
  return { ...current, ...(over ? { helpers: undefined } : {}), events: mergeEvents(current.events, [event]), head, partial: finished ? null : current.partial };
}

type Pushed<T extends PushedEvent["type"]> = Extract<PushedEvent, { type: T }>;
export function applyWork(current: OpenConversation, { todo, background, helpers }: Pushed<"conversation.work">): OpenConversation {
  return { ...current, todo, background, ...(helpers ? { helpers, helpersAt: Date.now() } : {}) };
}
export function applyActivity(current: OpenConversation, { callId, tasks }: Pushed<"conversation.helper-activity">): OpenConversation {
  const { helpers } = current;
  if (helpers?.callId !== callId) return current;
  const now = new Map(tasks.map((task) => [task.id, task.now]));
  return { ...current, helpers: { ...helpers, tasks: helpers.tasks.map((task) => { const next = now.get(task.id); return next ? { ...task, now: next } : task; }) } };
}

onPushed((event) => {
  if (event.type === "conversation.delta") {
    if (event.id !== openConversation.get().current?.id) return;
    deltas.push(event);
    flushTimer ??= setTimeout(flush, 50);
    return;
  }
  if (event.type === "snapshots.saving") return change(event.conversationId, (current) => ({ ...current, saving: event.on }));
  if (!event.type.startsWith("conversation.")) return;
  flush();
  switch (event.type) {
    case "conversation.event": return change(event.event.conversationId, (current) => applyEvent(current, event.event, event.head));
    case "conversation.head": return change(event.id, (current) => ({ ...current, head: event.head }));
    case "conversation.partial-cleared": return change(event.id, (current) => ({ ...current, partial: null }));
    case "conversation.context": return change(event.id, (current) => ({ ...current, context: event.context }));
    case "conversation.pending": return change(event.id, (current) => ({ ...current, pending: event.pending }));
    case "conversation.queued": return change(event.id, (current) => ({ ...current, queued: event.queued }));
    case "conversation.suggested-skills": return change(event.id, (current) => ({ ...current, suggested: event.skills }));
    case "conversation.work": return change(event.id, (current) => applyWork(current, event));
    case "conversation.helper-activity": return change(event.id, (current) => applyActivity(current, event));
    case "conversation.deleted": return change(event.id, (current) => ({ ...current, status: "gone", problem: strings.chat.gone, partial: null, pending: [] }));
  }
});
onLeft(() => {
  deltas = [];
  openConversation.set({ current: null });
});

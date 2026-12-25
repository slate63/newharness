import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { type RequestTimes, type Attachment, type CommandStatus, type ConnectionModel, type ContextUse, type Conversation, type ConversationEvent, type ConversationView, copiedUpTo, type ModelRef, otherNames, type PendingRequest, type QueuedMessage, type WebSource } from "@newharness/protocol";
import { type ChatMessage, type ChatRequest, checkToolCall, completeChat, looksLikeUnparsedCall, ModelError, sameModelName, streamChat } from "@newharness/runtime";
import { isShown } from "../attachments/attachments.ts";
import { notFound, UserError } from "../errors.ts";
import { mayUse, modeUnder, writesBlocks } from "../helpers/kinds.ts";
import { type Connections, type ResolvedModel, windowOf, windowSizes } from "../models/connections.ts";
import { isBusy, waitForModel } from "../models/busy.ts";
import { type Lease, ModelQueue, type Priority, priority } from "../models/queue.ts";
import { partsOf, toModelOf } from "../pictures/pictures.ts";
import { unfit } from "../server/model-handlers.ts";
import { DatabaseError } from "../storage/database.ts";
import { webOn } from "../online/switch.ts";
import { newId, sha256 } from "../storage/ids.ts";
import { isOutsideText } from "../storage/settings.ts";
import { type Answer, type Ask, isAsking, type Tool, type ToolContext, toolDefinition, type ToolOutput, withoutPerson } from "../tools/tool.ts";
import type { Bus } from "../users/bus.ts";
import { Notices } from "../notices/notices.ts";
import { asked } from "../notices/texts.ts";
import type { SharedSlots } from "../models/shared-slots.ts";
import type { UserSpace } from "../users/space.ts";
import { checkNotice, checksAllowed, clearNotice, type Goal, goalLeft, goalNotice, goalOn, swarmAgain, swarmOwed } from "./goal.ts";
import { isElsewhere, placeOf } from "../workspace/engines/engine.ts";
import { afterSummary, summaryRequestFor } from "./instructions.ts";
import { atLimit, goOnNotice, isPaused, isStep, listLeft, listNotice, look, lookDue, looking, mostSentBack, type OpenList, openList, progressNotice, standsStill } from "./progress.ts";
import { buildPrefix, instructionsHash, offersWeb, type PrefixPart } from "./prefix.ts";
import { filesIn, mayRefusePictures, newPictures, pictureRefused, refusedNotice } from "./refused-pictures.ts";
import { blockCall, type ContentOf, isOnlyShown, leftOutOf, loadPictures, nextStep, render, type Rendered, sameModel } from "./render.ts";
import { closedNotice, skillPart, skillTexts } from "./skill-texts.ts";
import { spokenNotice, wasSpoken } from "./spoken.ts";
import type { EventKind, EventOf, PrefixBody, StoredConversation } from "./store.ts";
import { summaryMessages } from "./summary-messages.ts";
import { capText, characters, estimateTokens, holdsPicture, learnRatio, messageTokens, pictureTokens, tokensFor } from "./tokens.ts";

/** Old tool results are shortened well before anything is summarised. */
const trimAt = (compactAt: number): number => Math.min(0.6, Math.max(compactAt - 0.2, compactAt * 0.6));
/** Below this much to win, a summary would free next to nothing, and the next reply would ask for another. */
const worthSummarising = 0.15;
/** Without automatic summaries, a reply is refused here rather than cut off by the backend. */
const noRoom = 0.95;
/** With the window that full, even a little is worth winning. */
const worthAtTheEnd = 0.02;
const keepRecentResults = 5;
const identicalCalls = 3;
/** This many failed tool calls within this many turns switch the conversation to the plain-text protocol. */
const failuresAllowed = 3;
const failureSpan = 10;

/** Tries at a summary, each with less of the conversation, before giving up. */
const summaryTries = 4;
/** A tool result never takes more than this many tokens, however large the window. The rest is kept in a file the model can read. */
const mostOutput = 13_000;
const smallestWindow = 4096;

const tooSmall = (model: string, window: number): string => `${model} is loaded with a window of only ${window} tokens. Load it with at least 8,192.`;
const windowFull = "This conversation fills the model's window, and auto-compact is off in your settings. Compact it, then send your message again.";

/** The share of the window that messages may take which stay word for word across a compaction. */
const mostCarried = 0.4;
/** Messages that may wait at once. */
const mostQueued = 20;
const shownQueue = (inbox: Queued[]): QueuedMessage[] => inbox.map(({ id, body: { text, attachments, about } }) => ({ id, text, attachments, ...(about ? { about } : {}) }));

const tooLongFor = (model: string): string => `This chat is longer than ${model} can take, and auto-compact is off. Compact it, or choose another model.`;

const cutShort = "This was cut short, so it may have been done in part. Check before doing it again.";

/** How a model calls tools at the start. One that failed the tool test writes commands as plain text or, where there are none, is only told of earlier calls. */
function callsOf({ tools: able }: ConnectionModel, tools: readonly Tool[]): { protocol: "tools" | "shell"; describeCalls: boolean } {
  const commands = tools.some((tool) => tool.name === "run");
  return { protocol: able === false && commands ? "shell" : "tools", describeCalls: able === false && !commands };
}

type FullReply = Awaited<ReturnType<typeof completeChat>>["message"];
/** A beginning that is ready and not written down yet. */
type Beginning = { event: EventOf<"prefix">["body"]; body: PrefixBody };
type BeginningOptions = { firstMessage?: string; model?: ModelRef; summary?: string; carries?: string[]; protocol?: "tools" | "shell"; /** The program answers with another model by itself. */ swapped?: boolean };
/** Which model a conversation names, and the one that answers from the next message on. */
type Models = Pick<StoredConversation, "model" | "nextModel">;

/** What a conversation did with a skill before a message started it. */
export type SkillBefore = "none" | "retired" | "active";
/** `id` is the one its event will have. `event`: it is written down, but not yet all that goes with it. */
type Queued = { id: string; body: EventOf<"user">["body"]; notices: EventOf<"notice">["body"][]; event?: EventOf<"user">; skill?: { name: string; before: SkillBefore; restore: (before: SkillBefore) => void } | undefined };
type Run = {
  userId: string; conversationId: string; abort: AbortController; activity: "queued" | "running" | "waiting"; level: Priority;
  /** When it was claimed, by the clock. */
  began: number;
  /** An API key began it, so nobody waits for it at a page. A message from a browser makes it the person's. */
  quiet: boolean;
  /** The number of steps after which it was paused, if that is how it ended. */
  limit: number | null;
  partial: { text: string; reasoning: string; tool: string } | null;
  /** The request to the model under way: when it asked for a place, when it was sent, and when the first word came. */
  clock?: { asked: number; sent?: number; first?: number } | undefined;
  pending: Map<string, { request: PendingRequest; resolve: (answer: Answer) => void; reject: (error: Error) => void }>;
  finished: Promise<void>;
  /** Ends `finished` as it was when the run was claimed: with the work that began, or at once when none did. */
  settle: (rest?: Promise<void>) => void;
  /** Messages that arrived meanwhile, for before the next step. Absent when this is not a reply, or is over. */
  inbox?: Queued[] | undefined;
  /** What the person did to the goal meanwhile, for the same moment, and before that the goal that came along from another branch. */
  notes: EventOf<"notice">["body"][];
  /** Replies so far. A helper of a job counts on the job's own. */
  turns: { count: number };
  compacting?: boolean;
  /** It answers a message that is in the history already. */
  again?: boolean;
  /** Nothing more is done, and it is about to be gone. */
  ending?: boolean;
  /** The connection to the database was lost on the way, so the work is unfinished rather than failed. */
  cut?: boolean;
  /** A helper's questions go to whoever asked for the help. */
  ask?: ((request: Ask, signal?: AbortSignal) => Promise<Answer>) | undefined;
  /** Set with `ask`: lets others work while this one waits. */
  away?: ToolContext["away"];
  watch?: Watch | undefined;
};
/** Looks on while a helper works, for the conversation that asked for the help. */
/** What the clock of the request says now that it is over. It is read once. */
function timesOf(run: Run): { times?: RequestTimes } {
  const { clock } = run;
  run.clock = undefined;
  if (!clock) return {};
  const now = performance.now(), sent = clock.sent ?? now, first = clock.first ?? now;
  return { times: { waitedMs: Math.round(sent - clock.asked), firstMs: Math.round(first - sent), writeMs: Math.round(now - first) } };
}
export type Watch = { event: (event: ConversationEvent) => void; delta: (part: "text" | "reasoning" | "tool", text: string) => void; activity: (activity: "queued" | "running" | "waiting") => void };

/** A call as the tool is about to get it: its arguments were checked. */
export type CheckedCall = { id: string; name: string; args: unknown };
/** Text for the model, ready to stand in the history. `outside`: the person did not write it. */
export type AddedText = { text: string; outside: boolean };

/** What the rest of the core adds to a conversation. Later milestones plug in here. */
export type EngineHooks = {
  /**
   * `held`: names of the tools in the conversation's beginning. Given only when a call of the model is carried out; a tool named there is given even
   * when there is no place for commands any more, so that it can say why.
   */
  tools: (space: UserSpace, conversation: StoredConversation, held?: readonly string[]) => Tool[];
  /** Where its commands run now. */
  commands: (space: UserSpace, conversation: StoredConversation) => CommandStatus;
  /** Parts of the frozen prefix after the instructions. */
  prefixParts: (space: UserSpace, conversation: StoredConversation, firstMessage: string) => Promise<PrefixPart[]>;
  background: (space: UserSpace, conversation: StoredConversation, firstMessage: string, compacting: boolean, window: number) => Promise<PrefixPart[]>;
  /** Messages to add once a round of tool calls is done, such as a skill that fits the files touched. */
  afterTools: (space: UserSpace, conversation: StoredConversation, calls: { name: string; arguments: string }[]) => Promise<EventOf<"notice">["body"][]>;
  suggestedSkills: (space: UserSpace, conversation: StoredConversation) => string[];
  /** Saves the whole of a long result where the model can read it, and returns the path it sees. */
  spill: (space: UserSpace, conversation: StoredConversation, name: string, text: string) => Promise<string>;
  /** `vision`: whether the model can be shown pictures, as the beginning in force says. `leftOut`: pictures that a model program did not accept. */
  userContent: (space: UserSpace, ...asked: Parameters<ContentOf>) => ReturnType<ContentOf>;
  /** Facts about a finished reply: the sources and web pages it names, and whether it drew on a memory. */
  describeReply: (space: UserSpace, conversation: StoredConversation, reply: { text: string; background: string; path: ConversationEvent[] }) => { usedMemory?: boolean; sources?: string[]; webSources?: WebSource[]; chats?: { id: string; title: string; eventId: string | null }[] };
  /** The task list and background commands of agent work, and the job it belongs to. */
  work: (space: UserSpace, conversation: StoredConversation) => Pick<ConversationView, "todo" | "background" | "jobId" | "helpers">;
  turnLimit: (space: UserSpace, conversation: StoredConversation) => number;
  /** How many helpers of one conversation may work at the same time. */
  helpersAtOnce: (space: UserSpace, conversation: StoredConversation) => number;
  /** Everything recorded, and what a conversation waits for: jobs keep their own log from this. */
  recorded: (space: UserSpace, conversationId: string, event: ConversationEvent) => void;
  /** Returns true when it has told the person itself. */
  waiting: (space: UserSpace, conversationId: string, pending: PendingRequest[]) => boolean;
  /** A no, or an answer in words, for a request that nobody is there to see. Nothing when a person is asked. A yes is not used. */
  unattended: (space: UserSpace, conversation: StoredConversation, request: Ask) => Answer | undefined;
  /** Why an agent may not go on now, such as a full disk; nothing when it may. */
  heldBack: (space: UserSpace, conversation: StoredConversation) => Promise<string | undefined>;
  chatLimit: () => number;
  sharedSlots?: SharedSlots;
  /** After a user message is recorded and before the model answers: agent work is snapshotted here. */
  beforeTurn: (space: UserSpace, conversation: StoredConversation, event: EventOf<"user">, append: (notice: EventOf<"notice">["body"]) => ConversationEvent) => Promise<void>;
  /** The same when a message is answered that is in the history already, which may not have been read before. */
  beforeAgain: (space: UserSpace, conversation: StoredConversation, event: EventOf<"user">, append: (notice: EventOf<"notice">["body"]) => ConversationEvent) => Promise<void>;
  /** Before each turn of a model. `own`: whether the conversation itself ran commands or helpers just before. */
  atTurn: (space: UserSpace, conversation: StoredConversation, own: boolean, append: (notice: EventOf<"notice">["body"]) => ConversationEvent) => Promise<void>;
  /** Before the first step of a model for each new message, never while it is being sent and never for a helper. `first`: nobody wrote anything before it. */
  atMessage: (space: UserSpace, conversation: StoredConversation, event: EventOf<"user">, first: boolean, append: (notice: EventOf<"notice">["body"]) => ConversationEvent, signal: AbortSignal) => Promise<void>;
  /** After the arguments were checked and before anybody is asked for a permission. Whoever refuses says so to the model. */
  beforeTool: (space: UserSpace, conversation: StoredConversation, call: CheckedCall, signal: AbortSignal) => Promise<{ refuse?: AddedText }>;
  /** After a call that was carried out, also one that failed. What it adds stands below the result, however long that is. */
  afterTool: (space: UserSpace, conversation: StoredConversation, call: CheckedCall, result: ToolOutput, signal: AbortSignal) => Promise<{ add?: AddedText[] }>;
  /** Once a reply would end the work of a conversation that is no helper's. With `goOn`, whose label begins with `go-on:`, the model goes on. */
  atEnd: (space: UserSpace, conversation: StoredConversation, context: Pick<ToolContext, "conversation" | "signal" | "outputCap" | "ask">) => Promise<{ goOn?: EventOf<"notice">["body"] }>;
  /** Waits until the files it works on can be reached and stand still, or until it is stopped. */
  still: (space: UserSpace, conversation: StoredConversation, signal: AbortSignal, ask: ToolContext["ask"]) => Promise<void>;
  /** After the conversation comes to rest. */
  settled: (space: UserSpace, conversation: StoredConversation, model: ResolvedModel | undefined) => void;
};
export const defaultHooks: EngineHooks = {
  tools: () => [], commands: () => ({ engine: "none", reason: "", background: false, network: false, device: null }), prefixParts: async () => [], background: async () => [], userContent: (_space, event) => event.body.text,
  afterTools: async () => [], suggestedSkills: () => [],
  spill: async (space, conversation, name, text) => {
    const folder = join(space.conversationFolder(conversation.id), "spill");
    mkdirSync(folder, { recursive: true });
    writeFileSync(join(folder, `${name}.txt`), text);
    return join(folder, `${name}.txt`);
  },
  describeReply: () => ({}), work: () => ({ todo: [], background: [], jobId: null }), turnLimit: () => 200, helpersAtOnce: () => 1, recorded: () => {}, waiting: () => false, unattended: () => undefined, heldBack: async () => undefined, atTurn: async () => {}, beforeAgain: async () => {}, still: async () => {}, chatLimit: () => 3, beforeTurn: async () => {}, atMessage: async () => {}, beforeTool: async () => ({}), afterTool: async () => ({}), atEnd: async () => ({}), settled: () => {},
};

/** Runs conversations: one loop per conversation, driven only by what its history says comes next. */
export class Engine {
  /** Who is told that something happened. */
  readonly notices: Notices;
  readonly #bus: Bus;
  readonly #connections: Connections;
  readonly #hooks: EngineHooks;
  readonly #log: (line: string) => void;
  readonly #seed: number | undefined;
  readonly #runs = new Map<string, Run>();
  /** Questions about what a person does in a conversation themselves, such as putting a file back. No reply is under way for these. */
  readonly #aside = new Map<string, Run["pending"]>();
  /** People whose account is being deleted. */
  readonly #barred = new Set<string>();
  readonly #cut = new Set<string>();
  /** Messages that no run is there to read and that could not be written down, by conversation. They go when the account does. */
  readonly #unread = new WeakMap<UserSpace, Map<string, Queued[]>>();
  readonly #queues = new Map<string, ModelQueue>();
  /** Told that a conversation is about to be deleted, for work that belongs to it and is no reply. */
  readonly onForget: ((space: UserSpace, id: string) => void)[] = [];
  /** Whether the model that would have to write a summary first could be reached when another one was chosen, by conversation. */
  readonly #reached = new Map<string, { from: ModelRef; to: ModelRef; answers: boolean }>();

  constructor(options: { bus: Bus; connections: Connections; hooks: Partial<EngineHooks>; log: (line: string) => void; seed?: number | undefined }) {
    this.#bus = options.bus;
    this.notices = new Notices(options.bus);
    this.#connections = options.connections;
    this.#hooks = { ...defaultHooks, ...options.hooks };
    this.#log = options.log;
    this.#seed = options.seed;
  }

  queue(key: string): ModelQueue {
    let queue = this.#queues.get(key);
    if (!queue) this.#queues.set(key, (queue = new ModelQueue()));
    return queue;
  }
  /** Waits for a place at the model. Every request to it needs one, and then `takeSlot`. */
  acquire(model: ResolvedModel, userId: string, level: Priority, signal?: AbortSignal): Promise<Lease> {
    const queue = this.queue(model.queueKey);
    let atOnce = 1;
    try { atOnce = this.#connections.atOnce(userId, model.ref); } catch { /* the connection was removed meanwhile, and the request will say what is wrong */ }
    queue.setCapacity(atOnce, model.ref.connectionId);
    return queue.acquire(userId, level, signal, model.ref.connectionId);
  }
  /** A connection was changed. What waits for its model may be able to start now. */
  atOnceChanged(connectionId: string, queueKey: string, atOnce: number): void { this.#queues.get(queueKey)?.setCapacity(atOnce, connectionId); }
  isRunning(conversationId: string): boolean { return this.#runs.has(conversationId); }
  /** Aborted when somebody stops the work that this conversation is at. */
  signalOf(conversationId: string): AbortSignal | undefined { return this.#runs.get(conversationId)?.abort.signal; }
  /** `hadGoal`, for many at once: those of `withGoals`, so that not each of them is looked up. */
  withActivity(space: UserSpace, conversation: StoredConversation, hadGoal?: ReadonlySet<string>): Conversation {
    // Up to 50 reasons, which a page asks for when it shows them.
    const { missedSnapshots: _missed, refusedPictures: _refused, helper: _helper, ...shown } = conversation;
    const skills = conversation.skills.map((skill) => (conversation.retiredSkills.includes(skill.name) ? { ...skill, retired: true } : skill));
    const isJob = conversation.kind === "agent" && space.db.get("SELECT 1 AS one FROM jobs WHERE conversation_id = ?", conversation.id) !== undefined;
    return { ...shown, ...(isJob ? { isJob } : {}), skills, activity: this.#runs.get(conversation.id)?.activity ?? "idle", goal: this.#goalOf(space, conversation, hadGoal), commands: this.#hooks.commands(space, conversation) };
  }
  /** The stored conversations that ever had a goal. */
  withGoals(space: UserSpace): Set<string> {
    return new Set(space.db.all("SELECT DISTINCT conversation_id FROM events WHERE kind = 'notice' AND strpos(body, '\"label\":\"goal\"') > 0").map((row) => String(row.conversation_id)));
  }
  /** The goal that stands. Few conversations ever had one, and a list of them all must not load every history. */
  #goalOf(space: UserSpace, { id, incognito }: StoredConversation, hadGoal?: ReadonlySet<string>): string | null {
    // What the person did to it during the work counts at once, though the model is told only after the round.
    const waiting = this.#runs.get(id)?.notes.at(-1);
    if (waiting) return waiting.goal ?? null;
    if (hadGoal && !incognito && !hadGoal.has(id)) return null;
    const store = space.storeFor(id);
    const had = store.db.get("SELECT 1 AS one FROM events WHERE conversation_id = ? AND kind = 'notice' AND strpos(body, '\"label\":\"goal\"') > 0 LIMIT 1", id);
    return had ? (goalOn(store.path(id))?.text ?? null) : null;
  }

  announce(space: UserSpace, id: string): void {
    if (space.conversation(id).parentId) return;
    this.#bus.toUser(space.id, { type: "conversation.changed", conversation: this.withActivity(space, space.conversation(id)) });
  }
  append<K extends EventKind>(space: UserSpace, id: string, kind: K, body: EventOf<K>["body"], prefix?: PrefixBody, eventId?: string): EventOf<K> {
    const event = space.storeFor(id).append(id, kind, body, prefix, eventId);
    this.#tell(space, id, event);
    return event;
  }
  #tell(space: UserSpace, id: string, event: { id: string }): void {
    this.#bus.toOpen(space.id, id, { type: "conversation.event", event: event as ConversationEvent, head: event.id });
    this.#hooks.recorded(space, id, event as ConversationEvent);
    this.#runs.get(id)?.watch?.event(event as ConversationEvent);
  }
  #setActivity(space: UserSpace, run: Run, activity: Run["activity"]): void {
    if (run.activity === activity) return;
    run.activity = activity;
    run.watch?.activity(activity);
    this.announce(space, run.conversationId);
  }

  // Requests from the interface

  view(space: UserSpace, id: string, afterSeq?: number): ConversationView {
    const store = space.storeFor(id);
    const run = this.#runs.get(id);
    return {
      conversation: this.withActivity(space, store.get(id)), events: store.events(id, afterSeq), head: store.head(id),
      pending: this.pendingOf(id), partial: run?.partial ?? null, context: this.contextUse(space, id),
      suggestedSkills: this.#hooks.suggestedSkills(space, store.get(id)), ...this.#hooks.work(space, store.get(id)), ...(this.#waiting(space, id).length ? { queued: shownQueue(this.#waiting(space, id)) } : {}),
    };
  }

  #refuseIfBusy(space: UserSpace, id: string, level: Priority): void {
    space.conversation(id);
    if (this.#runs.has(id)) throw new UserError("conflict", "This conversation is still working. Stop it or wait for it to finish.");
    const open = [...this.#runs.values()].filter((run) => run.userId === space.id && run.level === priority.interactive && !run.ask).length;
    if (level === priority.interactive && open >= this.#hooks.chatLimit()) throw new UserError("unavailable", `You already have ${open} conversations working. Wait for one to finish.`);
  }

  /** Whether a message sent now would wait for the step under way. */
  takesMessages(id: string): boolean { const run = this.#runs.get(id); return run?.inbox !== undefined && !run.ending && !run.ask && !run.abort.signal.aborted; }
  /**
   * Sends a message. To work that is under way it is added: it is read before the next step, or after the last one, which then is not the last.
   * Returns the id its event has or will have.
   */
  async deliver(space: UserSpace, id: string, body: EventOf<"user">["body"], { skill, ...options }: { parentId?: string | undefined | null; notices?: EventOf<"notice">["body"][]; skill?: Queued["skill"]; /** It comes from an API key. */ quiet?: boolean; /** The id its event is to have. */ eventId?: string | undefined } = {}): Promise<string> {
    const eventId = options.eventId ?? newId();
    try { await this.#deliver(space, { id: eventId, body, notices: [...(options.notices ?? [])], skill }, id, options.parentId, options.quiet ?? false); } catch (error) {
      // Refused, so the skill it would have started is as it was.
      if (skill && space.has(id) && !space.storeFor(id).path(id).some((event) => event.id === eventId)) this.#withdrawSkill(space, id, skill, 0);
      throw error;
    }
    return eventId;
  }
  async #deliver(space: UserSpace, message: Queued, id: string, parentId: string | undefined | null, quiet: boolean): Promise<void> {
    const { body, notices } = message;
    while (parentId === undefined) {
      space.conversation(id);
      const run = this.#runs.get(id);
      if (run && this.takesMessages(id)) {
        this.#refuseIfTooLong(space, id, body.text);
        if ((run.inbox?.length ?? 0) >= mostQueued) throw new UserError("unavailable", `${mostQueued} messages are waiting already. Wait until they are read.`);
        run.inbox?.push(message);
        if (!quiet) run.quiet = false;
        this.#sendQueue(space, id);
        return;
      }
      // It is just ending, and then the message starts something new. Anything else under way, such as a summary, is refused below.
      if (!run || run.ask || !(run.ending || run.abort.signal.aborted)) break;
      // Its job would be paused or cancelled, and at work all the same.
      if (run.abort.signal.aborted && run.level === priority.job) throw new UserError("conflict", "This job is being stopped. Send the message again once it has stopped.");
      await run.finished;
      if (this.#runs.get(id) === run) break;
    }
    await this.send(space, id, body, { ...(parentId === undefined ? {} : { parentId }), notices, eventId: message.id, quiet });
  }
  takeBack(space: UserSpace, id: string, eventId: string): void {
    space.conversation(id);
    const waiting = this.#waiting(space, id);
    const at = waiting.findIndex((each) => each.id === eventId);
    const message = waiting[at];
    if (message?.event || space.storeFor(id).events(id).some((event) => event.id === eventId)) throw new UserError("conflict", "The model has that message already.");
    // Taken back before, by a request whose answer was lost.
    if (!message) return;
    waiting.splice(at, 1);
    // The skill it started goes with it, unless another message that waits starts it too. One after it then is the first to do so.
    if (message.skill) this.#withdrawSkill(space, id, message.skill, at);
    this.#sendQueue(space, id);
  }
  /** `at`: how many of the messages that wait were sent before the one that is withdrawn. */
  #withdrawSkill(space: UserSpace, id: string, skill: NonNullable<Queued["skill"]>, at: number): void {
    const waiting = this.#waiting(space, id);
    const same = (each: Queued) => each.skill?.name === skill.name;
    const next = waiting.slice(at).find(same)?.skill;
    if (next) { next.before = skill.before; return; }
    // One that was written down unread when the work ended still means it.
    const path = space.storeFor(id).path(id);
    const unanswered = path.slice(path.findLastIndex((event) => event.kind === "assistant" || event.kind === "tool") + 1);
    if (!waiting.some(same) && !unanswered.some((event) => event.kind === "user" && event.body.skill === skill.name)) skill.restore(skill.before);
  }
  #unreadOf(space: UserSpace): Map<string, Queued[]> {
    const known = this.#unread.get(space) ?? new Map<string, Queued[]>();
    this.#unread.set(space, known);
    return known;
  }
  #waiting(space: UserSpace, id: string): Queued[] { return this.#runs.get(id)?.inbox ?? this.#unreadOf(space).get(id) ?? []; }
  /** Whether a message was taken in and is not in the history yet. */
  isWaiting(space: UserSpace, id: string, eventId: string): boolean { return this.#waiting(space, id).some((message) => message.id === eventId); }
  hasWaiting(space: UserSpace, id: string): boolean { return this.#waiting(space, id).length > 0; }
  /** The files of messages that wait. They belong to a message as much as those in the history. */
  queuedFiles(space: UserSpace, id: string): string[] { return this.#waiting(space, id).flatMap((message) => message.body.attachments.map((file) => file.id)); }
  /** The conversation is deleted, and with it what waits. */
  forget(space: UserSpace, id: string): void { this.#unreadOf(space).delete(id); this.#reached.delete(id); for (const told of this.onForget) told(space, id); }
  #sendQueue(space: UserSpace, id: string): void { this.#bus.toOpen(space.id, id, { type: "conversation.queued", id, queued: shownQueue(this.#waiting(space, id)) }); }
  /** Writes the first waiting message into the history. Only then does it wait no more, so a database that fails on the way loses nothing. */
  #recordFirst(space: UserSpace, id: string, waiting: Queued[]): EventOf<"user"> {
    const message = waiting[0] as Queued;
    const written = space.storeFor(id).path(id).find((event) => event.id === message.id);
    message.event ??= written?.kind === "user" ? written : this.append(space, id, "user", message.body, undefined, message.id);
    for (let notice = message.notices[0]; notice; notice = message.notices[0]) { this.append(space, id, "notice", notice); message.notices.shift(); }
    waiting.shift();
    return message.event;
  }
  /** Between two steps: what the person sent meanwhile becomes part of the history. */
  async #takeIn(space: UserSpace, run: Run): Promise<void> {
    const id = run.conversationId;
    for (let message = run.inbox?.[0]; message; message = run.inbox?.[0]) {
      await this.#ensurePrefix(space, id, message.body.text, message.body.attachments);
      if (run.abort.signal.aborted) return;
      // It may have been taken back meanwhile.
      if (!run.inbox || run.inbox[0] !== message) continue;
      const event = this.#recordFirst(space, id, run.inbox);
      this.#sendQueue(space, id);
      this.sendContext(space, id);
      // As after any message, it may take as many steps again. A job keeps to the limit it was given.
      if (run.level !== priority.job) run.turns.count = 0;
      await this.#hooks.beforeTurn(space, space.conversation(id), event, (notice) => this.append(space, id, "notice", notice));
    }
  }
  #takeNotes(space: UserSpace, run: Run): void {
    for (let note = run.notes[0]; note; note = run.notes[0]) { this.append(space, run.conversationId, "notice", note); run.notes.shift(); }
  }
  /** The run is over, by a stop or a failure, with messages or a change of the goal unread. They stand in the history, where they can be answered. */
  #keepUnread(space: UserSpace, run: Run): void {
    const id = run.conversationId;
    const unread = run.inbox ?? [];
    run.inbox = undefined;
    if (!space.has(id)) return;
    // Until each is written down they wait here for whatever runs next, also when the database is what failed.
    if (unread.length) this.#unreadOf(space).set(id, unread);
    this.#takeNotes(space, run);
    if (!unread.length) return;
    // Before the instructions the model would not see them, and between a call and its result they must not stand.
    if (this.#prefixOnPath(space, id) && nextStep(space.storeFor(id).path(id)).step !== "tools") {
      while (unread.length) this.#recordFirst(space, id, unread);
      this.#unreadOf(space).delete(id);
    }
    this.#sendQueue(space, id);
  }
  /** Messages that were written down when the work ended get now what each gets before it is answered. */
  async #markUnanswered(space: UserSpace, id: string): Promise<void> {
    const path = space.storeFor(id).path(id);
    for (const event of path.slice(path.findLastIndex((each) => each.kind === "assistant" || each.kind === "tool") + 1)) {
      if (event.kind === "user") await this.#hooks.beforeAgain(space, space.conversation(id), event, (notice) => this.append(space, id, "notice", notice));
    }
  }
  #refuseIfTooLong(space: UserSpace, id: string, text: string): void {
    const { window } = this.answering(space, id);
    const size = estimateTokens(text);
    if (size > window * 0.6) throw new UserError("invalid", `That message is about ${size} tokens, too long for this model's window of ${window}. Attach it as a file or split it.`);
  }

  async send(space: UserSpace, id: string, body: EventOf<"user">["body"], options: { eventId?: string; parentId?: string | null; level?: Priority; notices?: EventOf<"notice">["body"][]; ask?: (request: Ask) => Promise<Answer>; away?: ToolContext["away"]; watch?: Watch; turns?: { count: number }; /** An API key asked for it. */ quiet?: boolean } = {}): Promise<{ event: EventOf<"user">; finished: Promise<void> }> {
    const level = options.level ?? priority.interactive;
    this.#refuseIfBusy(space, id, options.ask ? priority.job : level);
    const store = space.storeFor(id);
    const before = this.#standing(space, id);
    // Claim the conversation before the first await, so two quick messages cannot both start.
    const run = this.#claim(space, id, level);
    run.ask = options.ask;
    run.away = options.away;
    run.quiet = options.quiet ?? false;
    run.watch = options.watch;
    if (options.turns) run.turns = options.turns;
    // Left over from a run that failed. They were written before this one.
    const earlier = [...(run.inbox ?? [])];
    let recorded = false;
    let carried: Run["notes"] = [];
    try {
      if (options.parentId !== undefined) {
        const shown = this.shownModel(space, id);
        const goal = goalOn(store.path(id));
        store.setHead(id, options.parentId);
        carried = this.#carryGoal(space, run, goal);
        this.#moveModels(space, id, shown);
      }
      this.closeOpenCalls(space, id, "Not run: the conversation moved on.");
      await this.#hooks.still(space, store.get(id), run.abort.signal, (request, signal) => this.#ask(space, run, request, signal));
      if (run.abort.signal.aborted) throw new UserError("conflict", "Stopped before the message was sent.");
      await this.#ensurePrefix(space, id, body.text, [...earlier.flatMap((message) => message.body.attachments), ...body.attachments]);
      this.#refuseIfTooLong(space, id, body.text);
      if (options.parentId !== undefined) this.sendContext(space, id);
      // A job's own task comes before what was added to it.
      if (options.parentId === undefined && level !== priority.job && run.inbox) while (run.inbox[0] && earlier.includes(run.inbox[0])) this.#recordFirst(space, id, run.inbox);
      if (earlier.length) this.#sendQueue(space, id);
      await this.#markUnanswered(space, id);
      if (run.abort.signal.aborted) throw new UserError("conflict", "Stopped before the message was sent.");
      const event = this.append(space, id, "user", body, undefined, options.eventId);
      recorded = true;
      for (const notice of options.notices ?? []) this.append(space, id, "notice", notice);
      if (options.notices?.length) this.sendContext(space, id);
      await this.#hooks.beforeTurn(space, store.get(id), event, (notice) => this.append(space, id, "notice", notice));
      this.#start(space, run);
      return { event, finished: run.finished };
    } catch (error) {
      // First of all, or the conversation would stay busy if the database is what failed.
      this.#runs.delete(id);
      try {
        // An edit that was refused must not leave the conversation cut off where it began.
        if (options.parentId !== undefined && !recorded) {
          run.notes = run.notes.filter((note) => !carried.includes(note));
          this.#putBack(space, id, before, options.parentId);
        }
        this.#keepUnread(space, run);
        this.announce(space, id);
      } catch (second) { this.#log(`Conversation ${id}: ${String(second)}`); }
      run.settle();
      throw error;
    }
  }

  #standing(space: UserSpace, id: string): Models & { head: string | null } {
    const { model, nextModel } = space.conversation(id);
    return { head: space.storeFor(id).head(id), model, nextModel };
  }
  /** Undoes a move of the head to `movedTo`, and a change of the models that came with it. What the model was to be told meanwhile, such as a new permission mode, still counts. */
  #putBack(space: UserSpace, id: string, before: Models & { head: string | null }, movedTo: string | null): void {
    const store = space.storeFor(id);
    const path = store.head(id) === before.head ? [] : store.path(id);
    const meanwhile = path.slice(path.findIndex((event) => event.id === movedTo) + 1);
    store.setHead(id, before.head);
    this.#nameModels(space, id, { model: before.model, nextModel: before.nextModel });
    this.#bus.toOpen(space.id, id, { type: "conversation.head", id, head: before.head });
    for (const event of meanwhile) if (event.kind === "notice") this.append(space, id, "notice", event.body);
    this.sendContext(space, id);
  }

  /**
   * After the head moved for another answer or an edit: the goal stays as it was just before, `stood`, whatever the new branch says. The note waits
   * with those of the run, so that it is shown at once and written down after the message. It comes before what the person did to the goal meanwhile.
   * Returns what was added, to be taken out again if the move is undone.
   */
  #carryGoal(space: UserSpace, run: Run, stood: Goal | undefined): Run["notes"] {
    const now = goalOn(space.storeFor(run.conversationId).path(run.conversationId));
    if (now?.text === stood?.text) return [];
    // A copy, so that taking it out again leaves alone what the person cleared meanwhile.
    const note = stood ? goalNotice(stood.text) : { ...clearNotice };
    run.notes.unshift(note);
    return [note];
  }

  /** Continues from any event, as a new branch. The model shown until now answers, or the one that is named. */
  async regenerate(space: UserSpace, id: string, eventId: string, model?: ModelRef, { quiet = false }: { quiet?: boolean } = {}): Promise<void> {
    this.#refuseIfBusy(space, id, priority.interactive);
    if (model) this.#checkChoice(space, model);
    const store = space.storeFor(id);
    // The model is not given the messages of a shared chat as messages, so it would have nothing to answer.
    if (store.event(id, eventId).seq < copiedUpTo(store.events(id))) throw new UserError("invalid", "This was copied from a chat that somebody shared. Write a message of your own to go on.");
    const before = this.#standing(space, id);
    const run = this.#claim(space, id, priority.interactive);
    run.quiet = quiet;
    let carried: Run["notes"] = [];
    try {
      await this.#hooks.still(space, store.get(id), run.abort.signal, (request, signal) => this.#ask(space, run, request, signal));
      const shown = model ?? this.shownModel(space, id);
      const goal = goalOn(store.path(id));
      store.setHead(id, eventId);
      carried = this.#carryGoal(space, run, goal);
      this.#bus.toOpen(space.id, id, { type: "conversation.head", id, head: store.head(id) });
      this.followBranch(space, id, shown);
      run.again = true;
      this.#start(space, run);
    } catch (error) {
      // First of all, or the conversation would stay busy if the database is what failed.
      this.#runs.delete(id);
      run.notes = run.notes.filter((note) => !carried.includes(note));
      try { this.#putBack(space, id, before, eventId); this.#keepUnread(space, run); this.announce(space, id); } catch (second) { this.#log(`Conversation ${id}: ${String(second)}`); }
      run.settle();
      throw error;
    }
  }

  /** Whether a job's last run ended because the database went away. Asked once. */
  wasCut(id: string): boolean { return this.#cut.delete(id); }
  levelOf(id: string): Priority { return this.#runs.get(id)?.level ?? priority.interactive; }
  turnsOf(id: string): { count: number } | undefined { return this.#runs.get(id)?.turns; }
  helpersAtOnce(space: UserSpace, conversation: StoredConversation): number { return this.#hooks.helpersAtOnce(space, conversation); }
  /** Helpers at work follow a change of their conversation's mode, so they never have more rights than it has. One with a stricter mode of its own keeps that. */
  passOnMode(space: UserSpace, id: string): void {
    const { mode } = space.conversation(id);
    for (const { userId, conversationId } of this.#runs.values()) {
      if (userId !== space.id) continue;
      const { parentId, helper } = space.conversation(conversationId);
      if (parentId === id) space.storeFor(conversationId).update(conversationId, { mode: modeUnder(mode, helper) });
    }
  }
  modelInUse(space: UserSpace, id: string): ModelRef | undefined { return this.#prefixOnPath(space, id)?.prefix.body.model; }
  /** The model shown beside the message box: the one that answers the next message. */
  shownModel(space: UserSpace, id: string): ModelRef { const { model, nextModel } = space.conversation(id); return nextModel ?? this.modelInUse(space, id) ?? model; }
  /** Notes which models a conversation has, so that every page and whatever goes on from it names those. */
  #nameModels(space: UserSpace, id: string, wanted: Models): void {
    if (isDeepStrictEqual(this.#modelsOf(space, id), wanted)) return;
    space.storeFor(id).update(id, wanted);
    this.announce(space, id);
  }
  #modelsOf(space: UserSpace, id: string): Models { const { model, nextModel } = space.conversation(id); return { model, nextModel }; }
  /** The model of the branch in force is the one named, and `shown` answers from the next message on. Where nothing was begun there is nothing to change over. */
  #moveModels(space: UserSpace, id: string, shown: ModelRef): void {
    const model = this.modelInUse(space, id) ?? shown;
    this.#nameModels(space, id, { model, nextModel: sameModel(model, shown) ? null : shown });
  }
  /** After a move to another branch. `shown`: the model that is to answer there. Without one it is that of the branch, or the one chosen for the next message. */
  followBranch(space: UserSpace, id: string, shown: ModelRef = space.conversation(id).nextModel ?? this.modelInUse(space, id) ?? space.conversation(id).model): void {
    this.#moveModels(space, id, shown);
    // The goal may be another one here.
    this.announce(space, id);
    this.sendContext(space, id);
  }

  /** Refuses a model that is not this person's to use, or that cannot answer here. */
  #checkChoice(space: UserSpace, ref: ModelRef): void {
    const problem = unfit(this.#connections.get(space.id, ref.connectionId), ref.model, "chat");
    if (problem) throw new UserError("invalid", `"${ref.model}" ${problem}.`);
  }
  /** Chooses who answers from the next message on. The model in force takes an earlier choice back. */
  chooseModel(space: UserSpace, id: string, ref: ModelRef): void {
    if (space.conversation(id).parentId) throw new UserError("invalid", "A helper keeps the model it was given.");
    this.#checkChoice(space, ref);
    const { model } = space.conversation(id);
    // While its first message is being sent, a beginning for the model named now is on its way.
    if (this.isRunning(id) && !this.modelInUse(space, id)) this.#nameModels(space, id, { model, nextModel: sameModel(model, ref) ? null : ref });
    else this.#moveModels(space, id, ref);
    this.#reached.delete(id);
    this.sendContext(space, id);
    const current = this.modelInUse(space, id);
    if (!current || this.contextUse(space, id).next?.summary !== "old") return;
    void this.#connections.answers(space.id, current).then((answers) => {
      const { nextModel } = space.conversation(id);
      if (!nextModel || !sameModel(nextModel, ref)) return;
      this.#reached.set(id, { from: current, to: ref, answers });
      if (!answers) this.sendContext(space, id);
    }).catch(() => undefined /* the conversation is gone, or the server is closing */);
  }
  /** Who gets the next request. While a choice is open these are both models, with the smaller window. `callsTools` is about the one that will answer. */
  answering(space: UserSpace, id: string): { models: ModelRef[]; window: number; callsTools: boolean } {
    const { window, next } = this.contextUse(space, id);
    const current = this.#prefixOnPath(space, id);
    const model = current?.prefix.body.model ?? space.conversation(id).model;
    const able = this.#infoOf(space, next?.model ?? model)?.tools !== false;
    if (next) return { models: [model, next.model], window: Math.min(window, next.window), callsTools: able };
    return { models: [model], window, callsTools: able && current?.prefix.body.protocol !== "shell" && current?.body.describeCalls !== true };
  }
  #infoOf(space: UserSpace, ref: ModelRef): ConnectionModel | undefined {
    return this.#connections.list(space.id).find((each) => each.id === ref.connectionId)?.models.find((each) => each.id === ref.model);
  }

  /** A summary of a whole conversation, for carrying it on elsewhere. Adds nothing to it but results for calls that a crash left open, and that a picture was refused. */
  async summarise(space: UserSpace, id: string): Promise<string> {
    this.#refuseIfBusy(space, id, priority.interactive);
    if (!this.#prefixOnPath(space, id)) return "";
    const run = this.#claim(space, id, priority.interactive);
    return this.#asked(space, run, async () => { this.closeOpenCalls(space, id, cutShort); return this.#writeSummary(space, run); });
  }
  /** Builds the beginning of a conversation that has none, so that something can be told to it before its first message. */
  async begin(space: UserSpace, id: string, firstMessage: string): Promise<void> {
    if (this.#prefixOnPath(space, id)) return;
    this.#refuseIfBusy(space, id, priority.job);
    await this.#asked(space, this.#claim(space, id, priority.job), () => this.#ensurePrefix(space, id, firstMessage));
  }
  /** Work other than a reply. Only the one who asked learns that it failed: whoever stops it just waits for its end. */
  #asked<T>(space: UserSpace, run: Run, work: () => Promise<T>): Promise<T> {
    const id = run.conversationId;
    if (run.inbox?.length) this.#unreadOf(space).set(id, run.inbox);
    run.inbox = undefined;
    const result = work().catch((error: unknown) => {
      if (run.abort.signal.aborted && !(error instanceof DatabaseError)) throw new UserError("conflict", "Stopped before the summary was written.");
      throw error instanceof ModelError ? new UserError("unavailable", this.#explain(error)) : error;
    }).finally(() => { this.#runs.delete(id); this.announce(space, id); this.sendContext(space, id); });
    run.finished = result.then(() => undefined, () => undefined);
    run.settle(run.finished);
    return result;
  }

  /** Picks up work that a restart cut short. */
  resume(space: UserSpace, id: string, level: Priority): Promise<void> {
    this.#refuseIfBusy(space, id, level);
    const run = this.#claim(space, id, level);
    run.again = true;
    this.#start(space, run);
    return run.finished;
  }
  /** Lets work go on that was paused after a number of steps. */
  goOn(space: UserSpace, id: string, { quiet = false }: { quiet?: boolean } = {}): void {
    this.refuseUnlessPaused(space, id);
    this.#startAgain(space, id, quiet, () => this.noteGoOn(space, id));
  }
  /** Starts work without a new message. `note` writes down why. */
  #startAgain(space: UserSpace, id: string, quiet: boolean, note: () => void): void {
    this.#refuseIfBusy(space, id, priority.interactive);
    const run = this.#claim(space, id, priority.interactive);
    run.quiet = quiet;
    try { note(); } catch (error) {
      // First of all, or the conversation would stay busy if the database is what failed.
      this.#runs.delete(id);
      try { this.#keepUnread(space, run); this.announce(space, id); } catch (second) { this.#log(`Conversation ${id}: ${String(second)}`); }
      run.settle();
      throw error;
    }
    run.again = true;
    this.#start(space, run);
  }
  /** Sets the condition that the work goes on until, or takes it away with null. A new goal starts the work if none is under way. */
  setGoal(space: UserSpace, id: string, goal: string | null, { quiet = false }: { quiet?: boolean } = {}): void {
    const { parentId, archived } = space.conversation(id);
    if (parentId || archived) throw new UserError("refused", "An archived conversation takes no goal, and neither does a helper.");
    const path = space.storeFor(id).path(id);
    const run = this.#runs.get(id);
    const waiting = run?.notes.at(-1);
    if (goal === null && !(waiting ? waiting.label === "goal" : goalOn(path))) return;
    // Taking a goal away needs no message: while a first message is being edited the path has none for a moment.
    if (goal !== null && !path.some((event) => event.kind === "user")) throw new UserError("conflict", "Say what to do first, then set the goal.");
    const note = goal === null ? clearNotice : goalNotice(goal);
    if (run) {
      // A summary under way takes no messages either.
      if (!run.inbox) this.#refuseIfBusy(space, id, priority.interactive);
      run.notes.push(note);
      if (!quiet) run.quiet = false;
    } else if (goal === null) this.append(space, id, "notice", note);
    else {
      this.#startAgain(space, id, quiet, () => {
        this.closeOpenCalls(space, id, cutShort);
        // After a pause it is a Go on too, or the counts that led to the pause would end the work again at once.
        if (isPaused(path)) this.noteGoOn(space, id); else this.beforeMarker(space, id);
        this.append(space, id, "notice", note);
      });
    }
    this.announce(space, id);
  }
  refuseUnlessPaused(space: UserSpace, id: string): void {
    const store = space.storeFor(id);
    if (this.#runs.has(id)) throw new UserError("conflict", "It is still working.");
    if (!isPaused(store.path(id))) throw new UserError("conflict", "There is nothing to go on with. Send a message instead.");
  }
  /** Writes down that the person let the work go on, in place of the note that it was paused. The model has a step after it. */
  noteGoOn(space: UserSpace, id: string): void {
    this.beforeMarker(space, id);
    this.append(space, id, "notice", goOnNotice);
  }
  /** A stop, a pause or a failure left a note that says "done". Work goes on from before it. */
  beforeMarker(space: UserSpace, id: string): void {
    const store = space.storeFor(id);
    const path = store.path(id);
    const at = path.findLastIndex((event) => event.kind === "assistant" || event.kind === "user" || event.kind === "tool");
    const marker = path[at];
    if (marker?.kind !== "assistant" || (marker.body.finish !== "stopped" && marker.body.finish !== "failed")) return;
    store.setHead(id, marker.parentId);
    // What came after it still counts, such as a new permission mode or a summary the person asked for.
    const again = new Map<string, string>();
    for (const event of path.slice(at + 1)) {
      const prefix = event.kind === "prefix" ? store.prefix(event.id) : undefined;
      if (prefix?.since) prefix.since = again.get(prefix.since) ?? prefix.since;
      again.set(event.id, this.append(space, id, event.kind, event.body, prefix).id);
    }
  }
  needsWork(space: UserSpace, id: string): boolean { return nextStep(space.storeFor(id).path(id)).step !== "done"; }

  selectBranch(space: UserSpace, id: string, eventId: string): string {
    if (this.#runs.has(id)) throw new UserError("conflict", "Stop the reply before switching branches.");
    const store = space.storeFor(id);
    const head = store.tipBelow(id, eventId);
    store.setHead(id, head);
    this.#bus.toOpen(space.id, id, { type: "conversation.head", id, head });
    this.followBranch(space, id);
    return head;
  }

  async stop(id: string): Promise<void> {
    const run = this.#runs.get(id);
    if (!run) return;
    run.abort.abort(new Error("Stopped."));
    for (const entry of run.pending.values()) entry.reject(new Error("Stopped."));
    await run.finished;
  }
  /** Stops a person's work and starts no more of it, until the returned function is called. */
  async bar(userId: string): Promise<() => void> {
    this.#barred.add(userId);
    await this.stopAll(userId);
    return () => { this.#barred.delete(userId); };
  }
  isBarred(userId: string): boolean { return this.#barred.has(userId); }
  async stopAll(userId?: string): Promise<void> {
    await Promise.all([...this.#runs.values()].filter((run) => !userId || run.userId === userId).map((run) => this.stop(run.conversationId)));
  }

  answer(space: UserSpace, id: string, requestId: string, answer: Answer): void {
    space.conversation(id);
    const entry = this.#entry(id, requestId);
    if (!entry) throw new UserError("not-found", "That question was already answered or is no longer needed.");
    if (entry.request.kind !== answer.kind) throw new UserError("invalid", "That answer does not fit the question.");
    entry.resolve(answer);
    this.notices.seen(space, id);
  }
  /** What a conversation waits for, with what its helpers wait for. */
  pendingOf(id: string): PendingRequest[] { return [this.#runs.get(id)?.pending, this.#aside.get(id)].flatMap((pending) => [...(pending?.values() ?? [])]).map((entry) => entry.request); }
  #entry(id: string, requestId: string) { return this.#runs.get(id)?.pending.get(requestId) ?? this.#aside.get(id)?.get(requestId); }
  pendingRequest(id: string, requestId: string): PendingRequest | undefined { return this.#entry(id, requestId)?.request; }

  async compactNow(space: UserSpace, id: string, keep?: string): Promise<void> {
    this.#refuseIfBusy(space, id, priority.interactive);
    if (!this.#prefixOnPath(space, id)) throw new UserError("invalid", "There is nothing to compact yet.");
    const run = this.#claim(space, id, priority.interactive);
    // A model that took over is recorded first, so that the page can say who wrote the summary.
    await this.#asked(space, run, async () => { this.closeOpenCalls(space, id, cutShort); await this.#ensurePrefix(space, id, ""); await this.#compact(space, run, keep); });
  }

  // The loop

  #claim(space: UserSpace, id: string, level: Priority): Run {
    if (this.#barred.has(space.id)) throw notFound("account");
    // Whoever stops it in its first moments waits for its end too.
    const { promise: finished, resolve: settle } = Promise.withResolvers<void>();
    const run: Run = { userId: space.id, conversationId: id, abort: new AbortController(), activity: "running", level, began: Date.now(), quiet: false, limit: null, partial: null, pending: new Map(), finished, settle: (rest) => settle(rest), turns: { count: 0 }, inbox: [], notes: [] };
    this.#runs.set(id, run);
    try { this.announce(space, id); } catch (error) { this.#runs.delete(id); throw error; }
    run.inbox = this.#unreadOf(space).get(id) ?? [];
    this.#unreadOf(space).delete(id);
    return run;
  }
  #start(space: UserSpace, run: Run): void {
    run.finished = this.#work(space, run).catch((error: unknown) => {
      // Said here for every step, so that a summary or a new prefix fails in the same words as a reply.
      if (run.abort.signal.aborted) return this.#fail(space, run, "", "stopped");
      if (error instanceof ModelError || error instanceof UserError) return this.#fail(space, run, this.#explain(error, this.contextUse(space, run.conversationId).automatic));
      throw error;
    }).catch((error: unknown) => {
      if (error instanceof DatabaseError && error.code === "unreachable") run.cut = true;
      this.#log(`Conversation ${run.conversationId}: ${error instanceof Error ? (error.stack ?? error.message) : String(error)}`);
      this.#fail(space, run, "Something went wrong inside the server. The administrator can see the details in the log.");
    }).catch((error: unknown) => { this.#log(`Conversation ${run.conversationId}: ${String(error)}`); }).then(() => {
      if (run.cut && run.level === priority.job) this.#cut.add(run.conversationId);
      // The run is over whatever happens below, or the conversation would stay busy for good.
      this.#runs.delete(run.conversationId);
      try {
        if (run.abort.signal.aborted) this.closeOpenCalls(space, run.conversationId, "Stopped by the user before it finished.");
        this.#keepUnread(space, run);
        this.#tellClosed(space, run.conversationId);
        this.announce(space, run.conversationId);
        this.sendContext(space, run.conversationId);
      } catch (error) { this.#log(`Conversation ${run.conversationId}: ${String(error)}`); }
      if (run.ask) return;
      this.notices.ended(space, { conversationId: run.conversationId, began: run.began, stopped: run.abort.signal.aborted, quiet: run.quiet, job: run.level === priority.job, limit: run.limit });
      void this.#modelOf(space, run.conversationId).catch(() => undefined).then((model) => this.#hooks.settled(space, space.conversation(run.conversationId), model)).catch(() => undefined);
    });
    run.settle(run.finished);
  }
  #fail(space: UserSpace, run: Run, problem: string, finish: "failed" | "stopped" = "failed"): void {
    const partial = run.partial;
    run.partial = null;
    // After this marker nothing would look for calls that are still open.
    this.closeOpenCalls(space, run.conversationId, finish === "stopped" ? "Stopped by the user before it finished." : cutShort);
    this.append(space, run.conversationId, "assistant", {
      text: partial?.text ?? "", reasoning: partial?.reasoning ?? "", toolCalls: [], model: this.#prefixOnPath(space, run.conversationId)?.prefix.body.model.model ?? "", finish, ...(problem ? { problem } : {}), ...timesOf(run),
    });
    this.#bus.toOpen(space.id, run.conversationId, { type: "conversation.partial-cleared", id: run.conversationId });
  }

  async #work(space: UserSpace, run: Run): Promise<void> {
    try {
      do await this.#drive(space, run); while (run.inbox?.length && !run.abort.signal.aborted);
    } finally { run.ending = true; }
  }
  async #drive(space: UserSpace, run: Run): Promise<void> {
    const id = run.conversationId;
    const store = space.storeFor(id);
    const { signal } = run.abort;
    run.limit = null;
    let overflowed = false;
    let own = false;
    let steps = 0;
    /** Another model takes over only before the first request of a run and after a message was read, never between other steps. */
    let mayChange = true;
    /** Messages that `atMessage` was told of. */
    const met = new Set<string>();
    await this.#hooks.still(space, store.get(id), signal, (request, until) => this.#ask(space, run, request, until));
    if (run.again && !signal.aborted) {
      run.again = false;
      await this.#markUnanswered(space, id);
    }
    for (;;) {
      if (signal.aborted) return;
      const path = store.path(id);
      const next = nextStep(path);
      // Nothing may come between a call and its result, so a message waits for the end of the round, and so does a change of the goal.
      if (next.step !== "tools" && run.notes.length) {
        this.#takeNotes(space, run);
        this.announce(space, id);
        continue;
      }
      if (next.step !== "tools" && run.inbox?.length) {
        // First what the round did to the workspace, or it would look like somebody else's doing.
        if (own) await this.#hooks.atTurn(space, store.get(id), own, (notice) => this.append(space, id, "notice", notice));
        own = false;
        await this.#takeIn(space, run);
        mayChange = true;
        continue;
      }
      if (next.step !== "tools" && !run.ask && (await this.#meet(space, run, path, met))) continue;
      if (next.step === "done") {
        if (swarmOwed(path) && this.#mayHandOn(space, run)) { this.append(space, id, "notice", swarmAgain); continue; }
        const list = this.#leftOpen(space, run, path);
        if (list) {
          if (list.sentBack >= mostSentBack) { run.limit = run.turns.count; return this.#fail(space, run, listLeft(run.turns.count, list), "stopped"); }
          this.append(space, id, "notice", listNotice(list));
          continue;
        }
        const goal = this.#goalLeft(space, run, path);
        if (!goal) {
          const goOn = await this.#atEnd(space, run, path);
          if (!goOn || signal.aborted) return;
          this.append(space, id, "notice", goOn);
          continue;
        }
        if (goal.checks >= checksAllowed(store.get(id).kind)) { run.limit = run.turns.count; return this.#fail(space, run, goalLeft, "stopped"); }
        this.append(space, id, "notice", checkNotice(goal.text));
        continue;
      }
      if (next.step === "tools") {
        for (const call of next.calls) {
          if (signal.aborted) return;
          await this.#runTool(space, run, call);
        }
        if (signal.aborted) return;
        own = next.calls.some((call) => ["run", "delegate", "activate_skill"].includes(call.name));
        for (const notice of await this.#hooks.afterTools(space, store.get(id), next.calls)) this.append(space, id, "notice", notice);
        if (next.calls.some((call) => call.name === "activate_skill")) this.sendContext(space, id);
        if (this.#recentFailures(space, id) >= failuresAllowed && !(await this.#fallBack(space, id))) {
          return this.#fail(space, run, "The model could not make a valid tool call after three attempts. Try again, or choose a model that passed the tool test.");
        }
        continue;
      }
      const limit = this.#hooks.turnLimit(space, store.get(id));
      if (run.turns.count >= limit) { run.limit = limit; return this.#fail(space, run, atLimit(limit), "stopped"); }
      // A helper with a limit of its own has that one as well, however few steps the others took.
      const most = store.get(id).helper?.own?.maxTurns;
      if (most !== undefined && steps >= most) { run.limit = most; return this.#fail(space, run, atLimit(most), "stopped"); }
      const due = next.step === "model" ? lookDue(path) : undefined;
      if (due !== undefined) {
        const { steps, still } = look(path, due);
        if (still && due === looking.again) { run.limit = steps; return this.#fail(space, run, standsStill(steps), "stopped"); }
        if (still) this.append(space, id, "notice", progressNotice);
      }
      // Counted before anything is awaited, because the helpers of a job count together. A call that the person started is no step of the model.
      if (next.step === "model") { run.turns.count++; steps++; }
      const held = await this.#hooks.heldBack(space, store.get(id));
      if (held) return this.#fail(space, run, held, "stopped");
      await this.#hooks.atTurn(space, store.get(id), own, (notice) => this.append(space, id, "notice", notice));
      own = false;
      if (mayChange) await this.#changeOver(space, run);
      mayChange = false;
      if (next.step === "start") {
        await this.#ensurePrefix(space, id, "");
        this.#writeStart(space, id, next.calls);
        continue;
      }
      try {
        await this.#ensurePrefix(space, id, "");
        this.#tellClosed(space, id);
        await this.#makeRoom(space, run);
        this.#tellClosed(space, id);
        const reply = await this.#reply(space, run);
        overflowed = false;
        void this.#learnAfterReply(space, id, reply.answered);
        if (reply.toolCalls.length === 0 && looksLikeUnparsedCall(reply.text)) {
          this.append(space, id, "notice", { label: "correction", text: "Your last reply contained a tool call written as text, so nothing ran. Make the call with the tool interface, or answer without tools." });
          if (this.#recentFailures(space, id) >= failuresAllowed && !(await this.#fallBack(space, id))) {
            return this.#fail(space, run, "The model keeps writing tool calls as plain text, which this backend does not recognise. Choose a model that passed the tool test.");
          }
        }
      } catch (error) {
        if (signal.aborted) throw error;
        if (error instanceof ModelError && error.limit) await this.#learnFromRefusal(space, id, error.limit);
        if (error instanceof ModelError && error.code === "overflow" && !overflowed && this.contextUse(space, id).automatic) {
          overflowed = true;
          run.partial = null;
          await this.#compact(space, run, undefined, error.limit);
          continue;
        }
        throw error;
      }
    }
  }
  /** Tells of the messages that nothing has answered yet, each once. Says whether there were any. */
  async #meet(space: UserSpace, run: Run, path: readonly ConversationEvent[], met: Set<string>): Promise<boolean> {
    const from = path.findLastIndex((event) => event.kind === "assistant" || event.kind === "tool") + 1;
    let any = false;
    for (const [index, event] of path.entries()) {
      if (index < from || event.kind !== "user" || met.has(event.id) || run.abort.signal.aborted) continue;
      met.add(event.id);
      any = true;
      const id = run.conversationId;
      await this.#hooks.atMessage(space, space.conversation(id), event, !path.slice(0, index).some((each) => each.kind === "user"), (notice) => this.append(space, id, "notice", notice), run.abort.signal);
    }
    return any;
  }
  /** What the model has to go on with although it is done. Nothing for a helper, or after a reply that did not end by itself. */
  async #atEnd(space: UserSpace, run: Run, path: readonly ConversationEvent[]): Promise<EventOf<"notice">["body"] | undefined> {
    const last = path.findLast((event) => event.kind === "assistant");
    if (run.ask || !run.turns.count || last?.kind !== "assistant" || !isStep(last)) return undefined;
    const conversation = space.conversation(run.conversationId);
    const outputCap = Math.min(mostOutput, Math.floor(this.#windowNow(space, this.#render(space, run.conversationId) as Rendered) * 0.05));
    return (await this.#hooks.atEnd(space, conversation, { conversation, signal: run.abort.signal, outputCap, ask: (request, signal) => this.#ask(space, run, request, signal) })).goOn;
  }
  /** Whether the work can be handed to helpers now. With commands as plain text there is no way to call `delegate`. */
  #mayHandOn(space: UserSpace, run: Run): boolean {
    const conversation = space.conversation(run.conversationId);
    return conversation.mode !== "plan" && mayUse(conversation, "delegate") && this.#prefixOnPath(space, run.conversationId)?.prefix.body.protocol !== "shell";
  }
  /** The list that the model left unfinished with a reply that would end this run. A plan is only a list, and with commands as plain text there is no way to change one. */
  #leftOpen(space: UserSpace, run: Run, path: readonly ConversationEvent[]): OpenList | undefined {
    const last = path.findLast((event) => event.kind === "assistant");
    if (!run.turns.count || last?.kind !== "assistant" || !isStep(last)) return undefined;
    if (space.conversation(run.conversationId).mode === "plan" || this.#prefixOnPath(space, run.conversationId)?.prefix.body.protocol === "shell") return undefined;
    return openList(path);
  }
  /** The goal that a reply which would end this run leaves standing. Not in plan mode, where nothing can be done for it yet. */
  #goalLeft(space: UserSpace, run: Run, path: readonly ConversationEvent[]): Goal | undefined {
    const last = path.findLast((event) => event.kind === "assistant");
    if (!last || !isStep(last) || space.conversation(run.conversationId).mode === "plan") return undefined;
    return goalOn(path);
  }
  /** Writes the calls that the person asked for as a step of the assistant. From there on they run like any others. */
  #writeStart(space: UserSpace, id: string, calls: { name: string; arguments: string }[]): void {
    this.append(space, id, "assistant", {
      text: "", reasoning: "", model: this.modelInUse(space, id)?.model ?? "", finish: "tools", startedBy: "person",
      // Nine letters and digits, which every chat template takes, and new each time, because what a call saves is named after it.
      toolCalls: calls.map((call) => ({ id: sha256(newId()).slice(0, 9), ...call })),
    });
    this.sendContext(space, id);
  }
  /** Failed tool calls among the last ten replies under the current prefix. */
  #recentFailures(space: UserSpace, id: string): number {
    const path = space.storeFor(id).path(id);
    const recent = path.slice(path.findLastIndex((event) => event.kind === "prefix") + 1);
    const from = recent.filter((event) => event.kind === "assistant").at(-failureSpan);
    return recent.slice(from ? recent.indexOf(from) : 0).filter((event) => (event.kind === "tool" && (event.body.detail as { invalid?: boolean } | undefined)?.invalid) || (event.kind === "notice" && event.body.label === "correction")).length;
  }
  /** Switches to one shell command per reply as plain text, which works with models that cannot call tools. */
  async #fallBack(space: UserSpace, id: string): Promise<boolean> {
    if (this.#prefixOnPath(space, id)?.prefix.body.protocol === "shell") return false;
    if (!this.#hooks.tools(space, space.conversation(id)).some((tool) => tool.name === "run")) return false;
    await this.#newPrefix(space, id, "fallback", { protocol: "shell" });
    return true;
  }
  #explain(error: ModelError | UserError, automatic = true): string {
    if (!(error instanceof ModelError)) return error.message;
    if (error.code === "unreachable") return `${error.message} Check that the model program is running, then retry.`;
    if (error.code === "overflow" && !automatic) return windowFull;
    if (error.code === "overflow") return "The conversation no longer fits the model's window, even after compacting. Start a new conversation or attach long text as a file.";
    return `The model backend refused the request: ${error.message}`;
  }

  /** Makes the model's slots this person's before anything is sent. Needs a place in the queue, and lets the person's other requests start afterwards. */
  async takeSlot(model: ResolvedModel, lease: Lease): Promise<void> {
    try { await this.#hooks.sharedSlots?.enter(model.queueKey, model.endpoint, lease.changedUser); } finally { lease.ready(); }
  }

  /** Runs one passing request with a place in the model's queue held. */
  async withModel(model: ResolvedModel, space: UserSpace, signal: AbortSignal, work: () => Promise<void>, level: Priority = priority.interactive): Promise<void> {
    const lease = await this.acquire(model, space.id, level, signal);
    try { await this.takeSlot(model, lease); await work(); } finally { lease.release(); }
  }
  /** The window as it is now. A program can load the model with another length at any time; the prefix stays as it was built. */
  #windowNow(space: UserSpace, { prefix, body }: { prefix: EventOf<"prefix">; body: PrefixBody }): number {
    const known = this.#connections.lengthOf(space.id, prefix.body.model);
    return known ? windowOf(body.askedWindow, known) : body.window;
  }
  /** What a page shows of the window: its size, and whether that is a guess. */
  #windowSeen(space: UserSpace, id: string): string { const { window, assumed } = this.contextUse(space, id); return `${window} ${assumed}`; }
  /** Before a turn: a length that may be out of date is asked for again. Whatever goes wrong here, the turn itself reports. */
  async #checkWindow(space: UserSpace, id: string): Promise<void> {
    const before = this.#windowSeen(space, id);
    const model = await this.#modelOf(space, id).catch(() => undefined);
    if (!model) return;
    await this.#connections.learnContextSize(space.id, model).catch(() => undefined);
    if (this.#windowSeen(space, id) !== before) this.sendContext(space, id);
  }
  async #learnAfterReply(space: UserSpace, id: string, answered: string | undefined): Promise<void> {
    try {
      const model = await this.#modelOf(space, id);
      if (!model) return;
      const before = this.#windowSeen(space, id);
      await this.#connections.learnAfterReply(space.id, model, answered);
      if (this.#windowSeen(space, id) !== before) this.sendContext(space, id);
    } catch { /* the conversation or its connection is gone, or the server is closing */ }
  }
  async #learnFromRefusal(space: UserSpace, id: string, limit: number): Promise<void> {
    const model = await this.#modelOf(space, id).catch(() => undefined);
    if (model) this.#connections.learnFromRefusal(space.id, model, limit);
  }

  async #modelOf(space: UserSpace, id: string): Promise<ResolvedModel | undefined> {
    const ref = this.#prefixOnPath(space, id)?.prefix.body.model;
    return ref && this.#connections.resolve(space.id, ref);
  }

  /** `answered`: what the program calls the model that answered. */
  async #reply(space: UserSpace, run: Run): Promise<{ text: string; toolCalls: unknown[]; answered?: string | undefined }> {
    const asked = performance.now();
    return this.#whenFree(space, run, (model) => {
      // What went before was waiting, also when the program was asked and was busy.
      run.clock = { asked };
      return this.#withoutRefused(space, run.conversationId, (rendered, taken) => this.#stream(space, run, model, rendered, taken));
    });
  }
  /**
   * Sends something with a place in the model's queue held. A program that is busy is asked again until it answers or the person stops the work.
   * Meanwhile the place is free for others, and the conversation shows that it waits.
   */
  async #whenFree<T>(space: UserSpace, run: Run, send: (model: ResolvedModel) => Promise<T>): Promise<T> {
    const { signal } = run.abort;
    for (let tries = 0; ; tries++) {
      // Looked up each time, because the connection can be changed or removed while this waits.
      const model = (await this.#modelOf(space, run.conversationId)) as ResolvedModel;
      this.#setActivity(space, run, "queued");
      const lease = await this.acquire(model, space.id, run.level, signal);
      let busy: ModelError;
      try {
        this.#setActivity(space, run, "running");
        await this.takeSlot(model, lease);
        return await send(model);
      } catch (error) {
        if (signal.aborted || !isBusy(error)) throw error;
        busy = error;
      } finally { lease.release(); }
      run.partial = null;
      this.#setActivity(space, run, "queued");
      await waitForModel(busy, tries, signal);
    }
  }
  #requestOf(space: UserSpace, { effort }: StoredConversation, model: ResolvedModel, rendered: Rendered, messages: ChatMessage[], signal: AbortSignal): ChatRequest {
    const { tools, sampling } = rendered.body;
    return { messages, tools, sampling, signal, ...(this.#seed === undefined ? {} : { seed: this.#seed }), maxTokens: this.#replyRoom(space, rendered), ...(model.info.reasoning === false ? {} : { reasoning: effort }) };
  }
  /** What the model answers to the first message of a conversation that need not be written anywhere. Nothing is recorded, nobody is told, and no call that comes back is run. */
  async firstReply(space: UserSpace, conversation: StoredConversation, text: string, notices: EventOf<"notice">["body"][], signal: AbortSignal): Promise<FullReply> {
    const { id } = conversation;
    const beginning = await this.#beginning(space, id, "start", { firstMessage: text });
    const at = { conversationId: id, seq: 0, parentId: null, at: conversation.createdAt };
    const path: ConversationEvent[] = [
      { ...at, id: "beginning", kind: "prefix", body: beginning.event }, { ...at, id: "message", kind: "user", body: { text, attachments: [] } },
      ...notices.map((body, index): EventOf<"notice"> => ({ ...at, id: `notice-${index}`, kind: "notice", body })),
    ];
    const rendered = render(path, () => beginning.body, this.#contentOf(space)) as Rendered;
    const model = await this.#connections.resolve(space.id, beginning.event.model);
    let reply: FullReply | undefined;
    try {
      await this.withModel(model, space, signal, async () => {
        reply = (await completeChat(model.endpoint, this.#requestOf(space, conversation, model, rendered, await loadPictures(rendered.messages), signal))).message;
      });
    } catch (error) {
      if (signal.aborted) throw new UserError("unavailable", "The model took too long to answer. Try again later.");
      throw error instanceof ModelError ? new UserError("unavailable", this.#explain(error)) : error;
    }
    return reply as FullReply;
  }

  /** `taken` is called once the program has begun to answer. */
  async #stream(space: UserSpace, run: Run, model: ResolvedModel, rendered: Rendered, taken: () => void): Promise<{ text: string; toolCalls: unknown[]; answered?: string | undefined }> {
    const id = run.conversationId;
    const { body, messages } = rendered;
    const partial = { text: "", reasoning: "", tool: "" };
    run.partial = partial;
    const conversation = space.conversation(id);
    // Whoever listens would wait in silence while the model thinks. The effort of the conversation stays as it is for what is typed.
    const asked = wasSpoken(space.storeFor(id).path(id)) ? { ...conversation, effort: "off" as const } : conversation;
    const request = this.#requestOf(space, asked, model, rendered, await loadPictures(messages), run.abort.signal);
    if (run.clock) run.clock.sent ??= performance.now();
    for await (const delta of streamChat(model.endpoint, request)) {
      taken();
      if (run.clock) run.clock.first ??= performance.now();
      if (delta.type === "text") partial.text += delta.text;
      else if (delta.type === "reasoning") partial.reasoning += delta.text;
      else if (delta.type === "tool") partial.tool = delta.name;
      else {
        const { message, finish } = delta;
        const { cachedTokens, ...counts } = delta.usage ?? { promptTokens: 0, completionTokens: 0 };
        const shown = cachedTokens !== undefined && this.#hooks.sharedSlots?.showsCache(model.queueKey) !== false;
        const usage = delta.usage && { ...counts, ...(shown ? { cachedTokens } : {}) };
        run.partial = null;
        if (usage && !holdsPicture(messages)) learnRatio(model.ref.model, characters(messages, body.tools), usage.promptTokens);
        const block = rendered.prefix.body.protocol === "shell" ? blockCall(message.content, writesBlocks(conversation)) : undefined;
        if (block) message.toolCalls = [{ id: `sh_${newId()}`, type: "function", function: { name: block.name, arguments: JSON.stringify(block.args) } }];
        const name = delta.model?.trim().slice(0, 300);
        if (name) this.#connections.noteName(space.id, model.ref, name);
        const event = this.append(space, id, "assistant", {
          text: message.content, reasoning: message.reasoning, model: model.ref.model, ...(name && !sameModelName(name, model.ref.model) ? { answeredBy: name } : {}), ...(usage ? { usage } : {}), ...timesOf(run),
          toolCalls: message.toolCalls.map((call) => ({ id: call.id, name: call.function.name, arguments: call.function.arguments })),
          finish: message.toolCalls.length ? "tools" : finish === "length" ? "length" : "stop",
          ...(finish === "length" ? { problem: "The reply reached its length limit." } : {}),
          ...(message.toolCalls.length || !message.content ? {} : this.#hooks.describeReply(space, conversation, { text: message.content, background: body.background, path: space.storeFor(id).path(id) })),
        });
        this.sendContext(space, id);
        return { ...event.body, answered: delta.model };
      }
      const piece = delta.type === "tool" ? delta.name : delta.text;
      this.#bus.toOpen(space.id, id, { type: "conversation.delta", id, part: delta.type, text: piece });
      run.watch?.delta(delta.type, piece);
    }
    throw new ModelError("unreachable", "The model backend sent no reply.");
  }

  /**
   * Sends what the conversation has come to. A program that refuses it while it holds pictures which the present model has not had yet is asked once more, without them.
   * Only when it takes that request were they the reason: then they stay out for good, and the person and the model are told. `send` calls `taken` as soon as it is so.
   */
  async #withoutRefused<T>(space: UserSpace, id: string, send: (rendered: Rendered, taken: () => void) => Promise<T>): Promise<T> {
    const store = space.storeFor(id);
    const fresh = () => newPictures(store.path(id), this.#render(space, id) as Rendered, (path) => this.#rendered(space, id, path));
    const { refusedPictures } = store.get(id);
    // Refused on another branch: this one is told as well, without trying again.
    const known = refusedPictures.length ? fresh().filter((picture) => refusedPictures.includes(picture.id)) : [];
    if (known.length) this.append(space, id, "notice", refusedNotice(known));
    try { return await send(this.#render(space, id) as Rendered, () => {}); } catch (error) {
      const pictures = mayRefusePictures(error) ? fresh() : [];
      if (!pictures.length) throw error;
      const notice = refusedNotice(pictures);
      const next: EventOf<"notice"> = { id: "", conversationId: id, seq: 0, parentId: null, at: "", kind: "notice", body: notice };
      let noted = false;
      return await send(this.#rendered(space, id, [...store.path(id), next]) as Rendered, () => {
        if (noted) return;
        noted = true;
        store.update(id, { refusedPictures: [...new Set([...store.get(id).refusedPictures, ...pictures.map((picture) => picture.id)])] });
        this.append(space, id, "notice", notice);
      });
    }
  }

  /** A quarter of the window, but no more than of the usual one, because hosted models refuse a longer reply than they can give; or what is left, because some backends refuse a request that asks for more than fits. */
  #replyRoom(space: UserSpace, { body, messages, prefix }: Rendered): number {
    const window = this.#windowNow(space, { prefix, body });
    const left = Math.floor(window * 0.98) - messageTokens(messages, body.tools, prefix.body.model.model);
    return Math.max(256, Math.min(Math.max(1024, Math.floor(Math.min(window, body.askedWindow) * 0.25)), left));
  }

  async #runTool(space: UserSpace, run: Run, call: { id: string; name: string; arguments: string }): Promise<void> {
    const id = run.conversationId;
    const conversation = space.conversation(id);
    const rendered = this.#render(space, id) as Rendered;
    const step = space.storeFor(id).path(id).findLast((event) => event.kind === "assistant" && event.body.toolCalls.some((each) => each.id === call.id));
    const startedBy = step?.kind === "assistant" ? step.body.startedBy : undefined;
    const outputCap = Math.min(mostOutput, Math.floor(this.#windowNow(space, rendered) * 0.05));
    const finish = async (name: string, output: ToolOutput, invalid = false, added: readonly AddedText[] = []) => {
      const body = output.text === "" ? "(The tool returned nothing.)" : output.text;
      let capped = output.uncapped ? { text: body, cut: false } : capText(body, outputCap, "");
      let spill: string | undefined;
      if (capped.cut) {
        spill = await this.#hooks.spill(space, conversation, call.id, body);
        capped = capText(body, outputCap, `Read the rest with the read tool, path ${spill}`);
      }
      // What the person asked for says nothing about whether the model can make calls.
      const detail = { ...(output.detail as object | undefined), ...(output.keep ? { keep: true } : {}), ...(invalid && !startedBy ? { invalid: true } : {}), ...(added.some(({ outside }) => outside) ? { addedOutside: true } : {}) };
      this.append(space, id, "tool", {
        callId: call.id, name, ok: output.ok !== false, text: [capped.text, ...added.map(({ text }) => text)].join("\n\n"), summary: output.summary.slice(0, 200), ...(spill ? { spill } : {}), ...(Object.keys(detail).length ? { detail } : {}),
      });
    };
    // The person chooses from what there is today. The model keeps to what the conversation began with.
    const shell = rendered.prefix.body.protocol === "shell";
    const tools = this.#hooks.tools(space, conversation, startedBy ? undefined : shell ? ["run"] : rendered.body.tools.map((entry) => entry.function.name));
    // A tool that shows less than it takes answers the rest itself, also where the conversation began with less.
    const definitions = startedBy || shell ? tools.map((entry) => toolDefinition(entry, conversation)) : rendered.body.tools.map((entry) => {
      const tool = tools.find(({ name, shown }) => shown && name === entry.function.name);
      return tool ? toolDefinition(tool, conversation) : entry;
    });
    const checked = checkToolCall({ id: call.id, type: "function", function: { name: call.name, arguments: call.arguments } }, definitions);
    if (!checked.ok) return finish(call.name, { ok: false, text: checked.error, summary: "invalid call" }, true);
    if (this.#repeats(space, id, call) >= identicalCalls) {
      return finish(checked.name, { ok: false, text: `You have made this exact call ${identicalCalls} times in a row. The result will not change. Do something different, or tell the user what is blocking you.`, summary: "repeated call refused" }, true);
    }
    const tool = tools.find((entry) => entry.name === checked.name);
    const args = (tool?.accepts ?? tool?.parameters)?.safeParse(checked.args);
    if (!tool || !args?.success) {
      return finish(checked.name, { ok: false, text: tool ? `Invalid arguments: ${args?.error?.issues.map((issue) => `${issue.path.join(".")}: ${issue.message}`).join("; ")}` : `The tool ${checked.name} is not available now.`, summary: "invalid call" }, true);
    }
    const context: ToolContext = {
      userId: space.id, conversation, callId: call.id, signal: run.abort.signal, outputCap, ...(startedBy ? { startedBy } : {}),
      ask: (request, signal) => this.#ask(space, run, request, signal), away: run.away,
      stream: (text) => this.#bus.toOpen(space.id, id, { type: "conversation.delta", id, part: "output", text }),
    };
    const { signal } = run.abort;
    const asked: CheckedCall = { id: call.id, name: tool.name, args: args.data };
    const { refuse } = await this.#hooks.beforeTool(space, conversation, asked, signal);
    if (signal.aborted) return;
    // Nothing was read or changed, as after a no of the person.
    if (refuse) return finish(tool.name, { ok: false, text: refuse.text, summary: "refused by a rule", detail: { notAllowed: true, byRule: true, ...(refuse.outside ? { addedOutside: true } : {}) } });
    const done = async (output: ToolOutput) => {
      const { add } = await this.#hooks.afterTool(space, conversation, asked, output, signal);
      await finish(tool.name, output, false, add);
    };
    try {
      await done(await tool.run(args.data as never, context));
    } catch (error) {
      if (signal.aborted) return;
      if (!(error instanceof UserError)) this.#log(`Tool ${tool.name}: ${error instanceof Error ? (error.stack ?? error.message) : String(error)}`);
      await done({ ok: false, text: error instanceof UserError ? error.message : `The tool failed: ${error instanceof Error ? error.message : String(error)}`, summary: "failed" });
    }
  }
  /** How many times in a row, before this one, the model made the identical call. */
  #repeats(space: UserSpace, id: string, call: { id: string; name: string; arguments: string }): number {
    let count = 0;
    for (const event of space.storeFor(id).path(id).toReversed()) {
      if (event.kind === "user") break;
      if (event.kind !== "assistant" || event.body.startedBy) continue;
      for (const other of event.body.toolCalls.toReversed()) {
        if (other.id === call.id) continue;
        if (other.name !== call.name || other.arguments !== call.arguments) return count;
        count++;
      }
    }
    return count;
  }

  /** Asks for the work that is under way in a conversation. A helper's question goes to whoever asked for the help. */
  async askFor(space: UserSpace, id: string, ask: Ask, signal: AbortSignal): Promise<Answer> {
    const run = this.#runs.get(id);
    if (!run) throw new Error("No work is under way there.");
    return this.#ask(space, run, ask, signal);
  }
  /** Asks about what the person does in a conversation themselves, whether or not a reply is under way. The signal takes the question back. */
  async askAside(space: UserSpace, id: string, ask: Ask, signal: AbortSignal): Promise<Answer> {
    space.conversation(id);
    signal.throwIfAborted();
    const request = { ...ask, id: newId(), conversationId: id } as PendingRequest;
    const pending: Run["pending"] = this.#aside.get(id) ?? new Map();
    this.#aside.set(id, pending);
    try {
      return await new Promise<Answer>((resolve, reject) => {
        signal.addEventListener("abort", () => { pending.delete(request.id); reject(new Error("Stopped.")); }, { once: true });
        pending.set(request.id, { request, resolve, reject });
        this.#sendPending(space, id);
      });
    } finally {
      pending.delete(request.id);
      if (pending.size === 0 && this.#aside.get(id) === pending) this.#aside.delete(id);
      this.#sendPending(space, id);
    }
  }
  #sendPending(space: UserSpace, id: string): void { this.#bus.toOpen(space.id, id, { type: "conversation.pending", id, pending: this.pendingOf(id) }); }
  #ask(space: UserSpace, run: Run, ask: Ask, signal?: AbortSignal): Promise<Answer> {
    if (run.ask) return run.ask(ask, signal);
    const id = run.conversationId;
    const said = run.abort.signal.aborted || signal?.aborted ? undefined : withoutPerson(ask, this.#hooks.unattended(space, space.conversation(id), ask));
    if (said) return Promise.resolve(said);
    const request = { ...ask, id: newId(), conversationId: id } as PendingRequest;
    const publish = (): boolean => {
      const pending = [...run.pending.values()].map((entry) => entry.request);
      this.#sendPending(space, id);
      return !run.abort.signal.aborted && this.#hooks.waiting(space, id, pending);
    };
    return new Promise<Answer>((resolve, reject) => {
      // Gone at once, so that a question which takes its place never stands beside it.
      const takeBack = () => { run.pending.delete(request.id); reject(new Error("Stopped.")); };
      if (run.abort.signal.aborted || signal?.aborted) return takeBack();
      signal?.addEventListener("abort", takeBack, { once: true });
      run.pending.set(request.id, { request, resolve, reject });
      this.#setActivity(space, run, "waiting");
      const told = publish();
      // Whoever puts a computer's question here knows whether its person sits there, and tells by that.
      if (!told && !isAsking(request)) this.notices.tell(space, { ...asked(request), conversationId: id, title: space.conversation(id).title });
    }).finally(() => {
      run.pending.delete(request.id);
      if (run.pending.size === 0) this.#setActivity(space, run, "running");
      publish();
    });
  }

  /** Every tool call needs a result before the history can be sent again. */
  closeOpenCalls(space: UserSpace, id: string, text: string): void {
    const next = nextStep(space.storeFor(id).path(id));
    if (next.step !== "tools") return;
    for (const call of next.calls) this.append(space, id, "tool", { callId: call.id, name: call.name, ok: false, text, summary: "did not run" });
  }

  /** A skill closed while the model worked, or on another branch, is still in its window: tell it here too. */
  #tellClosed(space: UserSpace, id: string): void {
    const store = space.storeFor(id);
    const current = this.#prefixOnPath(space, id);
    const path = store.path(id);
    // Nothing may come between a call and its result.
    if (!current || nextStep(path).step === "tools") return;
    const { skills } = store.get(id);
    for (const text of skillTexts(path, current.prefix.id, current.body, current.prefix.body.model.model)) {
      if (!text.closed && !skills.some((skill) => skill.name === text.name)) this.append(space, id, "notice", closedNotice(text.name));
    }
  }

  // The window

  #render(space: UserSpace, id: string): Rendered | undefined {
    return this.#rendered(space, id, space.storeFor(id).path(id));
  }
  #rendered(space: UserSpace, id: string, path: readonly ConversationEvent[]): Rendered | undefined {
    return render(path, (eventId) => space.storeFor(id).prefix(eventId), this.#contentOf(space), (event) => partsOf(space, event));
  }
  /** What the model would be sent if this beginning came next. */
  #renderedWith(space: UserSpace, id: string, { event, body }: Beginning): Rendered {
    const next: EventOf<"prefix"> = { id: "", conversationId: id, seq: 0, parentId: null, at: "", kind: "prefix", body: event };
    return render([...space.storeFor(id).path(id), next], () => body, this.#contentOf(space), (each) => partsOf(space, each)) as Rendered;
  }
  #contentOf(space: UserSpace): ContentOf { return (...asked) => this.#hooks.userContent(space, ...asked); }
  #prefixOnPath(space: UserSpace, id: string): { prefix: EventOf<"prefix">; body: PrefixBody } | undefined {
    const store = space.storeFor(id);
    const prefix = store.path(id).findLast((event) => event.kind === "prefix");
    return prefix?.kind === "prefix" ? { prefix, body: store.prefix(prefix.id) } : undefined;
  }

  /** `files`: those of the message that is about to be read. Absent when there is none. */
  async #ensurePrefix(space: UserSpace, id: string, firstMessage: string, files?: Attachment[]): Promise<void> {
    const current = this.#prefixOnPath(space, id);
    if (!current) return this.#newPrefix(space, id, "start", { firstMessage });
    // The beginning that the chosen model is about to get takes in everything that is compared here.
    if (files && space.conversation(id).nextModel) return;
    const model = this.#connections.inUse(space.id, current.prefix.body.model);
    if (model !== current.prefix.body.model) return this.#newPrefix(space, id, "model", { firstMessage, model });
    await this.#checkWindow(space, id);
    // What follows is only compared when the user speaks: that is when a re-prefix is allowed to happen.
    if (!files) return;
    if (await this.#swapped(space, id, current)) return this.#newPrefix(space, id, "model", { firstMessage, model, swapped: true });
    if (await this.#seesDifferently(space, id, current.body, files)) return this.#newPrefix(space, id, "vision", { firstMessage });
    if (this.#movedCommands(space, id, current.body) || await this.#gainsWeb(space, id, current) || await this.#gainsHelpers(space, id, current, firstMessage)) return this.#newPrefix(space, id, "tools", { firstMessage });
    if (!firstMessage) return;
    const conversation = space.conversation(id);
    const parts = await this.#hooks.prefixParts(space, conversation, firstMessage);
    if (instructionsHash(conversation, space.settings().instructions, parts) !== current.body.instructionsHash) return this.#newPrefix(space, id, "instructions", { firstMessage });
    if (windowSizes[conversation.window] !== current.body.askedWindow) return this.#newPrefix(space, id, "window", { firstMessage });
  }

  /** Whether the program has begun to answer with another model since the person's last message, and that one would be sent something else. */
  async #swapped(space: UserSpace, id: string, { prefix, body }: { prefix: EventOf<"prefix">; body: PrefixBody }): Promise<boolean> {
    const path = space.storeFor(id).path(id);
    const changed = otherNames(path);
    const since = path.slice(path.findLastIndex((event) => changed.has(event.id)) + 1);
    if (!changed.size) return false;
    // A later message was answered already, and with it this was decided. One that nothing has answered may have been written down without a look at it.
    const next = since.findIndex((event) => event.kind === "user");
    if (next >= 0 && since.slice(next).some((event) => event.kind === "assistant")) return false;
    // It is this model that could not make the calls.
    if (since.some((event) => event.kind === "prefix" && event.body.reason === "fallback")) return false;
    const model = await this.#modelOf(space, id).catch(() => undefined);
    if (!model) return false;
    const { protocol, describeCalls } = callsOf(model.info, this.#hooks.tools(space, space.conversation(id)));
    // Pictures were always sent before this was noted.
    return protocol !== prefix.body.protocol || describeCalls !== (body.describeCalls ?? false) || model.info.vision !== (body.vision ?? true) || model.resendReasoning !== body.resendReasoning;
  }

  /** Whether the person has moved the commands to or from another computer since this beginning. What the server itself changes about its own places rebuilds nothing. */
  #movedCommands(space: UserSpace, id: string, { commandsFrom }: PrefixBody): boolean {
    const now = placeOf(this.#hooks.commands(space, space.conversation(id)));
    return now !== commandsFrom && (isElsewhere(now) || isElsewhere(commandsFrom));
  }
  /** Whether the web was switched on in a conversation that began without it, and beginning anew would bring it. */
  async #gainsWeb(space: UserSpace, id: string, { prefix, body }: { prefix: EventOf<"prefix">; body: PrefixBody }): Promise<boolean> {
    if (!webOn(space, id) || prefix.body.protocol !== "tools" || !body.tools.length || offersWeb(body.tools)) return false;
    const conversation = space.conversation(id);
    if (!offersWeb(this.#hooks.tools(space, conversation).map((tool) => toolDefinition(tool, conversation)))) return false;
    return this.#makesCalls(space, id);
  }
  /** Whether the person asks for helpers in a chat that began before chats had any. */
  async #gainsHelpers(space: UserSpace, id: string, { prefix, body }: { prefix: EventOf<"prefix">; body: PrefixBody }, message: string): Promise<boolean> {
    if (!/^\s*\/swarm\s/.test(message) || prefix.body.protocol !== "tools" || !body.tools.length || body.tools.some((tool) => tool.function.name === "delegate")) return false;
    return this.#hooks.tools(space, space.conversation(id)).some((tool) => tool.name === "delegate") && this.#makesCalls(space, id);
  }
  /** A model that was found to make no calls would get no tools at all. */
  async #makesCalls(space: UserSpace, id: string): Promise<boolean> {
    const model = await this.#modelOf(space, id).catch(() => undefined);
    return model !== undefined && model.info.tools !== false;
  }

  /** Whether the setting for pictures is another than the beginning was built with, and there is one that it matters for. */
  async #seesDifferently(space: UserSpace, id: string, body: PrefixBody, files: Attachment[]): Promise<boolean> {
    // Pictures were always sent before this was noted.
    const model = await this.#modelOf(space, id).catch(() => undefined);
    if (!model || model.info.vision === (body.vision ?? true)) return false;
    const path = space.storeFor(id).path(id);
    const leftOut = leftOutOf(path);
    // A model that is said to see now can look at what it was only told of before. One that is said not to see must not be sent what it was shown.
    if (path.map(toModelOf).some((ids) => ids && (model.info.vision || ids.some((each) => !leftOut.has(each))))) return true;
    return [...files, ...path.flatMap((event) => (event.kind === "user" ? event.body.attachments : []))].some((file) => isShown(file) && !leftOut.has(file.id));
  }

  /**
   * Before a request: the model that the person chose takes over, if there is one. It gets one beginning, with the history or, when that is too long for it, with
   * a summary by the model that has answered so far. Nothing is sent to it before that one has ended.
   */
  async #changeOver(space: UserSpace, run: Run): Promise<void> {
    const id = run.conversationId;
    const { signal } = run.abort;
    // Once more when the person chooses another one or takes it back meanwhile.
    for (;;) {
      const { model, nextModel: next } = space.conversation(id);
      const current = this.modelInUse(space, id);
      if (!next || !current) return;
      if (sameModel(current, next)) return this.#nameModels(space, id, { model, nextModel: null });
      const beginning = await this.#beginning(space, id, "model", { model: next });
      signal.throwIfAborted();
      const { used, due } = this.#measured(space, id, this.#renderedWith(space, id, beginning), beginning.body.window);
      const { automatic } = this.contextUse(space, id);
      if (!automatic && used > beginning.body.window * noRoom) throw new UserError("unavailable", tooLongFor(next.model));
      if (automatic && due && await this.#answers(space, current, signal)) {
        try {
          if (await this.#compact(space, run, undefined, undefined, beginning)) return;
          continue;
        } catch (error) {
          // The new one makes room by itself, as far as it can read the chat.
          if (signal.aborted || error instanceof DatabaseError) throw error;
        }
      }
      signal.throwIfAborted();
      if (this.#begin(space, id, beginning, next)) return;
    }
  }
  /** Whether the model that answers now can be reached. A stop does not wait for the answer. */
  async #answers(space: UserSpace, model: ModelRef, signal: AbortSignal): Promise<boolean> {
    const stopped = Promise.withResolvers<boolean>();
    const stop = () => stopped.resolve(false);
    signal.addEventListener("abort", stop, { once: true });
    try {
      const answers = await Promise.race([this.#connections.answers(space.id, model), stopped.promise]);
      signal.throwIfAborted();
      return answers;
    } finally { signal.removeEventListener("abort", stop); }
  }

  async #newPrefix(space: UserSpace, id: string, reason: EventOf<"prefix">["body"]["reason"], options: BeginningOptions): Promise<void> {
    this.#begin(space, id, await this.#beginning(space, id, reason, options));
  }
  /**
   * Writes a beginning down, together with the model it is for, all or nothing. Only then is anybody told. `chosen`: the choice it was made for. When that was
   * changed meanwhile nothing is written, and the answer is false.
   */
  #begin(space: UserSpace, id: string, { event: made, body }: Beginning, chosen?: ModelRef): boolean {
    const store = space.storeFor(id);
    const before = this.#modelsOf(space, id);
    if (chosen && !(before.nextModel && sameModel(before.nextModel, chosen))) return false;
    const current = this.modelInUse(space, id);
    const after: Models = { model: made.model, nextModel: before.nextModel && !sameModel(before.nextModel, made.model) ? before.nextModel : null };
    const changed = !isDeepStrictEqual(before, after);
    const event = store.db.transaction(() => {
      const written = store.append(id, "prefix", made, body);
      if (changed) store.update(id, after);
      return written;
    });
    this.#tell(space, id, event);
    if (changed) { this.#reached.delete(id); this.announce(space, id); }
    // What a page shows beside the message box is the model that the window belongs to.
    if (current && (changed || !sameModel(current, made.model))) this.sendContext(space, id);
    return true;
  }
  async #beginning(space: UserSpace, id: string, reason: EventOf<"prefix">["body"]["reason"], options: BeginningOptions): Promise<Beginning> {
    const store = space.storeFor(id);
    const conversation = space.conversation(id);
    const current = this.#prefixOnPath(space, id);
    const model = await this.#connections.resolve(space.id, options.model ?? current?.prefix.body.model ?? conversation.nextModel ?? conversation.model);
    const { ref } = model;
    const available = await this.#connections.learnContextSize(space.id, model);
    const window = windowOf(windowSizes[conversation.window], { size: available, maximum: this.#connections.lengthOf(space.id, ref)?.maximum });
    if (window < smallestWindow) throw new UserError("unavailable", tooSmall(ref.model, window));
    const topic = options.firstMessage || store.path(id).filter((event) => event.kind === "user").map((event) => event.body.text).at(-1) || "";
    const tools = this.#hooks.tools(space, conversation);
    // A new model is judged afresh.
    const judged = callsOf(model.info, tools).protocol;
    const protocol = options.protocol ?? (judged === "shell" || options.model ? judged : (current?.prefix.body.protocol ?? "tools"));
    const userInstructions = space.settings().instructions;
    const body = buildPrefix({
      space, conversation, firstMessage: topic, model, window, userInstructions, outsideInstructions: isOutsideText(space.db, userInstructions), tools: model.info.tools === false ? [] : tools, protocol, commands: this.#hooks.commands(space, conversation),
      parts: await this.#hooks.prefixParts(space, conversation, topic), background: await this.#hooks.background(space, conversation, topic, reason === "compaction", window),
    });
    const keepsHistory = current && reason !== "compaction";
    if (keepsHistory) body.since = current.body.since ?? current.prefix.id;
    const carries = keepsHistory ? current.body.carries : options.carries;
    if (carries?.length) body.carries = carries;
    const event: EventOf<"prefix">["body"] = {
      reason, model: ref, protocol, tokens: body.parts.reduce((sum, part) => sum + part.tokens, 0),
      summary: options.summary ?? (keepsHistory ? current.prefix.body.summary : ""),
      ...(current && (options.swapped || !sameModel(current.prefix.body.model, ref)) ? { from: current.prefix.body.model } : {}),
    };
    if (reason === "compaction") event.room = { before: this.contextUse(space, id).used, after: messageTokens(this.#renderedWith(space, id, { event, body }).messages, body.tools, ref.model) };
    return { event, body };
  }

  /** How much of a window a request takes: `fixed` for its beginning, and the rest for the conversation. `due`: it is over the person's level, and a summary would win enough. */
  #measured(space: UserSpace, id: string, rendered: Rendered, window: number): { used: number; fixed: number; due: boolean } {
    const { body, messages, prefix } = rendered;
    const { model } = prefix.body.model;
    const used = messageTokens(messages, body.tools, model);
    const fixed = Math.min(used, tokensFor(body.system.length + body.background.length + characters([], body.tools), model));
    // Another compaction would leave the last summary and the message being answered about as long as they are.
    const { carried } = this.#underWay(space, id, window, rendered);
    const leftOut = leftOutOf(space.storeFor(id).path(id), prefix.body.model);
    const stays = tokensFor(prefix.body.summary.length, model) + messageTokens(carried.map((event) => ({ role: "user", content: this.#hooks.userContent(space, event, body.vision, leftOut) })), [], model);
    const won = used - fixed - stays;
    return { used, fixed, due: used > window * space.settings().compaction.at && won > window * (used > window * noRoom ? worthAtTheEnd : worthSummarising) };
  }
  /** What is known beforehand of a change to the chosen model: what it would read, by the beginning and the history there are now. */
  #nextUse(space: UserSpace, id: string, { prefix, body }: Rendered, automatic: boolean): ContextUse["next"] {
    const conversation = space.conversation(id);
    const { nextModel: next } = conversation;
    if (!next || sameModel(next, prefix.body.model)) return undefined;
    const info = this.#infoOf(space, next);
    const known = this.#connections.lengthOf(space.id, next);
    const window = windowOf(windowSizes[conversation.window], known);
    const { protocol, describeCalls } = info ? callsOf(info, this.#hooks.tools(space, conversation)) : { protocol: "tools" as const, describeCalls: false };
    const { describeCalls: _described, ...others } = body;
    const as = (vision: boolean) => this.#renderedWith(space, id, {
      event: { ...prefix.body, model: next, protocol },
      body: { ...others, since: body.since ?? prefix.id, vision, resendReasoning: info?.reasoning ?? false, tools: protocol === "shell" || info?.tools === false ? [] : body.tools, ...(describeCalls ? { describeCalls } : {}) },
    });
    const sees = info?.vision ?? false;
    const { used, due } = this.#measured(space, id, as(sees), window);
    const reached = this.#reached.get(id);
    const away = reached?.answers === false && sameModel(reached.to, next) && sameModel(reached.from, prefix.body.model);
    const summary = !automatic ? (used > window * noRoom ? "blocked" : "none") : !due ? "none" : away ? "new" : "old";
    return { model: next, used, window, assumed: known?.size === undefined, summary, pictures: sees ? 0 : filesIn(as(true)).length };
  }

  contextUse(space: UserSpace, id: string): ContextUse {
    const rendered = this.#render(space, id);
    const run = this.#runs.get(id);
    const { automatic, at } = space.settings().compaction;
    // Nobody watches a job or a helper, so they always make room for themselves.
    const rest = (window: number) => ({ window, trimAt: window * trimAt(at), compactAt: window * at, automatic: automatic || run?.level === priority.job || run?.ask !== undefined, compacting: run?.compacting === true });
    if (!rendered) {
      const { window, model } = space.conversation(id);
      const known = this.#connections.lengthOf(space.id, model);
      return { ...rest(windowOf(windowSizes[window], known)), used: 0, parts: [], due: false, assumed: known?.size === undefined, model };
    }
    const { prefix } = rendered;
    const common = rest(this.#windowNow(space, rendered));
    const { used, fixed, due } = this.#measured(space, id, rendered, common.window);
    // The parts were measured when the prefix was built, often before the model's own count was known, so they are brought to today's measure.
    const measured = rendered.body.parts.reduce((sum, part) => sum + part.tokens, 0);
    const body = { ...rendered.body, parts: rendered.body.parts.map((part) => ({ name: part.name, tokens: Math.round((part.tokens * fixed) / Math.max(1, measured)) })) };
    const conversation = Math.max(0, used - fixed);
    const next = this.#nextUse(space, id, rendered, common.automatic);
    const texts = skillTexts(space.storeFor(id).path(id), prefix.id, body, prefix.body.model.model);
    const missing = space.conversation(id).skills.filter((skill) => !texts.some((text) => text.name === skill.name));
    const skills = [...texts, ...missing.map((skill) => ({ name: skill.name, tokens: 0 }))].map(({ name, tokens }) => ({ name, tokens }));
    // Carried skills share one line, because one that was closed since must not look as if it were in use.
    const carried = body.parts.filter((part) => part.name.startsWith(skillPart)).reduce((sum, part) => sum + part.tokens, 0);
    const parts = [...body.parts.filter((part) => !part.name.startsWith(skillPart)), ...(carried ? [{ name: "Skills", tokens: carried }] : [])];
    return { ...common, used, skills, parts: [...parts, { name: "Conversation", tokens: conversation }], due: common.automatic && due, assumed: this.#connections.lengthOf(space.id, prefix.body.model)?.size === undefined, model: prefix.body.model, ...(next ? { next } : {}) };
  }
  /**
   * The user messages that are being answered, until the answer is complete: more than one when some were sent meanwhile.
   * `carried` are those that stay word for word across a compaction: the newest always, earlier ones while they leave room to work.
   */
  #underWay(space: UserSpace, id: string, window: number, { prefix, body }: { prefix: EventOf<"prefix">; body: PrefixBody }): { carried: EventOf<"user">[]; begun: boolean } {
    const path = space.storeFor(id).path(id);
    if (nextStep(path).step === "done") return { carried: [], begun: false };
    const since = path.slice(path.findLastIndex((event) => event.kind === "assistant" && event.body.finish !== "tools") + 1);
    const messages = since.filter((event) => event.kind === "user");
    // A failed reply that is picked up again: the message stands before its marker.
    const latest = messages.at(-1) ?? path.findLast((event) => event.kind === "user");
    if (!latest) return { carried: [], begun: false };
    const leftOut = leftOutOf(path, prefix.body.model);
    const size = (event: EventOf<"user">) => messageTokens([{ role: "user", content: this.#hooks.userContent(space, event, body.vision, leftOut) }], [], prefix.body.model.model);
    const carried = [latest];
    let left = window * mostCarried - size(latest);
    for (const event of messages.slice(0, -1).reverse()) { left -= size(event); if (left < 0) break; carried.unshift(event); }
    const first = path.indexOf(messages[0] ?? latest);
    return { carried, begun: path.slice(first + 1).some((event) => event.kind === "assistant" || event.kind === "tool") };
  }
  sendContext(space: UserSpace, id: string): void { this.#bus.toOpen(space.id, id, { type: "conversation.context", id, context: this.contextUse(space, id) }); }
  /** After a change of the person's settings, so that what they have open shows it at once. */
  sendOpenContexts(space: UserSpace): void {
    for (const id of this.#bus.openFor(space.id)) {
      try { this.sendContext(space, id); } catch (error) { if (!(error instanceof UserError)) throw error; /* deleted while a browser still had it open */ }
    }
  }

  async #makeRoom(space: UserSpace, run: Run): Promise<void> {
    const id = run.conversationId;
    let use = this.contextUse(space, id);
    if (use.window < smallestWindow) throw new UserError("unavailable", tooSmall(this.modelInUse(space, id)?.model ?? "", use.window));
    if (use.used > use.trimAt) {
      const path = space.storeFor(id).path(id);
      const already = new Set(path.flatMap((event) => (event.kind === "trim" ? event.body.collapsed : [])));
      const results = path.filter((event) => event.kind === "tool" && !already.has(event.id) && !(event.body.detail as { keep?: boolean } | undefined)?.keep) as EventOf<"tool">[];
      const collapse = results.slice(0, -keepRecentResults);
      const leftOut = leftOutOf(path);
      const sees = this.#prefixOnPath(space, id)?.body.vision === true;
      const pictures = (event: EventOf<"tool">) => (sees ? partsOf(space, event) : []).reduce((sum, picture) => sum + (leftOut.has(picture.id) ? 0 : pictureTokens(picture.width, picture.height)), 0);
      const saved = collapse.reduce((sum, event) => sum + estimateTokens(event.body.text) + pictures(event), 0);
      // Each trim breaks the cache once, so it must be worth it.
      if (saved > use.window * 0.1) {
        this.append(space, id, "trim", { collapsed: collapse.map((event) => event.id) });
        use = this.contextUse(space, id);
      }
    }
    if (!use.automatic) {
      if (use.used > use.window * noRoom) throw new UserError("unavailable", windowFull);
      return;
    }
    if (use.due) await this.#compact(space, run);
  }

  /** The main model writes the summary, because the history is already in its cache. */
  async #writeSummary(space: UserSpace, run: Run, keep?: string, limit?: number): Promise<string> {
    const id = run.conversationId;
    const request = summaryRequestFor(keep);
    const summary = await this.#whenFree(space, run, (model) => this.#withoutRefused(space, id, async (rendered, taken) => {
      // The window may have become smaller than the conversation, and some programs then drop its start without a word.
      let room = Math.floor(Math.min(this.#windowNow(space, rendered), limit ?? Number.POSITIVE_INFINITY) * noRoom);
      for (let tried = 1; ; tried++) {
        const { messages, tokens, cut } = summaryMessages(rendered.messages, request, rendered.body.tools, model.ref.model, room);
        try {
          const reply = await completeChat(model.endpoint, {
            messages: await loadPictures(messages), tools: rendered.body.tools, sampling: rendered.body.sampling, maxTokens: Math.min(3000, Math.max(1024, room - tokens)), signal: run.abort.signal, ...(model.info.reasoning === false ? {} : { reasoning: "off" as const }),
          });
          taken();
          const text = reply.message.content.trim();
          return cut && text ? `(The oldest messages could not be read.)\n${text}` : text;
        } catch (error) {
          if (!(error instanceof ModelError) || error.code !== "overflow" || tried === summaryTries) throw error;
          // The estimate or the known length was wrong. The stated limit is tried first, then half as much each time.
          const stated = Math.floor((error.limit ?? Number.POSITIVE_INFINITY) * noRoom);
          room = stated < room ? stated : Math.floor(Math.min(room, tokens) / 2);
        }
      }
    }));
    if (!summary) throw new UserError("unavailable", "The model did not produce a summary, so the conversation cannot continue. Start a new one, or retry.");
    return summary;
  }
  /** `chosen`: the beginning of the model that takes over with the summary. False when the person chose otherwise meanwhile, and then nothing has changed. */
  async #compact(space: UserSpace, run: Run, keep?: string, limit?: number, chosen?: Beginning): Promise<boolean> {
    const id = run.conversationId;
    if (!this.#prefixOnPath(space, id)) return false;
    run.compacting = true;
    this.sendContext(space, id);
    try { return await this.#replaceWithSummary(space, run, keep, limit, chosen); } finally {
      run.compacting = false;
      // Said before the reply begins. After a failure the end of the run says it.
      if (!run.abort.signal.aborted) this.sendContext(space, id);
    }
  }
  async #replaceWithSummary(space: UserSpace, run: Run, keep: string | undefined, limit: number | undefined, chosen: Beginning | undefined): Promise<boolean> {
    const id = run.conversationId;
    const store = space.storeFor(id);
    const before = space.conversation(id).skills;
    const start = store.head(id);
    const summary = await this.#writeSummary(space, run, keep, limit);
    // Straight after the user's message there is no work to go on with yet: the message alone says what comes next.
    // What stays word for word has to fit the window of the model that goes on.
    const { carried, begun } = chosen ? this.#underWay(space, id, chosen.body.window, this.#renderedWith(space, id, chosen)) : this.#underWay(space, id, this.contextUse(space, id).window, this.#render(space, id) as Rendered);
    const next = chosen?.event.model;
    const beginning = await this.#beginning(space, id, "compaction", { summary: afterSummary(summary, begun ? carried.length : 0), carries: carried.map((event) => event.id), ...(next ? { model: next } : {}) });
    if (next) run.abort.signal.throwIfAborted();
    if (!this.#begin(space, id, beginning, next)) return false;
    // What the model was to be told meanwhile, such as a new permission mode, is in neither the request for the summary nor the new prefix.
    // That a picture was refused was in the request, and its message says that it was not shown.
    const path = store.path(id);
    for (const event of path.slice(path.findIndex((entry) => entry.id === start) + 1)) if (event.kind === "notice" && event.body.label !== pictureRefused && !isOnlyShown(event.body)) this.append(space, id, "notice", event.body);
    // The message goes along word for word, but what stood beside it does not.
    if (carried.length && wasSpoken(path)) this.append(space, id, "notice", spokenNotice);
    // A skill closed while the summary was written is not carried on, but the summary may still speak of it.
    const { skills } = space.conversation(id);
    for (const skill of before) if (!skills.some((entry) => entry.name === skill.name)) this.append(space, id, "notice", closedNotice(skill.name));
    return true;
  }
}

import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { ContextUse, Conversation, ConversationEvent, ConversationView, ModelRef, PendingRequest } from "@newharness/protocol";
import { checkToolCall, completeChat, type ContentPart, looksLikeUnparsedCall, ModelError, streamChat } from "@newharness/runtime";
import { notFound, UserError } from "../errors.ts";
import { type Connections, type ResolvedModel, windowSizes } from "../models/connections.ts";
import { ModelQueue, type Priority, priority } from "../models/queue.ts";
import { DatabaseError } from "../storage/database.ts";
import { newId } from "../storage/ids.ts";
import { type Answer, type Ask, type Tool, type ToolContext, toolDefinition, type ToolOutput } from "../tools/tool.ts";
import type { Bus } from "../users/bus.ts";
import type { PromptStates } from "../models/prompt-states.ts";
import type { UserSpace } from "../users/space.ts";
import { afterSummary, summaryRequestFor } from "./instructions.ts";
import { buildPrefix, instructionsHash, type PrefixPart } from "./prefix.ts";
import { nextStep, render, type Rendered, shellCommand } from "./render.ts";
import type { EventKind, EventOf, PrefixBody, StoredConversation } from "./store.ts";
import { capText, characters, estimateTokens, learnRatio, tokensFor } from "./tokens.ts";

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

const windowFull = "This conversation fills the model's window, and auto-compact is off in your settings. Compact it, then send your message again.";

type Run = {
  userId: string; conversationId: string; abort: AbortController; activity: "queued" | "running" | "waiting"; level: Priority;
  partial: { text: string; reasoning: string; tool: string } | null;
  pending: Map<string, { request: PendingRequest; resolve: (answer: Answer) => void; reject: (error: Error) => void }>;
  finished: Promise<void>;
  compacting?: boolean;
  /** The connection to the database was lost on the way, so the work is unfinished rather than failed. */
  cut?: boolean;
  /** A helper's questions go to whoever asked for the help. */
  ask?: ((request: Ask) => Promise<Answer>) | undefined;
};

/** What the rest of the core adds to a conversation. Later milestones plug in here. */
export type EngineHooks = {
  tools: (space: UserSpace, conversation: StoredConversation) => Tool[];
  /** Parts of the frozen prefix after the instructions. */
  prefixParts: (space: UserSpace, conversation: StoredConversation, firstMessage: string) => Promise<PrefixPart[]>;
  background: (space: UserSpace, conversation: StoredConversation, firstMessage: string, compacting: boolean) => Promise<PrefixPart[]>;
  /** Messages to add once a round of tool calls is done, such as a skill that fits the files touched. */
  afterTools: (space: UserSpace, conversation: StoredConversation, calls: { name: string; arguments: string }[]) => Promise<EventOf<"notice">["body"][]>;
  suggestedSkills: (space: UserSpace, conversation: StoredConversation) => string[];
  /** Saves the whole of a long result where the model can read it, and returns the path it sees. */
  spill: (space: UserSpace, conversation: StoredConversation, name: string, text: string) => Promise<string>;
  userContent: (space: UserSpace, event: EventOf<"user">) => string | ContentPart[];
  /** Facts about a finished reply: the sources it names, and whether it drew on a memory. */
  describeReply: (space: UserSpace, conversation: StoredConversation, reply: { text: string; background: string; path: ConversationEvent[] }) => { usedMemory?: boolean; sources?: string[] };
  /** The task list and background commands of agent work, and the job it belongs to. */
  work: (space: UserSpace, conversation: StoredConversation) => Pick<ConversationView, "todo" | "background" | "jobId">;
  turnLimit: (space: UserSpace, conversation: StoredConversation) => number;
  /** Everything recorded, and what a conversation waits for: jobs keep their own log from this. */
  recorded: (space: UserSpace, conversationId: string, event: ConversationEvent) => void;
  /** Returns true when it has told the person itself. */
  waiting: (space: UserSpace, conversationId: string, pending: PendingRequest[]) => boolean;
  /** Why an agent may not go on now, such as a full disk; nothing when it may. */
  heldBack: (space: UserSpace, conversation: StoredConversation) => Promise<string | undefined>;
  chatLimit: () => number;
  promptStates?: PromptStates;
  /** After a user message is recorded and before the model answers: agent work is snapshotted here. */
  beforeTurn: (space: UserSpace, conversation: StoredConversation, event: EventOf<"user">) => Promise<void>;
  /** After the conversation comes to rest. */
  settled: (space: UserSpace, conversation: StoredConversation, model: ResolvedModel | undefined) => void;
};
export const defaultHooks: EngineHooks = {
  tools: () => [], prefixParts: async () => [], background: async () => [], userContent: (_space, event) => event.body.text,
  afterTools: async () => [], suggestedSkills: () => [],
  spill: async (space, conversation, name, text) => {
    const folder = join(space.conversationFolder(conversation.id), "spill");
    mkdirSync(folder, { recursive: true });
    writeFileSync(join(folder, `${name}.txt`), text);
    return join(folder, `${name}.txt`);
  },
  describeReply: () => ({}), work: () => ({ todo: [], background: [], jobId: null }), turnLimit: () => 40, recorded: () => {}, waiting: () => false, heldBack: async () => undefined, chatLimit: () => 3, beforeTurn: async () => {}, settled: () => {},
};

/** Runs conversations: one loop per conversation, driven only by what its history says comes next. */
export class Engine {
  readonly #bus: Bus;
  readonly #connections: Connections;
  readonly #hooks: EngineHooks;
  readonly #log: (line: string) => void;
  readonly #seed: number | undefined;
  readonly #runs = new Map<string, Run>();
  /** People whose account is being deleted. */
  readonly #barred = new Set<string>();
  readonly #cut = new Set<string>();
  readonly #queues = new Map<string, ModelQueue>();

  constructor(options: { bus: Bus; connections: Connections; hooks: Partial<EngineHooks>; log: (line: string) => void; seed?: number | undefined }) {
    this.#bus = options.bus;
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
  isRunning(conversationId: string): boolean { return this.#runs.has(conversationId); }
  withActivity(conversation: StoredConversation): Conversation { return { ...conversation, activity: this.#runs.get(conversation.id)?.activity ?? "idle" }; }

  announce(space: UserSpace, id: string): void {
    if (space.conversation(id).parentId) return;
    this.#bus.toUser(space.id, { type: "conversation.changed", conversation: this.withActivity(space.conversation(id)) });
  }
  append<K extends EventKind>(space: UserSpace, id: string, kind: K, body: EventOf<K>["body"], prefix?: PrefixBody): EventOf<K> {
    const event = space.storeFor(id).append(id, kind, body, prefix);
    this.#bus.toOpen(space.id, id, { type: "conversation.event", event: event as ConversationEvent, head: event.id });
    this.#hooks.recorded(space, id, event as ConversationEvent);
    return event;
  }
  #setActivity(space: UserSpace, run: Run, activity: Run["activity"]): void {
    if (run.activity === activity) return;
    run.activity = activity;
    this.announce(space, run.conversationId);
  }

  // Requests from the interface

  view(space: UserSpace, id: string, afterSeq?: number): ConversationView {
    const store = space.storeFor(id);
    const run = this.#runs.get(id);
    return {
      conversation: this.withActivity(store.get(id)), events: store.events(id, afterSeq), head: store.head(id),
      pending: run ? [...run.pending.values()].map((entry) => entry.request) : [], partial: run?.partial ?? null, context: this.contextUse(space, id),
      suggestedSkills: this.#hooks.suggestedSkills(space, store.get(id)), ...this.#hooks.work(space, store.get(id)),
    };
  }

  #refuseIfBusy(space: UserSpace, id: string, level: Priority): void {
    space.conversation(id);
    if (this.#runs.has(id)) throw new UserError("conflict", "This conversation is still working. Stop it or wait for it to finish.");
    const open = [...this.#runs.values()].filter((run) => run.userId === space.id && run.level === priority.interactive && !run.ask).length;
    if (level === priority.interactive && open >= this.#hooks.chatLimit()) throw new UserError("unavailable", `You already have ${open} conversations working. Wait for one to finish.`);
  }

  async send(space: UserSpace, id: string, body: EventOf<"user">["body"], options: { parentId?: string | null; level?: Priority; notices?: EventOf<"notice">["body"][]; ask?: (request: Ask) => Promise<Answer> } = {}): Promise<{ event: EventOf<"user">; finished: Promise<void> }> {
    const level = options.level ?? priority.interactive;
    this.#refuseIfBusy(space, id, options.ask ? priority.job : level);
    const store = space.storeFor(id);
    // Claim the conversation before the first await, so two quick messages cannot both start.
    const run = this.#claim(space, id, level);
    run.ask = options.ask;
    try {
      if (options.parentId !== undefined) store.setHead(id, options.parentId);
      this.closeOpenCalls(space, id, "Not run: the conversation moved on.");
      await this.#ensurePrefix(space, id, body.text);
      const window = this.#prefixOnPath(space, id)?.body.window ?? windowSizes.chat;
      const size = estimateTokens(body.text);
      if (size > window * 0.6) throw new UserError("invalid", `That message is about ${size} tokens, too long for this model's window of ${window}. Attach it as a file or split it.`);
      const event = this.append(space, id, "user", body);
      for (const notice of options.notices ?? []) this.append(space, id, "notice", notice);
      await this.#hooks.beforeTurn(space, store.get(id), event);
      this.#start(space, run);
      return { event, finished: run.finished };
    } catch (error) {
      this.#runs.delete(id);
      this.announce(space, id);
      throw error;
    }
  }

  /** Continues from any event, as a new branch; with a model, under a new prefix. */
  async regenerate(space: UserSpace, id: string, eventId: string, model?: ModelRef): Promise<void> {
    this.#refuseIfBusy(space, id, priority.interactive);
    const store = space.storeFor(id);
    const before = store.head(id);
    const run = this.#claim(space, id, priority.interactive);
    try {
      store.setHead(id, eventId);
      if (model) await this.#newPrefix(space, id, "model", { model });
      this.#bus.toOpen(space.id, id, { type: "conversation.head", id, head: store.head(id) });
      this.#start(space, run);
    } catch (error) {
      // First of all, or the conversation would stay busy if the database is what failed.
      this.#runs.delete(id);
      try { store.setHead(id, before); this.announce(space, id); } catch (second) { this.#log(`Conversation ${id}: ${String(second)}`); }
      throw error;
    }
  }

  /** Whether a job's last run ended because the database went away. Asked once. */
  wasCut(id: string): boolean { return this.#cut.delete(id); }
  levelOf(id: string): Priority { return this.#runs.get(id)?.level ?? priority.interactive; }
  modelInUse(space: UserSpace, id: string): ModelRef | undefined { return this.#prefixOnPath(space, id)?.prefix.body.model; }

  /** A summary of a whole conversation, for carrying it on elsewhere. Changes nothing in it. */
  async summarise(space: UserSpace, id: string): Promise<string> {
    this.#refuseIfBusy(space, id, priority.interactive);
    if (!this.#prefixOnPath(space, id)) return "";
    const run = this.#claim(space, id, priority.interactive);
    run.finished = Promise.resolve();
    try { return await this.#writeSummary(space, run); } finally { this.#runs.delete(id); this.announce(space, id); }
  }

  /** Picks up work that a restart cut short. */
  resume(space: UserSpace, id: string, level: Priority): Promise<void> {
    this.#refuseIfBusy(space, id, level);
    const run = this.#claim(space, id, level);
    this.#start(space, run);
    return run.finished;
  }
  needsWork(space: UserSpace, id: string): boolean { return nextStep(space.storeFor(id).path(id)).step !== "done"; }

  selectBranch(space: UserSpace, id: string, eventId: string): string {
    if (this.#runs.has(id)) throw new UserError("conflict", "Stop the reply before switching branches.");
    const store = space.storeFor(id);
    const head = store.tipBelow(id, eventId);
    store.setHead(id, head);
    this.#bus.toOpen(space.id, id, { type: "conversation.head", id, head });
    this.#sendContext(space, id);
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
  async stopAll(userId?: string): Promise<void> {
    await Promise.all([...this.#runs.values()].filter((run) => !userId || run.userId === userId).map((run) => this.stop(run.conversationId)));
  }

  answer(space: UserSpace, id: string, requestId: string, answer: Answer): void {
    space.conversation(id);
    const entry = this.#runs.get(id)?.pending.get(requestId);
    if (!entry) throw new UserError("not-found", "That question was already answered or is no longer needed.");
    if (entry.request.kind !== answer.kind) throw new UserError("invalid", "That answer does not fit the question.");
    entry.resolve(answer);
  }
  pendingRequest(id: string, requestId: string): PendingRequest | undefined { return this.#runs.get(id)?.pending.get(requestId)?.request; }

  async compactNow(space: UserSpace, id: string, keep?: string): Promise<void> {
    this.#refuseIfBusy(space, id, priority.interactive);
    if (!this.#prefixOnPath(space, id)) throw new UserError("invalid", "There is nothing to compact yet.");
    const run = this.#claim(space, id, priority.interactive);
    run.finished = this.#compact(space, run, keep).finally(() => { this.#runs.delete(id); this.announce(space, id); this.#sendContext(space, id); });
    await run.finished;
  }

  // The loop

  #claim(space: UserSpace, id: string, level: Priority): Run {
    if (this.#barred.has(space.id)) throw notFound("account");
    const run: Run = { userId: space.id, conversationId: id, abort: new AbortController(), activity: "running", level, partial: null, pending: new Map(), finished: Promise.resolve() };
    this.#runs.set(id, run);
    try { this.announce(space, id); } catch (error) { this.#runs.delete(id); throw error; }
    return run;
  }
  #start(space: UserSpace, run: Run): void {
    run.finished = this.#drive(space, run).catch((error: unknown) => {
      if (error instanceof DatabaseError && error.code === "unreachable") run.cut = true;
      this.#log(`Conversation ${run.conversationId}: ${error instanceof Error ? (error.stack ?? error.message) : String(error)}`);
      this.#fail(space, run, "Something went wrong inside the server. The administrator can see the details in the log.");
    }).catch((error: unknown) => { this.#log(`Conversation ${run.conversationId}: ${String(error)}`); }).then(() => {
      if (run.cut && run.level === priority.job) this.#cut.add(run.conversationId);
      // The run is over whatever happens below, or the conversation would stay busy for good.
      this.#runs.delete(run.conversationId);
      try {
        if (run.abort.signal.aborted) this.closeOpenCalls(space, run.conversationId, "Stopped by the user before it finished.");
        this.announce(space, run.conversationId);
        this.#sendContext(space, run.conversationId);
      } catch (error) { this.#log(`Conversation ${run.conversationId}: ${String(error)}`); }
      if (run.ask) return;
      void this.#modelOf(space, run.conversationId).catch(() => undefined).then((model) => this.#hooks.settled(space, space.conversation(run.conversationId), model)).catch(() => undefined);
    });
  }
  #fail(space: UserSpace, run: Run, problem: string, finish: "failed" | "stopped" = "failed"): void {
    const partial = run.partial;
    run.partial = null;
    this.append(space, run.conversationId, "assistant", {
      text: partial?.text ?? "", reasoning: partial?.reasoning ?? "", toolCalls: [], model: this.#prefixOnPath(space, run.conversationId)?.prefix.body.model.model ?? "", finish, ...(problem ? { problem } : {}),
    });
    this.#bus.toOpen(space.id, run.conversationId, { type: "conversation.partial-cleared", id: run.conversationId });
  }

  async #drive(space: UserSpace, run: Run): Promise<void> {
    const id = run.conversationId;
    const store = space.storeFor(id);
    const { signal } = run.abort;
    let overflowed = false;
    for (let turn = 0; ; ) {
      if (signal.aborted) return;
      const path = store.path(id);
      const next = nextStep(path);
      if (next.step === "done") return;
      if (next.step === "tools") {
        for (const call of next.calls) {
          if (signal.aborted) return;
          await this.#runTool(space, run, call);
        }
        if (signal.aborted) return;
        for (const notice of await this.#hooks.afterTools(space, store.get(id), next.calls)) this.append(space, id, "notice", notice);
        if (this.#recentFailures(space, id) >= failuresAllowed && !(await this.#fallBack(space, id))) {
          return this.#fail(space, run, "The model could not make a valid tool call after three attempts. Try again, or choose a model that passed the tool test.");
        }
        continue;
      }
      const limit = this.#hooks.turnLimit(space, store.get(id));
      if (turn++ >= limit) return this.#fail(space, run, `Paused after ${limit} turns. Send a message to let it continue.`, "stopped");
      const held = await this.#hooks.heldBack(space, store.get(id));
      if (held) return this.#fail(space, run, held, "stopped");
      try {
        await this.#ensurePrefix(space, id, "");
        await this.#makeRoom(space, run);
        const reply = await this.#reply(space, run);
        overflowed = false;
        if (reply.toolCalls.length === 0 && looksLikeUnparsedCall(reply.text)) {
          this.append(space, id, "notice", { label: "correction", text: "Your last reply contained a tool call written as text, so nothing ran. Make the call with the tool interface, or answer without tools." });
          if (this.#recentFailures(space, id) >= failuresAllowed && !(await this.#fallBack(space, id))) {
            return this.#fail(space, run, "The model keeps writing tool calls as plain text, which this backend does not recognise. Choose a model that passed the tool test.");
          }
        }
      } catch (error) {
        if (signal.aborted) return this.#fail(space, run, "", "stopped");
        if (error instanceof ModelError && error.code === "overflow" && !overflowed && this.contextUse(space, id).automatic) {
          overflowed = true;
          run.partial = null;
          await this.#compact(space, run);
          continue;
        }
        if (error instanceof ModelError || error instanceof UserError) return this.#fail(space, run, this.#explain(error, this.contextUse(space, id).automatic));
        throw error;
      }
    }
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

  /** Makes the model's slot this conversation's (or, with none, a passing request's) before anything is sent. Needs its place in the queue. */
  async takeSlot(model: ResolvedModel, space: UserSpace, conversationId: string | null, changedUser: boolean): Promise<void> {
    await model.load?.();
    await this.#hooks.promptStates?.enter(model.queueKey, model.endpoint, {
      user: space.id, conversation: conversationId,
      ...(conversationId === null || space.conversation(conversationId).incognito ? {} : { folder: () => (space.conversations.has(conversationId) ? space.conversationFolder(conversationId) : undefined) }),
    }, changedUser);
  }

  /** Runs one passing request with the model's place in the queue held. */
  async withModel(model: ResolvedModel, space: UserSpace, signal: AbortSignal, work: () => Promise<void>, level: Priority = priority.interactive): Promise<void> {
    const lease = await this.queue(model.queueKey).acquire(space.id, level, signal);
    try { await this.takeSlot(model, space, null, lease.changedUser); await work(); } finally { lease.release(); }
  }
  /** How much the model takes. The bundled runtime says so only once the model is loaded, which waits its turn. */
  async #windowOf(space: UserSpace, id: string, model: ResolvedModel): Promise<number | undefined> {
    if (!model.load) return this.#connections.learnContextSize(space.id, model);
    if (model.loadedSize?.() === undefined) {
      const run = this.#runs.get(id);
      const lease = await this.queue(model.queueKey).acquire(space.id, run?.level ?? priority.interactive, run?.abort.signal).catch((error: unknown) => {
        throw run?.abort.signal.aborted ? new UserError("conflict", "Stopped before the model was ready. Your message was not sent.") : error;
      });
      try { await model.load(); } finally { lease.release(); }
    }
    const size = model.loadedSize?.();
    if (size) this.#connections.noteSize(space.id, model.ref, size);
    return size;
  }

  async #modelOf(space: UserSpace, id: string): Promise<ResolvedModel | undefined> {
    const ref = this.#prefixOnPath(space, id)?.prefix.body.model;
    return ref && this.#connections.resolve(space.id, ref);
  }

  async #reply(space: UserSpace, run: Run): Promise<{ text: string; toolCalls: unknown[] }> {
    const id = run.conversationId;
    const model = (await this.#modelOf(space, id)) as ResolvedModel;
    this.#setActivity(space, run, "queued");
    const lease = await this.queue(model.queueKey).acquire(space.id, run.level, run.abort.signal);
    try {
      this.#setActivity(space, run, "running");
      await this.takeSlot(model, space, id, lease.changedUser);
      const rendered = this.#render(space, id) as Rendered;
      const { body, messages } = rendered;
      const partial = { text: "", reasoning: "", tool: "" };
      run.partial = partial;
      const conversation = space.conversation(id);
      for await (const delta of streamChat(model.endpoint, {
        messages, tools: body.tools, sampling: body.sampling, signal: run.abort.signal, ...(this.#seed === undefined ? {} : { seed: this.#seed }), maxTokens: this.#replyRoom(rendered),
        ...(model.info.reasoning === false ? {} : { reasoning: conversation.effort }),
      })) {
        if (delta.type === "text") partial.text += delta.text;
        else if (delta.type === "reasoning") partial.reasoning += delta.text;
        else if (delta.type === "tool") partial.tool = delta.name;
        else {
          const { message, finish } = delta;
          const { cachedTokens, ...counts } = delta.usage ?? { promptTokens: 0, completionTokens: 0 };
          const shown = cachedTokens !== undefined && this.#hooks.promptStates?.showsCache(model.queueKey) !== false;
          const usage = delta.usage && { ...counts, ...(shown ? { cachedTokens } : {}) };
          run.partial = null;
          if (usage) learnRatio(model.ref.model, characters(messages, body.tools), usage.promptTokens);
          const command = rendered.prefix.body.protocol === "shell" ? shellCommand(message.content) : undefined;
          if (command) message.toolCalls = [{ id: `sh_${newId()}`, type: "function", function: { name: "run", arguments: JSON.stringify({ command }) } }];
          const event = this.append(space, id, "assistant", {
            text: message.content, reasoning: message.reasoning, model: model.ref.model, ...(usage ? { usage } : {}),
            toolCalls: message.toolCalls.map((call) => ({ id: call.id, name: call.function.name, arguments: call.function.arguments })),
            finish: message.toolCalls.length ? "tools" : finish === "length" ? "length" : "stop",
            ...(finish === "length" ? { problem: "The reply reached its length limit." } : {}),
            ...(message.toolCalls.length || !message.content ? {} : this.#hooks.describeReply(space, conversation, { text: message.content, background: body.background, path: space.storeFor(id).path(id) })),
          });
          this.#sendContext(space, id);
          return event.body;
        }
        this.#bus.toOpen(space.id, id, { type: "conversation.delta", id, part: delta.type, text: delta.type === "tool" ? delta.name : delta.text });
      }
      throw new ModelError("unreachable", "The model backend sent no reply.");
    } finally { lease.release(); }
  }

  /** A quarter of the window, or what is left of it: some backends refuse a request that asks for more than fits. */
  #replyRoom({ body, messages, prefix }: Rendered): number {
    const left = Math.floor(body.window * 0.98) - tokensFor(characters(messages, body.tools), prefix.body.model.model);
    return Math.max(256, Math.min(Math.max(1024, Math.floor(body.window * 0.25)), left));
  }

  async #runTool(space: UserSpace, run: Run, call: { id: string; name: string; arguments: string }): Promise<void> {
    const id = run.conversationId;
    const conversation = space.conversation(id);
    const rendered = this.#render(space, id) as Rendered;
    const outputCap = Math.floor(rendered.body.window * 0.05);
    const finish = async (name: string, output: ToolOutput, invalid = false) => {
      const body = output.text === "" ? "(The tool returned nothing.)" : output.text;
      let capped = output.uncapped ? { text: body, cut: false } : capText(body, outputCap, "");
      let spill: string | undefined;
      if (capped.cut) {
        spill = await this.#hooks.spill(space, conversation, call.id, body);
        capped = capText(body, outputCap, `Read the rest with the read tool, path ${spill}`);
      }
      const detail = { ...(output.detail as object | undefined), ...(output.keep ? { keep: true } : {}), ...(invalid ? { invalid: true } : {}) };
      this.append(space, id, "tool", {
        callId: call.id, name, ok: output.ok !== false, text: capped.text, summary: output.summary.slice(0, 200), ...(spill ? { spill } : {}), ...(Object.keys(detail).length ? { detail } : {}),
      });
    };
    const tools = this.#hooks.tools(space, conversation);
    const definitions = rendered.prefix.body.protocol === "shell" ? tools.map(toolDefinition) : rendered.body.tools;
    const checked = checkToolCall({ id: call.id, type: "function", function: { name: call.name, arguments: call.arguments } }, definitions);
    if (!checked.ok) return finish(call.name, { ok: false, text: checked.error, summary: "invalid call" }, true);
    if (this.#repeats(space, id, call) >= identicalCalls) {
      return finish(checked.name, { ok: false, text: `You have made this exact call ${identicalCalls} times in a row. The result will not change. Do something different, or tell the user what is blocking you.`, summary: "repeated call refused" }, true);
    }
    const tool = tools.find((entry) => entry.name === checked.name);
    const args = tool?.parameters.safeParse(checked.args);
    if (!tool || !args?.success) {
      return finish(checked.name, { ok: false, text: tool ? `Invalid arguments: ${args?.error?.issues.map((issue) => `${issue.path.join(".")}: ${issue.message}`).join("; ")}` : `The tool ${checked.name} is not available now.`, summary: "invalid call" }, true);
    }
    const context: ToolContext = {
      userId: space.id, conversation, callId: call.id, signal: run.abort.signal, outputCap,
      ask: (request) => this.#ask(space, run, request),
      stream: (text) => this.#bus.toOpen(space.id, id, { type: "conversation.delta", id, part: "output", text }),
    };
    try {
      await finish(tool.name, await tool.run(args.data as never, context));
    } catch (error) {
      if (run.abort.signal.aborted) return;
      if (!(error instanceof UserError)) this.#log(`Tool ${tool.name}: ${error instanceof Error ? (error.stack ?? error.message) : String(error)}`);
      await finish(tool.name, { ok: false, text: error instanceof UserError ? error.message : `The tool failed: ${error instanceof Error ? error.message : String(error)}`, summary: "failed" });
    }
  }
  /** How many times in a row, before this one, the model made the identical call. */
  #repeats(space: UserSpace, id: string, call: { id: string; name: string; arguments: string }): number {
    let count = 0;
    for (const event of space.storeFor(id).path(id).toReversed()) {
      if (event.kind === "user") break;
      if (event.kind !== "assistant") continue;
      for (const other of event.body.toolCalls.toReversed()) {
        if (other.id === call.id) continue;
        if (other.name !== call.name || other.arguments !== call.arguments) return count;
        count++;
      }
    }
    return count;
  }

  #ask(space: UserSpace, run: Run, ask: Ask): Promise<Answer> {
    if (run.ask) return run.ask(ask);
    const id = run.conversationId;
    const request = { ...ask, id: newId(), conversationId: id } as PendingRequest;
    const publish = (): boolean => {
      const pending = [...run.pending.values()].map((entry) => entry.request);
      this.#bus.toOpen(space.id, id, { type: "conversation.pending", id, pending });
      return !run.abort.signal.aborted && this.#hooks.waiting(space, id, pending);
    };
    return new Promise<Answer>((resolve, reject) => {
      if (run.abort.signal.aborted) return reject(new Error("Stopped."));
      run.pending.set(request.id, { request, resolve, reject });
      this.#setActivity(space, run, "waiting");
      const told = publish();
      if (!told && !this.#bus.isOpen(space.id, id)) {
        this.#bus.toUser(space.id, { type: "notification", title: space.conversation(id).title || "A conversation needs you", body: request.kind === "question" ? request.question : request.kind === "permission" ? request.title : request.message, conversationId: id });
      }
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

  // The window

  #render(space: UserSpace, id: string): Rendered | undefined {
    const store = space.storeFor(id);
    return render(store.path(id), (eventId) => store.prefix(eventId), (event) => this.#hooks.userContent(space, event));
  }
  #prefixOnPath(space: UserSpace, id: string): { prefix: EventOf<"prefix">; body: PrefixBody } | undefined {
    const store = space.storeFor(id);
    const prefix = store.path(id).findLast((event) => event.kind === "prefix");
    return prefix?.kind === "prefix" ? { prefix, body: store.prefix(prefix.id) } : undefined;
  }

  async #ensurePrefix(space: UserSpace, id: string, firstMessage: string): Promise<void> {
    const current = this.#prefixOnPath(space, id);
    if (!current) return this.#newPrefix(space, id, "start", { firstMessage });
    if (!firstMessage) return;
    // Instructions are only compared when the user speaks: that is when a re-prefix is allowed to happen.
    const conversation = space.conversation(id);
    const parts = await this.#hooks.prefixParts(space, conversation, firstMessage);
    if (instructionsHash(conversation, space.settings().instructions, parts) !== current.body.instructionsHash) return this.#newPrefix(space, id, "instructions", { firstMessage });
    if (windowSizes[conversation.window] !== current.body.askedWindow) return this.#newPrefix(space, id, "window", { firstMessage });
  }

  async #newPrefix(space: UserSpace, id: string, reason: EventOf<"prefix">["body"]["reason"], options: { firstMessage?: string; model?: ModelRef; summary?: string; carries?: string | undefined; protocol?: "tools" | "shell" }): Promise<void> {
    const store = space.storeFor(id);
    const conversation = store.get(id);
    const current = this.#prefixOnPath(space, id);
    const ref = options.model ?? current?.prefix.body.model ?? conversation.model;
    const model = await this.#connections.resolve(space.id, ref);
    const available = await this.#windowOf(space, id, model);
    const window = Math.min(windowSizes[conversation.window], available ?? Number.POSITIVE_INFINITY);
    if (window < 4096) throw new UserError("unavailable", `${ref.model} is loaded with a window of only ${window} tokens. Load it with at least 8,192.`);
    const topic = options.firstMessage || store.path(id).filter((event) => event.kind === "user").map((event) => event.body.text).at(-1) || "";
    const tools = this.#hooks.tools(space, conversation);
    // A model that failed the tool test starts in the plain-text protocol. A new model is judged afresh.
    const unable = model.info.tools === false && tools.some((tool) => tool.name === "run");
    const protocol = options.protocol ?? (unable ? "shell" : options.model ? "tools" : (current?.prefix.body.protocol ?? "tools"));
    const body = buildPrefix({
      conversation, model, window, userInstructions: space.settings().instructions, tools: model.info.tools === false ? [] : tools, protocol,
      parts: await this.#hooks.prefixParts(space, conversation, topic), background: await this.#hooks.background(space, conversation, topic, reason === "compaction"),
    });
    const keepsHistory = current && reason !== "compaction";
    if (keepsHistory) body.since = current.body.since ?? current.prefix.id;
    const carries = keepsHistory ? current.body.carries : options.carries;
    if (carries) body.carries = carries;
    const event: EventOf<"prefix">["body"] = {
      reason, model: ref, protocol, tokens: body.parts.reduce((sum, part) => sum + part.tokens, 0),
      summary: options.summary ?? (keepsHistory ? current.prefix.body.summary : ""),
    };
    if (reason === "compaction") event.room = { before: this.contextUse(space, id).used, after: this.#usedWith(space, id, event, body) };
    this.append(space, id, "prefix", event, body);
  }

  /** What the model would be sent if this prefix came next. */
  #usedWith(space: UserSpace, id: string, event: EventOf<"prefix">["body"], body: PrefixBody): number {
    const next: EventOf<"prefix"> = { id: "", conversationId: id, seq: 0, parentId: null, at: "", kind: "prefix", body: event };
    const { messages } = render([...space.storeFor(id).path(id), next], () => body, (message) => this.#hooks.userContent(space, message)) as Rendered;
    return tokensFor(characters(messages, body.tools), event.model.model);
  }

  contextUse(space: UserSpace, id: string): ContextUse {
    const rendered = this.#render(space, id);
    const run = this.#runs.get(id);
    const { automatic, at } = space.settings().compaction;
    // Nobody watches a job or a helper, so they always make room for themselves.
    const rest = (window: number) => ({ window, trimAt: window * trimAt(at), compactAt: window * at, automatic: automatic || run?.level === priority.job || run?.ask !== undefined, compacting: run?.compacting === true });
    if (!rendered) return { ...rest(windowSizes[space.conversation(id).window]), used: 0, parts: [], due: false, assumed: this.#windowAssumed(space, space.conversation(id).model) };
    const { body, messages, prefix } = rendered;
    const used = tokensFor(characters(messages, body.tools), prefix.body.model.model);
    const fixed = body.parts.reduce((sum, part) => sum + part.tokens, 0);
    const conversation = Math.max(0, used - fixed);
    const common = rest(body.window);
    // Another compaction would leave the last summary and the message being answered about as long as they are.
    const latest = this.#underWay(space, id);
    const stays = prefix.body.summary.length + (latest ? characters([{ role: "user", content: this.#hooks.userContent(space, latest) }]) : 0);
    const won = conversation - tokensFor(stays, prefix.body.model.model);
    const due = common.automatic && used > common.compactAt && won > body.window * (used > body.window * noRoom ? worthAtTheEnd : worthSummarising);
    return { ...common, used, parts: [...body.parts, { name: "Conversation", tokens: conversation }], due, assumed: this.#windowAssumed(space, prefix.body.model) };
  }
  #windowAssumed(space: UserSpace, { connectionId, model }: ModelRef): boolean {
    try { return (this.#connections.get(space.id, connectionId).models.find((entry) => entry.id === model)?.contextSize ?? null) === null; } catch { return true; }
  }
  /** The user message that is being answered, until the answer is complete. */
  #underWay(space: UserSpace, id: string): EventOf<"user"> | undefined {
    const path = space.storeFor(id).path(id);
    return nextStep(path).step === "done" ? undefined : path.findLast((event) => event.kind === "user");
  }
  #sendContext(space: UserSpace, id: string): void { this.#bus.toOpen(space.id, id, { type: "conversation.context", id, context: this.contextUse(space, id) }); }
  /** After a change of the person's settings, so that what they have open shows it at once. */
  sendOpenContexts(space: UserSpace): void {
    for (const id of this.#bus.openFor(space.id)) {
      try { this.#sendContext(space, id); } catch (error) { if (!(error instanceof UserError)) throw error; /* deleted while a browser still had it open */ }
    }
  }

  async #makeRoom(space: UserSpace, run: Run): Promise<void> {
    const id = run.conversationId;
    let use = this.contextUse(space, id);
    if (use.used > use.trimAt) {
      const path = space.storeFor(id).path(id);
      const already = new Set(path.flatMap((event) => (event.kind === "trim" ? event.body.collapsed : [])));
      const results = path.filter((event) => event.kind === "tool" && !already.has(event.id) && !(event.body.detail as { keep?: boolean } | undefined)?.keep) as EventOf<"tool">[];
      const collapse = results.slice(0, -keepRecentResults);
      const saved = collapse.reduce((sum, event) => sum + estimateTokens(event.body.text), 0);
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
  async #writeSummary(space: UserSpace, run: Run, keep?: string): Promise<string> {
    const id = run.conversationId;
    const rendered = this.#render(space, id) as Rendered;
    const model = (await this.#modelOf(space, id)) as ResolvedModel;
    const lease = await this.queue(model.queueKey).acquire(space.id, run.level, run.abort.signal);
    const request = summaryRequestFor(keep);
    let summary: string;
    try {
      await this.takeSlot(model, space, id, lease.changedUser);
      const messages = [...rendered.messages];
      const last = messages.at(-1);
      const ending = last?.role === "user" && typeof last.content === "string" ? { ...last, content: `${last.content}\n\n${request}` } : undefined;
      if (ending) messages[messages.length - 1] = ending; else messages.push({ role: "user", content: request });
      const ask = (list: typeof messages) => completeChat(model.endpoint, {
        messages: list, tools: rendered.body.tools, sampling: rendered.body.sampling, maxTokens: Math.min(3000, Math.floor(rendered.body.window * 0.25)), signal: run.abort.signal, ...(model.info.reasoning === false ? {} : { reasoning: "off" as const }),
      });
      try {
        summary = (await ask(messages)).message.content;
      } catch (error) {
        if (!(error instanceof ModelError) || error.code !== "overflow") throw error;
        // Too long even to summarise: drop the oldest half and say so.
        const kept = messages.slice(Math.floor(messages.length / 2));
        // A long turn of tool calls has no user message to start at, and must not be dropped as a whole.
        while (kept[0]?.role === "tool") kept.shift();
        if (kept[0]?.role !== "user") kept.unshift({ role: "user", content: "<notice>Older messages are left out here.</notice>" });
        summary = `(The oldest messages could not be read.)\n${(await ask([messages[0] as (typeof messages)[0], ...kept])).message.content}`;
      }
    } finally { lease.release(); }
    if (!summary.trim()) throw new UserError("unavailable", "The model did not produce a summary, so the conversation cannot continue. Start a new one, or retry.");
    return summary;
  }
  async #compact(space: UserSpace, run: Run, keep?: string): Promise<void> {
    const id = run.conversationId;
    if (!this.#prefixOnPath(space, id)) return;
    run.compacting = true;
    this.#sendContext(space, id);
    try { await this.#replaceWithSummary(space, run, keep); } finally { run.compacting = false; }
    this.#sendContext(space, id);
  }
  async #replaceWithSummary(space: UserSpace, run: Run, keep: string | undefined): Promise<void> {
    const id = run.conversationId;
    const summary = await this.#writeSummary(space, run, keep);
    const latest = this.#underWay(space, id);
    // Straight after the user's message there is no work to go on with yet: the message alone says what comes next.
    const answering = space.storeFor(id).path(id).findLast((event) => event.kind === "user" || event.kind === "assistant" || event.kind === "tool");
    await this.#newPrefix(space, id, "compaction", { summary: afterSummary(summary, latest !== undefined && answering?.id !== latest.id), carries: latest?.id });
  }
}

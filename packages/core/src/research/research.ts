import { mkdirSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { type ParsedParams, type Research, ResearchPlan } from "@newharness/protocol";
import { ModelError } from "@newharness/runtime";
import { asSource, quoteOutside } from "../conversation/source.ts";
import { UserError } from "../errors.ts";
import { windowOf, windowSizes } from "../models/connections.ts";
import { beginningOf } from "../notices/texts.ts";
import { webAtFirst } from "../online/switch.ts";
import { webOf } from "../online/web.ts";
import { newChatModel } from "../server/conversation-handlers.ts";
import type { Services } from "../server/services.ts";
import { DatabaseError } from "../storage/database.ts";
import { newId, now } from "../storage/ids.ts";
import type { UserSpace, UserSpaces } from "../users/space.ts";
import { ChatsFirst } from "./chats-first.ts";
import { Clock, ResearchPaused, Run, type RunHost, sizes, type Steps } from "./run.ts";
import { allResearch, atWork, changeResearch, insertResearch, openResearch, queueOf, readResearch, type StoredResearch } from "./store.ts";

type State = Research["state"];
type Live = { space: UserSpace; conversationId: string; abort: AbortController; ended: Promise<void> };

const smallestWindow = 8192;
const longestTitle = 60;
const lookEvery = 10_000;
const hasEnded: readonly State[] = ["finished", "failed", "cancelled"];
/** What every notice about one research is labelled with. Where such a notice stands, the conversation counts as holding text from the web. */
const label = (id: string): string => `research:${id}`;

/** Research of everybody on this server: one of each person's at work at a time, the others in turn. Each goes on by itself after a restart. */
export class Researches {
  readonly #s: Services;
  /** What research does. Without it none can be started. */
  steps: Steps | undefined;
  readonly clock = new Clock();
  readonly #chats: ChatsFirst;
  readonly #host: RunHost;
  readonly #live = new Map<string, Live>();
  /** Those that are being paused or cancelled. They still say that they run. */
  readonly #halting = new Set<string>();
  #interval: NodeJS.Timeout | undefined;
  #started = false;
  #closed = false;

  constructor(services: Services) {
    this.#s = services;
    this.#chats = new ChatsFirst(services.engine, services.connections, this.clock);
    this.#host = {
      clock: this.clock, mayUseWeb: () => webOf(services).ready("search"), ensureRoom: (userId, bytes) => services.disk.ensureRoom(userId, bytes, 60_000),
      withPlace: (...asked) => this.#chats.withPlace(...asked), changed: (space, research) => { this.#push(space, research); },
    };
  }

  // Reading

  #shown(space: UserSpace, { model: _model, askFirst: _ask, finishNow: _finish, waitingSince: _since, say: _say, ...research }: StoredResearch, queue?: StoredResearch[]): Research {
    return { ...research, position: research.state === "queued" ? (queue ?? queueOf(space)).findIndex(({ id }) => id === research.id) + 1 || null : null };
  }
  list(space: UserSpace): Research[] { const queue = queueOf(space); return allResearch(space).map((research) => this.#shown(space, research, queue)); }
  get(space: UserSpace, id: string): Research { return this.#shown(space, readResearch(space, id)); }
  #push(space: UserSpace, research: StoredResearch): void { this.#s.bus.toUser(space.id, { type: "research.changed", research: this.#shown(space, research) }); }
  #pushQueue(space: UserSpace): void { for (const research of queueOf(space)) this.#push(space, research); }

  // Changing

  #change(space: UserSpace, id: string, state: State, change: Partial<StoredResearch> = {}): StoredResearch {
    const before = readResearch(space, id).state;
    const research = changeResearch(space, id, { ...change, state });
    this.#push(space, research);
    // Everybody behind it moved up.
    if (before === "queued" && state !== "queued") this.#pushQueue(space);
    if (change.say) this.#say(space, research);
    return research;
  }
  /** Writes into the chat what is still to be said there. After a failure on the way it is tried again, and never said twice. */
  #say(space: UserSpace, { id, conversationId, say }: StoredResearch): void {
    const last = space.conversations.path(conversationId).findLast((event) => event.kind === "notice" && event.body.label === label(id));
    if (last?.kind !== "notice" || last.body.text !== say) this.#s.engine.append(space, conversationId, "notice", { label: label(id), text: say });
    changeResearch(space, id, { say: "" });
    this.#s.engine.sendContext(space, conversationId);
  }
  #tell(space: UserSpace, { conversationId, plan, question }: StoredResearch, state: string, text = ""): void {
    this.#s.engine.notices.tell(space, { kind: "research", conversationId, title: plan?.title || question, state, text });
  }

  #refuseIfNotReady(space: UserSpace): void {
    if (!this.steps) throw new UserError("unavailable", "This version cannot do research yet.");
    const web = webOf(this.#s);
    if (!web.ready("search")) throw new UserError("refused", "Research needs web search, which the administrator has not switched on.");
    const { problem } = web.status(space.id);
    if (problem) throw new UserError("unavailable", problem);
  }

  async start(space: UserSpace, { conversationId, projectId, question: asked, size, askFirst, useProject = false, model: named }: ParsedParams<"research.start">): Promise<Research> {
    const s = this.#s;
    const question = asked.trim();
    if (question.length < 3) throw new UserError("invalid", "Write the question first.");
    const there = conversationId === null ? undefined : space.conversation(conversationId);
    if (there && (there.kind !== "chat" || there.parentId)) throw new UserError("invalid", "Research runs only in a chat.");
    if (there?.incognito) throw new UserError("invalid", "Research cannot run in a private chat, because it is kept on the server.");
    const project = there ? there.projectId : (projectId ?? null);
    if (project) s.projects.get(space, project);
    else if (useProject) throw new UserError("invalid", "This chat belongs to no project, so there are no project files to use.");
    this.#refuseIfNotReady(space);
    const model = there ? s.engine.shownModel(space, there.id) : (named ?? newChatModel(s, space));
    if (!model) throw new UserError("unavailable", "There is no model yet, so nothing can run.");
    const resolved = await s.connections.resolve(space.id, model);
    const size_ = await s.connections.learnContextSize(space.id, resolved);
    if (windowOf(windowSizes.chat, { size: size_, maximum: s.connections.lengthOf(space.id, resolved.ref)?.maximum }) < smallestWindow) throw new UserError("unavailable", "Research needs a model that is loaded with at least 8,192 tokens.");

    const conversation = there ?? space.createConversation({
      kind: "chat", pinned: false, incognito: false, projectId: project, workspaceId: null, model, window: "chat", effort: space.settings().newChat.effort ?? "medium", mode: "ask", instructions: "", title: titleOf(question), ...webAtFirst(s, space, false),
    });
    // One that was made for this, too: nobody has written in it, so nothing else would give it a title.
    const untitled = !conversation.title && space.conversations.head(conversation.id) === null;
    if (untitled) space.conversations.update(conversation.id, { title: titleOf(question) });
    if (!there || untitled) s.engine.announce(space, conversation.id);
    // First of all, so that what is said about the research stands behind it.
    await s.engine.begin(space, conversation.id, question);
    const at = now();
    const id = newId();
    const { gaps: _gaps, ...limits } = sizes[size];
    insertResearch(space, {
      id, conversationId: conversation.id, question, size, useProject, state: "planning", step: null, plan: null, counts: { searches: 0, pages: 0, facts: 0, sections: 0, sectionsDone: 0, removed: 0 }, limits,
      reportItemId: null, problem: "", createdAt: at, endedAt: null, model: resolved.ref, askFirst: askFirst ?? space.settings().web.askBeforeResearch, finishNow: false, waitingSince: at, say: "",
    });
    this.#change(space, id, "planning", { say: `The user started research on the web. It runs in the background, not by you, and what comes of it will be said here. Its question: ${quoteOutside(question)}` });
    this.next();
    return this.get(space, id);
  }

  /** The person accepts the plan. */
  answer(space: UserSpace, id: string, plan: ResearchPlan): Research {
    const { state } = readResearch(space, id);
    if (state === "planning") throw new UserError("conflict", "The plan is not ready yet.");
    if (hasEnded.includes(state)) throw new UserError("conflict", "That research has already ended.");
    if (state !== "asking") throw new UserError("conflict", "It has already started.");
    this.#queue(space, id, { plan });
    this.#s.engine.notices.seen(space, readResearch(space, id).conversationId);
    return this.get(space, id);
  }
  #queue(space: UserSpace, id: string, change: Partial<StoredResearch>): void {
    this.#change(space, id, "queued", { ...change, waitingSince: now() });
    this.next();
  }
  resume(space: UserSpace, id: string): Research {
    const { state, plan } = readResearch(space, id);
    if (state !== "paused" && state !== "failed") throw new UserError("conflict", "Only paused or failed research can be continued.");
    this.#refuseIfNotReady(space);
    // One that was made to finish before there was anything to report would only fail again.
    this.#goOn(space, id, plan !== null, state === "failed" ? { finishNow: false } : {});
    return this.get(space, id);
  }
  #goOn(space: UserSpace, id: string, planned: boolean, change: Partial<StoredResearch>): void {
    const fresh = { ...change, problem: "", endedAt: null };
    if (planned) return this.#queue(space, id, fresh);
    this.#change(space, id, "planning", fresh);
    this.next();
  }
  finishNow(space: UserSpace, id: string): Research {
    const { state, plan } = readResearch(space, id);
    if (hasEnded.includes(state)) throw new UserError("conflict", "That research has already ended.");
    if (!plan || state === "asking") throw new UserError("conflict", "It has not started yet, so there is nothing to finish.");
    if (state === "paused") this.#goOn(space, id, true, { finishNow: true });
    else this.#change(space, id, state, { finishNow: true });
    return this.get(space, id);
  }
  async pause(space: UserSpace, id: string): Promise<Research> {
    await this.#halt(space, id, ["planning", "queued", "running"], "Only research that is under way can be paused.", "paused", {});
    return this.get(space, id);
  }
  async cancel(space: UserSpace, id: string): Promise<Research> {
    await this.#halt(space, id, ["planning", "asking", "queued", "running", "paused"], "That research has already ended.", "cancelled", { endedAt: now(), say: "The user cancelled the research. There is no report." });
    return this.get(space, id);
  }
  async #halt(space: UserSpace, id: string, from: State[], refusal: string, state: State, change: Partial<StoredResearch>): Promise<void> {
    const check = () => { if (!from.includes(readResearch(space, id).state)) throw new UserError("conflict", refusal); };
    check();
    this.#halting.add(id);
    try {
      await this.#stop(id);
      // It may have come to its end just then, or somebody else was faster.
      check();
      this.#change(space, id, state, change);
    } finally { this.#halting.delete(id); this.#moveOn(); }
  }
  async #stop(id: string): Promise<void> {
    const live = this.#live.get(id);
    live?.abort.abort(new Error("Stopped."));
    await live?.ended;
  }

  // Working

  /** Starts whatever can start, and takes up what a restart or the database cut short. */
  next(): void {
    if (this.#closed || !this.#started) return;
    try {
      for (const { id, disabled } of this.#s.accounts.users()) {
        if (disabled || this.#s.engine.isBarred(id)) continue;
        // One person's trouble does not hold up the others.
        try { this.#nextOf(this.#s.spaces.get(id)); } catch (error) { this.#log(`of account ${id}`, error); }
      }
    } catch (error) { this.#log("", error); }
  }
  #nextOf(space: UserSpace): void {
    const open = openResearch(space);
    for (const research of open) if (research.say) this.#say(space, research);
    if (!this.steps) return;
    for (const { id, state } of open) if (state === "planning" || state === "running") this.#go(space, id);
    const [first] = queueOf(space);
    if (!first || this.#halting.has(first.id) || atWork(space) > 0) return;
    const jobs = Number(space.db.get("SELECT count(*) AS count FROM jobs WHERE state = 'running'")?.count);
    if (jobs >= this.#s.settings().limits.runningJobs) return;
    this.#change(space, first.id, "running");
    this.#go(space, first.id);
  }
  /** Something ended, so there may be room for other research or for a job. */
  #moveOn(): void { this.next(); if (!this.#closed) this.#s.jobs.wake(); }

  #go(space: UserSpace, id: string): void {
    if (this.#live.has(id) || this.#halting.has(id)) return;
    const abort = new AbortController();
    const { conversationId } = readResearch(space, id);
    const live: Live = { space, conversationId, abort, ended: Promise.resolve() };
    this.#live.set(id, live);
    live.ended = this.#work(space, id, abort.signal).catch((error: unknown) => { this.#log(id, error); return false; }).then((settled) => {
      this.#live.delete(id);
      // When it was stopped, whoever did that writes down first what it is now. What could not be written down is tried again with the next look, not at once.
      if (settled && !abort.signal.aborted) this.#moveOn();
    });
  }
  /** Whether it came to a rest that is written down. */
  async #work(space: UserSpace, id: string, signal: AbortSignal): Promise<boolean> {
    const steps = this.steps as Steps;
    try {
      const research = readResearch(space, id);
      const run = new Run(this.#host, space, research, signal);
      if (research.state === "planning") {
        const plan = ResearchPlan.parse(await steps.plan(run));
        signal.throwIfAborted();
        if (research.askFirst) this.#tell(space, this.#change(space, id, "asking", { plan }), "The plan for your research is ready. Look at it and start.");
        else this.#change(space, id, "queued", { plan, waitingSince: now() });
        return true;
      }
      await this.#finish(space, id, await steps.work(run), signal);
    } catch (error) {
      // Somebody stopped it, or its chat is gone. A database that is away gets another try with the next look.
      if (signal.aborted || (error instanceof DatabaseError && error.code === "unreachable")) return false;
      if (error instanceof ResearchPaused) { this.#tell(space, this.#change(space, id, "paused", { problem: error.message }), `Your research is paused: ${error.message}`); return true; }
      const problem = error instanceof UserError ? error.message : error instanceof ModelError ? `The model backend refused the request: ${error.message}` : "Something went wrong inside the server.";
      if (!(error instanceof UserError || error instanceof ModelError)) this.#log(id, error);
      this.#tell(space, this.#change(space, id, "failed", { problem, endedAt: now(), say: "The research failed. There is no report." }), `Your research failed: ${problem}`);
    }
    return true;
  }
  /** The report becomes a side-panel item and a file that can be read, and the chat is told of it. */
  async #finish(space: UserSpace, id: string, { title, summary, report }: Awaited<ReturnType<Steps["work"]>>, signal: AbortSignal): Promise<void> {
    const { conversationId } = readResearch(space, id);
    const release = await this.#s.disk.ensureRoom(space.id, 2 * Buffer.byteLength(report)).catch((error: unknown) => { throw error instanceof UserError ? new ResearchPaused(error.message) : error; });
    try {
      signal.throwIfAborted();
      const finished = space.db.transaction(() => {
        const item = this.#s.panel.create(space, conversationId, { type: "markdown", title: title.slice(0, 200) || "Research", content: report, language: "" }, "model", { outside: true, webText: true });
        const number = this.#saveReport(space, conversationId, report);
        return changeResearch(space, id, { state: "finished", endedAt: now(), problem: "", reportItemId: item.id, say: `The research is finished. The user sees the report in the side panel. Its title and its short answer:\n${asSource("research report", `${title}\n\n${summary}`, { path: `/web/report-${number}` })}` });
      });
      const item = this.#s.panel.get(space, conversationId, finished.reportItemId as string);
      this.#s.bus.toUser(space.id, { type: "panel.changed", item });
      this.#change(space, id, "finished", { say: finished.say });
      this.#tell(space, finished, "Your research report is ready.", beginningOf(summary));
    } finally { release(); }
  }
  #saveReport(space: UserSpace, conversationId: string, report: string): number {
    const folder = join(space.conversationFolder(conversationId), "web");
    mkdirSync(folder, { recursive: true, mode: 0o700 });
    const number = 1 + Math.max(0, ...readdirSync(folder).map((name) => Number(/^report-(\d+)\.md$/.exec(name)?.[1] ?? 0)));
    writeFileSync(join(folder, `report-${number}.md`), report, { mode: 0o600 });
    return number;
  }

  // The life of the server

  heard(space: UserSpace, conversationId: string): void { this.#chats.heard(space, conversationId); }
  begin(): void {
    this.#s.jobs.alsoRunning = (userId) => atWork(this.#s.spaces.get(userId));
    this.#s.engine.onForget.push((_space, conversationId) => {
      const gone = [...this.#live.values()].filter((live) => live.conversationId === conversationId);
      for (const live of gone) live.abort.abort(new Error("The chat was deleted."));
      // Once it is deleted.
      void Promise.all(gone.map((live) => live.ended)).then(() => { this.#moveOn(); });
    });
    this.#started = true;
    this.next();
    this.#interval = setInterval(() => { this.tick(); }, lookEvery);
  }
  tick(): void {
    this.clock.tick();
    // An account that was switched off does no more work. Its research goes on when it is switched on again.
    try { for (const { space, abort } of this.#live.values()) if (this.#s.accounts.user(space.id)?.disabled !== false) abort.abort(new Error("The account is switched off.")); } catch (error) { this.#log("", error); }
    this.next();
  }
  async leave(userId: string): Promise<void> { await Promise.all([...this.#live].filter(([, { space }]) => space.id === userId).map(([id]) => this.#stop(id))); }
  /** Leaves states as they are, so a restart knows what was at work. */
  async close(): Promise<void> {
    this.#closed = true;
    clearInterval(this.#interval);
    await Promise.all([...this.#live.keys()].map((id) => this.#stop(id)));
  }
  #log(what: string, error: unknown): void { this.#s.config.log(`Research ${what}: ${error instanceof Error ? (error.stack ?? error.message) : String(error)}`); }
}

function titleOf(question: string): string {
  const line = question.replace(/\s+/g, " ");
  return line.length > longestTitle ? `${line.slice(0, longestTitle - 1).trimEnd().replace(/[\uD800-\uDBFF]$/, "")}…` : line;
}

/** Kept for each server, because several can run in one process. */
const known = new WeakMap<UserSpaces, Researches>();
export function provideResearch(services: Services): Researches {
  const research = new Researches(services);
  known.set(services.spaces, research);
  return research;
}
/** The research of this server. */
export function researchOf({ spaces }: Pick<Services, "spaces">): Researches {
  const research = known.get(spaces);
  if (!research) throw new Error("This server was built without research.");
  return research;
}
export const startResearch = (services: Services, space: UserSpace, input: ParsedParams<"research.start">): Promise<Research> => researchOf(services).start(space, input);

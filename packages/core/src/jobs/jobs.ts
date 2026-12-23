import type { ConversationEvent, Job, JobEvent, JobLimits, JobState, ModelRef, PendingRequest, PermissionMode, PushedEvent, Schedule, ServerSettings } from "@newharness/protocol";
import type { Engine } from "../conversation/engine.ts";
import type { StoredConversation } from "../conversation/store.ts";
import { notFound, UserError } from "../errors.ts";
import type { Connections } from "../models/connections.ts";
import { priority } from "../models/queue.ts";
import { DatabaseError, type Row } from "../storage/database.ts";
import { newId, now, sha256 } from "../storage/ids.ts";
import { asked, jobEnded, notStarted } from "../notices/texts.ts";
import type { UserSpace, UserSpaces } from "../users/space.ts";
import { nextRun, parseCron } from "./cron.ts";

type Stored = Omit<Job, "id" | "conversationId" | "state" | "position" | "createdAt" | "mode"> & { /** Written by earlier versions, and no longer read. Never sent. */ modelKey?: string; /** How long it has worked since a person started or resumed it. Never sent. */ spentMs: number };
/** The time of a job that is at work. `since` is missing once the work has stopped and what it used is still to be written. */
type Clock = { space: UserSpace; job: Job; spentMs: number; since: number | undefined; writtenAt: number; timer: NodeJS.Timeout | undefined };
const active: JobState[] = ["queued", "running", "waiting_approval", "waiting_answer", "paused"];
const underWay: JobState[] = ["running", "waiting_approval", "waiting_answer"];
const minute = 60_000;

/** The host of a model program, and how many requests of one person it takes at once. */
export type Place = { host: string; most: number };
export const placeOn = (connections: Connections): JobServices["place"] => (space, { model }) => {
  const host = connections.host(space.id, model);
  return host === undefined ? undefined : { host, most: connections.atOnce(space.id, model) };
};

export type JobServices = {
  spaces: UserSpaces; engine: Engine; settings: () => ServerSettings; userIds: () => string[]; push: (userId: string, event: PushedEvent) => void;
  createConversation: (space: UserSpace, input: { workspaceId: string; model: ModelRef | undefined; mode: PermissionMode; title: string }) => StoredConversation;
  /** Where a job of this conversation runs, by the model of the object that is handed in. Undefined when its connection is gone. */
  place: (space: UserSpace, conversation: StoredConversation) => Place | undefined; workspaceExists: (space: UserSpace, id: string) => boolean; log: (line: string) => void; clock?: () => number;
};
export type NewJob = { prompt: string; title?: string | undefined; workspaceId: string; model?: ModelRef | undefined; mode: PermissionMode; limits?: { turns?: number | undefined; minutes?: number | undefined } | undefined; scheduleId?: string;
  /** It may use the web. The person agreed ahead that it searches without asking. */
  web?: boolean | undefined;
  /** But not here, because what it was started with is private. */
  searchesAsk?: boolean;
};

/** Agent conversations that run by themselves: queued, side by side as far as their model programs allow, people served in turn. */
export class Jobs {
  readonly #s: JobServices;
  readonly #clock: () => number;
  readonly #lastServed = new Map<string, number>();
  /** The jobs at work. One that waits for a person has no entry, so its time stands still. */
  readonly #clocks = new Map<string, Clock>();
  readonly #stopping = new Map<string, JobState>();
  /** People whose account is being deleted: nothing of theirs is started any more. */
  readonly #leaving = new Set<string>();
  /** Jobs that ended while the database was away. It still says they are running. */
  readonly #unsettled = new Map<string, { space: UserSpace; end?: { state: JobState; change: Partial<Stored> } }>();
  /** The requests of each job that its log already names. Several helpers can ask at once. */
  readonly #asked = new Map<string, string[]>();
  /** Jobs that a person resumed while their history could not take the note of it. */
  readonly #toNote = new Set<string>();
  #turn = 0;
  #interval: NodeJS.Timeout | undefined;
  #closed = false;
  #started = false;

  constructor(services: JobServices) { this.#s = services; this.#clock = services.clock ?? Date.now; }

  /** Everyone whose jobs can run. A person whose data cannot be opened does not hold up the others. */
  #spaces(): UserSpace[] {
    return this.#s.userIds().filter((id) => !this.#leaving.has(id)).flatMap((id) => {
      try { return this.#s.spaces.get(id); } catch (error) {
        if (error instanceof DatabaseError && error.code === "unreachable") throw error;
        this.#s.log(`Jobs of account ${id}: ${String(error)}`);
        return [];
      }
    });
  }
  /** Starts nothing more for this person, until the returned function is called. */
  leave(userId: string): () => void { this.#leaving.add(userId); return () => { this.#leaving.delete(userId); }; }
  /** Work that goes on after a failure nobody waits for. */
  #quietly(space: UserSpace, id: string, work: () => unknown): void {
    const failed = (error: unknown) => {
      if (this.#leaving.has(space.id)) return;
      this.#s.log(`Job ${id}: ${error instanceof Error ? (error.stack ?? error.message) : String(error)}`);
      if (error instanceof DatabaseError && !this.#unsettled.has(id)) this.#unsettled.set(id, { space });
    };
    try { void Promise.resolve(work()).catch(failed); } catch (error) { failed(error); }
  }

  // Reading

  #job(space: UserSpace, row: Row, positions?: Map<string, number>): Job {
    const { modelKey: _key, spentMs: _spent, ...stored } = JSON.parse(String(row.body)) as Stored;
    const id = String(row.id);
    const conversationId = String(row.conversation_id);
    return { ...stored, id, conversationId, state: row.state as JobState, createdAt: String(row.created_at), mode: space.conversations.get(conversationId).mode, position: row.state === "queued" ? ((positions ?? this.#positions(space)).get(id) ?? null) : null };
  }
  #positions(space: UserSpace): Map<string, number> { return new Map(space.db.all("SELECT id FROM jobs WHERE state = 'queued' ORDER BY place").map((row, index) => [String(row.id), index + 1])); }
  list(space: UserSpace): Job[] { const positions = this.#positions(space); return space.db.all("SELECT * FROM jobs ORDER BY created_at DESC").map((row) => this.#job(space, row, positions)); }
  get(space: UserSpace, id: string): Job {
    const row = space.db.get("SELECT * FROM jobs WHERE id = ?", id);
    if (!row) throw notFound("job");
    return this.#job(space, row);
  }
  forConversation(space: UserSpace, conversationId: string): Job | undefined { const row = space.db.get("SELECT * FROM jobs WHERE conversation_id = ?", conversationId); return row && this.#job(space, row); }
  events(space: UserSpace, id: string, afterSeq: number): JobEvent[] {
    this.get(space, id);
    return space.db.all("SELECT * FROM job_events WHERE job_id = ? AND seq > ? ORDER BY seq", id, afterSeq).map((row) => ({ jobId: id, seq: Number(row.seq), at: String(row.at), kind: row.kind as JobEvent["kind"], body: JSON.parse(String(row.body)) as unknown }));
  }

  // Recording: a request takes effect when it is an event

  #record(space: UserSpace, id: string, kind: JobEvent["kind"], body: unknown): void { this.#s.push(space.id, { type: "job.event", event: this.#store(space, id, kind, body) }); }
  #store(space: UserSpace, id: string, kind: JobEvent["kind"], body: unknown): JobEvent {
    const seq = Number(space.db.get("SELECT coalesce(max(seq), -1) + 1 AS next FROM job_events WHERE job_id = ?", id)?.next);
    const event: JobEvent = { jobId: id, seq, at: now(), kind, body };
    space.db.run("INSERT INTO job_events VALUES (?, ?, ?, ?, ?)", id, seq, event.at, kind, JSON.stringify(body));
    return event;
  }
  #change(space: UserSpace, id: string, state: JobState | undefined, change: Partial<Stored> = {}): Job {
    const row = space.db.get("SELECT state, body FROM jobs WHERE id = ?", id);
    if (!row) throw notFound("job");
    const stored = JSON.parse(String(row.body)) as Stored;
    // A job from before its time was kept begins at nothing.
    const body: Stored = { ...stored, spentMs: this.#spent(id) ?? stored.spentMs ?? 0, ...change };
    const event = space.db.transaction(() => {
      space.db.run("UPDATE jobs SET state = ?, body = ? WHERE id = ?", state ?? String(row.state), JSON.stringify(body), id);
      return state && state !== row.state ? this.#store(space, id, "state", { state, ...(change.problem ? { problem: change.problem } : {}) }) : undefined;
    });
    this.#stopClock(id);
    this.#clocks.delete(id);
    if (event) this.#s.push(space.id, { type: "job.event", event });
    const job = this.get(space, id);
    if (job.state === "running") this.#startClock(space, job, body.spentMs);
    this.#s.push(space.id, { type: "job.changed", job });
    return job;
  }

  // Time: a job's limit counts only while it works, not while it is queued, paused or waits for a person

  #spent(id: string): number | undefined {
    const clock = this.#clocks.get(id);
    return clock && clock.spentMs + (clock.since === undefined ? 0 : Math.max(0, this.#clock() - clock.since));
  }
  #startClock(space: UserSpace, job: Job, spentMs: number): void {
    if (this.#closed) return;
    const at = this.#clock();
    const timer = setTimeout(() => this.#timeUp(space, job), Math.max(0, job.limits.minutes * minute - spentMs));
    this.#clocks.set(job.id, { space, job, spentMs, since: at, writtenAt: at, timer });
  }
  /** What was used is kept until it is written, also while the database is away. */
  #stopClock(id: string): void {
    const clock = this.#clocks.get(id);
    if (!clock) return;
    clearTimeout(clock.timer);
    clock.spentMs = this.#spent(id) ?? clock.spentMs;
    clock.since = undefined;
  }
  #timeUp(space: UserSpace, job: Job): void {
    // Somebody is pausing or cancelling it already.
    if (this.#stopping.has(job.id)) return;
    this.#quietly(space, job.id, async () => {
      this.#tellEnd(space, await this.#halt(space, job, "failed", { endedAt: now(), problem: `Stopped at its time limit of ${job.limits.minutes} minutes. Resume it to go on.` }), "failed");
    });
  }
  /** Ends what is over its limit, also when the machine slept past the timer, and writes the time down once a minute. */
  #checkClocks(): void {
    const at = this.#clock();
    for (const [id, clock] of this.#clocks) {
      if (clock.since === undefined || this.#leaving.has(clock.space.id)) continue;
      const spentMs = this.#spent(id) ?? 0;
      if (spentMs >= clock.job.limits.minutes * minute) { this.#timeUp(clock.space, clock.job); continue; }
      if (at - clock.writtenAt < minute) continue;
      // The job goes on when this fails, and the next look tries again.
      try {
        const row = clock.space.db.get("SELECT body FROM jobs WHERE id = ?", id);
        if (row) clock.space.db.run("UPDATE jobs SET body = ? WHERE id = ?", JSON.stringify({ ...(JSON.parse(String(row.body)) as Stored), spentMs }), id);
        clock.writtenAt = at;
      } catch (error) { this.#s.log(`Job ${id}: ${String(error)}`); }
    }
  }
  /** From the engine: everything a job's conversation records becomes part of its event log. */
  recorded(space: UserSpace, conversationId: string, event: ConversationEvent): void {
    const id = space.db.get("SELECT id FROM jobs WHERE conversation_id = ?", conversationId)?.id;
    if (typeof id !== "string") return;
    if (event.kind === "assistant") {
      this.#record(space, id, "message", { eventId: event.id, from: "assistant", text: event.body.text, ...(event.body.problem ? { problem: event.body.problem } : {}) });
      for (const call of event.body.toolCalls) this.#record(space, id, "tool_call", { eventId: event.id, ...call });
    } else if (event.kind === "user") this.#record(space, id, "message", { eventId: event.id, from: "user", text: event.body.text });
    else if (event.kind === "tool") this.#record(space, id, "tool_result", { eventId: event.id, callId: event.body.callId, name: event.body.name, ok: event.body.ok, summary: event.body.summary });
    // It works on another machine from here on. Later, because this can happen while the queue is being gone through.
    else if (event.kind === "prefix" && event.body.from) queueMicrotask(() => { try { this.#next(); } catch (error) { this.#s.log(`Jobs: ${String(error)}`); } });
  }
  /**
   * Where a job counts: by the model that would answer if it started now, and at work by the one that answers. While a choice is open, that one's machine
   * has to have room as well.
   */
  #places(space: UserSpace, conversationId: string, running: boolean): (Place | undefined)[] {
    const conversation = space.conversations.get(conversationId);
    const { nextModel: next } = conversation;
    const chosen = next && this.#s.place(space, { ...conversation, model: next });
    if (!running) return [next ? (chosen ?? undefined) : this.#s.place(space, conversation)];
    const now = this.#s.place(space, conversation);
    if (!now || !chosen) return [now ?? chosen ?? undefined];
    return now.host === chosen.host ? [{ host: now.host, most: Math.min(now.most, chosen.most) }] : [now, chosen];
  }
  waiting(space: UserSpace, conversationId: string, pending: PendingRequest[]): boolean {
    const job = this.forConversation(space, conversationId);
    if (!job || !underWay.includes(job.state)) return false;
    const request = pending[0];
    const known = this.#asked.get(job.id) ?? [];
    this.#asked.set(job.id, pending.map((entry) => entry.id));
    const state: JobState = !request ? "running" : request.kind === "question" ? "waiting_answer" : "waiting_approval";
    for (const entry of pending) if (!known.includes(entry.id)) this.#record(space, job.id, "approval", { requestId: entry.id, kind: entry.kind, asked: entry.kind === "question" ? entry.question : "title" in entry ? entry.title : entry.message });
    if (!request) this.#asked.delete(job.id);
    if (state !== job.state) {
      this.#change(space, job.id, state);
      if (request) this.#s.engine.notices.tell(space, { ...asked(request), conversationId, title: job.title });
    }
    // A job that waits for a person leaves its place to the next one.
    if (request) this.#next();
    return request !== undefined;
  }

  // Control

  create(space: UserSpace, input: NewJob): Job {
    if (!this.#s.workspaceExists(space, input.workspaceId)) throw notFound("workspace");
    const defaults = this.#s.settings().limits;
    const limits: JobLimits = { turns: Math.min(input.limits?.turns ?? defaults.turns, 1000), minutes: Math.min(input.limits?.minutes ?? defaults.minutes, defaults.minutes) };
    const title = input.title?.trim() || (input.prompt.replace(/\s+/g, " ").trim().slice(0, 80) || "Job");
    const conversation = this.#s.createConversation(space, { workspaceId: input.workspaceId, model: input.model, mode: input.mode, title });
    if (input.web) space.conversations.update(conversation.id, { web: "on", ...(input.searchesAsk ? {} : { consents: [...conversation.consents, "web:searches"] }) });
    const id = newId();
    const stored: Stored = { title, prompt: input.prompt, workspaceId: input.workspaceId, limits, scheduleId: input.scheduleId ?? null, startedAt: null, endedAt: null, summary: "", problem: "", spentMs: 0, ...(input.web === undefined ? {} : { web: input.web }) };
    const place = Number(space.db.get("SELECT coalesce(max(place), 0) + 1 AS next FROM jobs")?.next);
    space.db.run("INSERT INTO jobs VALUES (?, ?, 'queued', ?, ?, ?)", id, conversation.id, place, now(), JSON.stringify(stored));
    this.#record(space, id, "state", { state: "queued" });
    this.#s.push(space.id, { type: "job.changed", job: this.get(space, id) });
    this.#next();
    return this.get(space, id);
  }
  async #halt(space: UserSpace, job: Job, state: JobState, change: Partial<Stored> = {}): Promise<Job> {
    this.#stopping.set(job.id, state);
    try {
      await this.#s.engine.stop(job.conversationId);
      this.#stopWork(job.id);
      try { return this.#change(space, job.id, state, change); } catch (error) {
        // The work has stopped. What was wanted is written down once the database is back.
        if (error instanceof DatabaseError) this.#unsettled.set(job.id, { space, end: { state, change } });
        throw error;
      }
    } finally { this.#stopping.delete(job.id); this.#next(); }
  }
  async pause(space: UserSpace, id: string): Promise<Job> {
    const job = this.get(space, id);
    if (![...underWay, "queued"].includes(job.state)) throw new UserError("conflict", "Only a queued or running job can be paused.");
    return this.#halt(space, job, "paused");
  }
  resume(space: UserSpace, id: string): Job {
    const job = this.get(space, id);
    if (!["paused", "failed"].includes(job.state)) throw new UserError("conflict", "Only a paused or failed job can be resumed.");
    if (space.conversations.path(job.conversationId).some((event) => event.kind === "user")) {
      // While it is being summarised its history must not move, so the note waits until the job runs.
      if (this.#s.engine.isRunning(job.conversationId)) this.#toNote.add(id);
      else { this.#toNote.delete(id); this.#s.engine.noteGoOn(space, job.conversationId); }
    }
    const resumed = this.#change(space, id, "queued", { problem: "", endedAt: null, spentMs: 0 });
    this.#next();
    return resumed;
  }
  async cancel(space: UserSpace, id: string): Promise<Job> {
    const job = this.get(space, id);
    if (!active.includes(job.state)) throw new UserError("conflict", "That job has already ended.");
    return this.#halt(space, job, "cancelled", { endedAt: now() });
  }
  move(space: UserSpace, id: string, position: number): Job[] {
    if (this.get(space, id).state !== "queued") throw new UserError("conflict", "Only a queued job has a place in the queue.");
    const order = space.db.all("SELECT id FROM jobs WHERE state = 'queued' ORDER BY place").map((row) => String(row.id)).filter((entry) => entry !== id);
    order.splice(position - 1, 0, id);
    space.db.transaction(() => order.forEach((entry, index) => space.db.run("UPDATE jobs SET place = ? WHERE id = ?", index + 1, entry)));
    for (const entry of order) this.#s.push(space.id, { type: "job.changed", job: this.get(space, entry) });
    return this.list(space);
  }
  delete(space: UserSpace, id: string): string {
    const job = this.get(space, id);
    if (active.includes(job.state)) throw new UserError("conflict", "Cancel the job before deleting it.");
    this.#s.push(space.id, { type: "job.deleted", id });
    return job.conversationId;
  }

  // The queue

  /** Starts jobs until nothing more can start. A host works for one person at a time. */
  #next(): void {
    if (this.#closed || !this.#started) return;
    const { runningJobs } = this.#s.settings().limits;
    /** What runs on each host: whose jobs, and the smallest number of requests among their connections. */
    const hosts = new Map<string, { people: string[]; most: number }>();
    const take = (person: string, place: Place | undefined) => {
      if (!place) return;
      const { people, most } = hosts.get(place.host) ?? { people: [], most: place.most };
      hosts.set(place.host, { people: [...people, person], most: Math.min(most, place.most) });
    };
    const everyone = this.#spaces().map((space) => {
      const jobs = space.db.all("SELECT id, conversation_id, state FROM jobs WHERE state IN ('queued', 'running') ORDER BY place")
        .map((row) => ({ id: String(row.id), running: row.state === "running", places: this.#places(space, String(row.conversation_id), row.state === "running") }));
      const running = jobs.filter((job) => job.running);
      for (const place of running.flatMap((job) => job.places)) take(space.id, place);
      return { space, running: running.length, queued: jobs.filter((job) => !job.running).map(({ id, places: [place] }) => ({ id, place })) };
    });
    type Person = (typeof everyone)[number];
    const fits = (person: Person, place: Place): boolean => {
      const host = hosts.get(place.host);
      if (!host) return true;
      const wanted = everyone.some((other) => other !== person && other.queued.some((job) => job.place?.host === place.host));
      return !wanted && host.people.every((id) => id === person.space.id) && host.people.length < Math.min(host.most, place.most);
    };
    /** The first job that can start. One for a busy host holds back only those behind it for the same host. */
    const first = (person: Person) => person.queued.find(({ place }, index) =>
      // Without its connection it starts and fails with the reason, and is out of the way.
      !place || (fits(person, place) && !person.queued.slice(0, index).some((job) => job.place?.host === place.host)));
    for (;;) {
      const ready = everyone.flatMap((person) => { const job = person.running < runningJobs ? first(person) : undefined; return job ? [{ person, job }] : []; });
      // Whoever was served longest ago goes first.
      const [next] = ready.sort((a, b) => (this.#lastServed.get(a.person.space.id) ?? -1) - (this.#lastServed.get(b.person.space.id) ?? -1));
      if (!next) return;
      const { person, job } = next;
      person.queued = person.queued.filter((entry) => entry !== job);
      person.running++;
      take(person.space.id, job.place);
      this.#lastServed.set(person.space.id, this.#turn++);
      this.#run(person.space, job.id);
    }
  }
  #run(space: UserSpace, id: string): void {
    const started = this.get(space, id);
    let job: Job;
    try { job = this.#change(space, id, "running", { startedAt: started.startedAt ?? now(), problem: "" }); } catch (error) {
      // It may or may not have been written, and nothing is running.
      if (error instanceof DatabaseError) this.#unsettled.set(id, { space });
      throw error;
    }
    void (async () => {
      const store = space.conversations;
      if (!this.#s.workspaceExists(space, job.workspaceId)) throw new UserError("not-found", "Its workspace was deleted.");
      if (store.path(job.conversationId).some((event) => event.kind === "user")) {
        // The person may be having it summarised, and that must not find its history moved.
        if (this.#s.engine.isRunning(job.conversationId)) throw new UserError("conflict", "This conversation is still working. Resume the job when it has finished.");
        if (this.#toNote.delete(id)) this.#s.engine.noteGoOn(space, job.conversationId);
        else this.#s.engine.beforeMarker(space, job.conversationId);
        await this.#s.engine.resume(space, job.conversationId, priority.job);
      } else await (await this.#s.engine.send(space, job.conversationId, { text: job.prompt, attachments: [] }, { level: priority.job })).finished;
      if (this.#s.engine.wasCut(job.conversationId)) throw new DatabaseError("The connection to the database was lost.", "unreachable");
      this.#settle(space, id);
    })().catch((error: unknown) => {
      if (!(error instanceof UserError)) this.#s.log(`Job ${id}: ${error instanceof Error ? (error.stack ?? error.message) : String(error)}`);
      if (this.#stopping.has(id) || this.#leaving.has(space.id)) return;
      this.#stopWork(id);
      if (error instanceof DatabaseError) { this.#unsettled.set(id, { space }); return; }
      this.#quietly(space, id, () => {
        // Paused or cancelled just before.
        if (underWay.includes(this.get(space, id).state)) this.#end(space, id, "failed", { problem: error instanceof UserError ? error.message : "Something went wrong inside the server." });
      });
    });
  }
  #settle(space: UserSpace, id: string): void {
    if (this.#stopping.has(id) || this.#closed) return;
    const job = this.get(space, id);
    if (!underWay.includes(job.state)) return;
    const last = space.conversations.path(job.conversationId).findLast((event) => event.kind === "assistant");
    const body = last?.kind === "assistant" ? last.body : undefined;
    const answered = body?.finish === "stop" || body?.finish === "length";
    // Stopped with a message unread that was sent after the last reply. Resuming the job answers it.
    if (answered && this.#s.engine.needsWork(space, job.conversationId)) this.#end(space, id, "paused", { problem: "Stopped." });
    else if (answered) this.#end(space, id, "finished", { summary: body.text });
    else if (body?.finish === "stopped") this.#end(space, id, "paused", { problem: body.problem ?? "Stopped." });
    else this.#end(space, id, "failed", { problem: body?.problem ?? "The model gave no answer." });
  }
  #end(space: UserSpace, id: string, state: "finished" | "failed" | "paused", change: Partial<Stored>): void {
    this.#stopWork(id);
    const job = this.#change(space, id, state, { ...change, ...(state === "paused" ? {} : { endedAt: now() }) });
    this.#tellEnd(space, job, state);
    this.#next();
  }
  #tellEnd(space: UserSpace, job: Job, state: "finished" | "failed" | "paused"): void { this.#s.engine.notices.tell(space, { kind: "job", conversationId: job.conversationId, title: job.title, ...jobEnded(state, job) }); }
  #stopWork(id: string): void { this.#stopClock(id); this.#asked.delete(id); }

  // Schedules

  #schedule(row: Row): Schedule { return { ...(JSON.parse(String(row.body)) as Omit<Schedule, "id" | "version">), id: String(row.id), version: Number(row.version) }; }
  schedules(space: UserSpace): Schedule[] { return space.db.all("SELECT * FROM schedules ORDER BY id").map((row) => this.#schedule(row)); }
  #saveSchedule(space: UserSpace, id: string, body: Omit<Schedule, "id" | "version">): Schedule {
    const text = JSON.stringify(body);
    space.db.run("INSERT INTO schedules VALUES (?, 1, ?, ?, ?) ON CONFLICT(id) DO UPDATE SET version = schedules.version + 1, hash = excluded.hash, updated_at = excluded.updated_at, body = excluded.body", id, sha256(text), now(), text);
    this.#s.push(space.id, { type: "schedules.changed" });
    return this.#schedule(space.db.get("SELECT * FROM schedules WHERE id = ?", id) as Row);
  }
  saveSchedule(space: UserSpace, input: { id?: string | undefined; name: string; prompt: string; workspaceId: string; mode: PermissionMode; model?: ModelRef | null | undefined; limits?: { turns?: number | undefined; minutes?: number | undefined } | undefined; enabled: boolean; cron: string; timeZone: string; web?: boolean | undefined }): Schedule {
    if (!this.#s.workspaceExists(space, input.workspaceId)) throw notFound("workspace");
    const existing = input.id ? this.schedules(space).find((entry) => entry.id === input.id) : undefined;
    if (input.id && !existing) throw notFound("schedule");
    parseCron(input.cron);
    const next = nextRun(input.cron, input.timeZone, this.#clock());
    if (next === undefined) throw new UserError("invalid", "That schedule never comes round.");
    const { turns, minutes } = this.#s.settings().limits;
    const web = input.web ?? existing?.web;
    return this.#saveSchedule(space, existing?.id ?? newId(), {
      name: input.name, prompt: input.prompt, workspaceId: input.workspaceId, mode: input.mode, model: input.model ?? null, limits: { turns: input.limits?.turns ?? turns, minutes: input.limits?.minutes ?? minutes },
      enabled: input.enabled, cron: input.cron.trim(), timeZone: input.timeZone, nextRunAt: input.enabled ? new Date(next).toISOString() : null, lastRunAt: existing?.lastRunAt ?? null, lastJobId: existing?.lastJobId ?? null, ...(web === undefined ? {} : { web }),
    });
  }
  deleteSchedule(space: UserSpace, id: string): void { if (!space.db.run("DELETE FROM schedules WHERE id = ?", id)) throw notFound("schedule"); this.#s.push(space.id, { type: "schedules.changed" }); }
  /** Gives every schedule that has the one limit of steps the other. */
  raiseSteps(space: UserSpace, from: number, to: number): void {
    for (const { id, version: _version, ...body } of this.schedules(space)) if (body.limits.turns === from) this.#saveSchedule(space, id, { ...body, limits: { ...body.limits, turns: to } });
  }
  runSchedule(space: UserSpace, id: string): Job {
    const schedule = this.schedules(space).find((entry) => entry.id === id);
    if (!schedule) throw notFound("schedule");
    const job = this.create(space, { prompt: schedule.prompt, title: schedule.name, workspaceId: schedule.workspaceId, model: schedule.model ?? undefined, mode: schedule.mode, limits: schedule.limits, scheduleId: id, web: schedule.web });
    const { id: _id, version: _version, ...body } = schedule;
    this.#saveSchedule(space, id, { ...body, lastRunAt: now(), lastJobId: job.id });
    return job;
  }
  /** Starts what is due. Runs missed while the server was off are due too, once. */
  checkSchedules(): void {
    const at = this.#clock();
    for (const space of this.#spaces()) {
      for (const schedule of this.schedules(space)) {
        if (!schedule.enabled || !schedule.nextRunAt || Date.parse(schedule.nextRunAt) > at) continue;
        const { id, version: _version, ...body } = schedule;
        const next = nextRun(schedule.cron, schedule.timeZone, at);
        this.#saveSchedule(space, id, { ...body, nextRunAt: next === undefined ? null : new Date(next).toISOString() });
        try { this.runSchedule(space, id); } catch (error) {
          this.#s.engine.notices.tell(space, { kind: "schedule", title: schedule.name, ...notStarted(error instanceof Error ? error.message : String(error)) });
        }
      }
    }
  }

  /** Straight back to the front of the person's queue. */
  #requeue(space: UserSpace, id: string, what: string): void {
    const job = this.get(space, id);
    if (!underWay.includes(job.state)) return;
    this.#s.engine.beforeMarker(space, job.conversationId);
    this.#s.engine.closeOpenCalls(space, job.conversationId, `${what} while this was running, so it may have been done in part. Check before doing it again.`);
    space.db.run("UPDATE jobs SET place = (SELECT min(place) FROM jobs) - 1 WHERE id = ?", job.id);
    this.#change(space, job.id, "queued");
  }
  /** Once the database is back, jobs it cut short go on from their last completed step. */
  #takeUp(): void {
    for (const [id, { space, end }] of this.#unsettled) {
      this.#stopWork(id);
      if (!this.#leaving.has(space.id) && space.db.get("SELECT 1 AS one FROM jobs WHERE id = ?", id)) {
        if (end) this.#change(space, id, end.state, end.change);
        else this.#requeue(space, id, "The database was away");
      }
      this.#clocks.delete(id);
      this.#unsettled.delete(id);
    }
  }

  /** On start: work a restart cut short goes on from its last completed step. */
  start(): void {
    if (this.#closed) return;
    for (const space of this.#spaces()) {
      for (const row of space.db.all("SELECT id FROM jobs WHERE state IN ('running', 'waiting_approval', 'waiting_answer') ORDER BY place")) this.#requeue(space, String(row.id), "The server restarted");
    }
    this.#started = true;
    this.checkSchedules();
    this.#next();
    this.#interval = setInterval(() => this.tick(), 10_000);
  }
  /** Every ten seconds. */
  tick(): void {
    if (this.#closed) return;
    this.#checkClocks();
    try { this.#takeUp(); this.checkSchedules(); this.#next(); } catch (error) { this.#s.log(`Schedules: ${String(error)}`); }
  }
  /** Leaves states as they are, so a restart knows what was running. */
  close(): void { this.#closed = true; clearInterval(this.#interval); for (const id of this.#clocks.keys()) this.#stopWork(id); }
}

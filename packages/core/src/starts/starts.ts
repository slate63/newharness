import type { Attachment, Job, JobLimits, ModelRef, PermissionMode, PushedEvent, Schedule, ServerSettings, Start, StartDraft, StartRun } from "@newharness/protocol";
import type { Engine } from "../conversation/engine.ts";
import { notFound, UserError } from "../errors.ts";
import { nextRun, parseCron } from "../jobs/cron.ts";
import type { Jobs, StartedBy, Starter } from "../jobs/jobs.ts";
import { jobEnded, notStarted } from "../notices/texts.ts";
import type { Services } from "../server/services.ts";
import { DatabaseError, jsonFor, type Row } from "../storage/database.ts";
import { newId, now, sha256 } from "../storage/ids.ts";
import type { UserSpace, UserSpaces } from "../users/space.ts";
import { copyWork, type StartCopy } from "../workspace/copy-work.ts";
import { checkCopy, checkDraft } from "./check.ts";
import { attachContent, betweenArrivals } from "./content.ts";
import type { NamedTool } from "./unattended.ts";

export type StartServices = {
  jobs: Pick<Jobs, "create" | "get" | "goingFor">; engine: Pick<Engine, "notices" | "announce">; settings: () => ServerSettings; push: (userId: string, event: PushedEvent) => void;
  workspaceExists: (space: UserSpace, id: string) => boolean; projectExists: (space: UserSpace, id: string) => boolean; log: (line: string) => void; clock?: () => number;
  /** Why no copy can be made of a workspace, or undefined. */
  copyRefusal: (space: UserSpace, workspaceId: string) => string | undefined;
  /** The copy that the next run works in, brought up to date. `kept` is the one of the runs before. */
  copyFor: (space: UserSpace, workspaceId: string, kept: string | undefined) => Promise<StartCopy>;
  /** The start is gone. Its copy goes too, unless it holds something to bring back. */
  dropCopy: (space: UserSpace, copyId: string) => void;
  /** Attaches what came from outside to the conversation it began. */
  attach: (space: UserSpace, conversationId: string, content: string | null, startedBy: StartedBy) => Promise<Attachment>;
};
export type ScheduleInput = {
  id?: string | undefined; name: string; prompt: string; workspaceId: string; mode: PermissionMode; model?: ModelRef | null | undefined; limits?: { turns?: number | undefined; minutes?: number | undefined } | undefined;
  enabled: boolean; cron: string; timeZone: string; web?: boolean | undefined;
};

type Kept = Pick<Schedule, "nextRunAt" | "lastRunAt" | "lastJobId"> & { problem?: string; /** The tools of `tools`, as they were when the person named them. */ named?: NamedTool[]; /** The copy of the workspace that its runs work in. */ copyId?: string };
/** As schedules were always written, and as `schedules.save` still writes them. */
type OldBody = Omit<Schedule, "id" | "version"> & Kept;
type NewBody = StartDraft & Kept;
type Body = OldBody | NewBody;
const isNew = (body: Body): body is NewBody => "when" in body;
/** An old one is repeating agent work that behaves as it always has. */
const draftOf = (body: Body): StartDraft => (isNew(body)
  ? { name: body.name, enabled: body.enabled, when: body.when, does: body.does, prompt: body.prompt, model: body.model, ifStillGoing: body.ifStillGoing, withLast: body.withLast, tellMe: body.tellMe, whenAsked: body.whenAsked, tools: body.tools }
  : {
    name: body.name, enabled: body.enabled, prompt: body.prompt, model: body.model, when: { kind: "repeat", cron: body.cron, timeZone: body.timeZone },
    does: { kind: "agent", workspaceId: body.workspaceId, ownCopy: false, mode: body.mode, limits: body.limits, web: body.web ?? false, hosts: true },
    ifStillGoing: "after", withLast: false, tellMe: "always", whenAsked: "wait", tools: [],
  });

const day = 86_400_000;
const mostRuns = 100;
const mostKeys = 10_000;
const mostFailures = 5;
/** So many of its newest chats stay in the list. */
const mostChats = 10;
const mostContent = 20_000_000;
/** So many calls of other programs wait for the next run. */
const mostCalls = 50;
const hour = 3_600_000;
/** So much of the content is sent to a page. */
const shownContent = 10_000;
const isNothing = (answer: string): boolean => /^nothing\.?$/i.test(answer.trim());

/** What starts by itself: when it is due, what it begins, and what became of it. Everything stands in the person's own tables. */
export class Starts implements Starter {
  readonly #s: StartServices;
  readonly #clock: () => number;
  /** Runs whose copy is being made or brought up to date, by the id of the run. */
  readonly #preparing = new Map<string, { startId: string; done: Promise<void> }>();
  /** Called at every look at the clock, for the starts that watch something. */
  watch: (spaces: readonly UserSpace[], at: number) => void = () => {};
  constructor(services: StartServices) { this.#s = services; this.#clock = services.clock ?? Date.now; }

  // Reading

  #row(space: UserSpace, id: string): Row {
    const row = space.db.get("SELECT * FROM schedules WHERE id = ?", id);
    if (!row) throw notFound("start");
    return row;
  }
  #body(row: Row): Body { return JSON.parse(String(row.body)) as Body; }
  #run(space: UserSpace, row: Row): StartRun {
    const conversationId = row.conversation_id === null ? null : String(row.conversation_id);
    const there = conversationId !== null && space.has(conversationId);
    return {
      id: String(row.id), startId: String(row.start_id), at: String(row.at), state: row.state as StartRun["state"], reason: String(row.reason),
      conversationId: there ? conversationId : null, jobId: there && row.job_id !== null ? String(row.job_id) : null, content: row.content === null ? null : String(row.content).slice(0, shownContent),
    };
  }
  #start(space: UserSpace, row: Row, last: Row | undefined): Start {
    const body = this.#body(row);
    return { ...draftOf(body), id: String(row.id), version: Number(row.version), nextRunAt: body.nextRunAt, last: last ? this.#run(space, last) : null, address: null, problem: body.problem ?? "" };
  }
  list(space: UserSpace): Start[] {
    const last = new Map(space.db.all("SELECT DISTINCT ON (start_id) * FROM start_runs ORDER BY start_id, at DESC").map((row) => [String(row.start_id), row]));
    return space.db.all("SELECT * FROM schedules ORDER BY id").map((row) => this.#start(space, row, last.get(String(row.id))));
  }
  get(space: UserSpace, id: string): Start { return this.#start(space, this.#row(space, id), space.db.get("SELECT * FROM start_runs WHERE start_id = ? ORDER BY at DESC LIMIT 1", id)); }
  history(space: UserSpace, id: string): StartRun[] {
    this.#row(space, id);
    return space.db.all("SELECT * FROM start_runs WHERE start_id = ? ORDER BY at DESC", id).map((row) => this.#run(space, row));
  }
  /** The run a conversation belongs to, while its start is there and the run is still in the history. */
  runOf(space: UserSpace, conversationId: string): { start: Start; run: StartRun } | undefined {
    const row = space.db.get("SELECT * FROM start_runs WHERE conversation_id = ?", conversationId);
    return row && { start: this.get(space, String(row.start_id)), run: this.#run(space, row) };
  }
  /** The newest run before this conversation's own that finished with something to tell. */
  lastFinished(space: UserSpace, startId: string, conversationId: string): { conversationId: string; answer: string } | undefined {
    const row = space.db.get("SELECT r.conversation_id, r.job_id FROM start_runs r JOIN jobs j ON j.id = r.job_id WHERE r.start_id = ? AND r.state = 'finished' AND r.conversation_id <> ? ORDER BY r.at DESC LIMIT 1", startId, conversationId);
    return row && { conversationId: String(row.conversation_id), answer: this.#s.jobs.get(space, String(row.job_id)).summary };
  }

  // Changing

  #tellPages(space: UserSpace): void { this.#s.push(space.id, { type: "schedules.changed" }); this.#s.push(space.id, { type: "starts.changed" }); }
  #write(space: UserSpace, id: string, body: Body): void {
    const text = JSON.stringify(body);
    space.db.run("INSERT INTO schedules VALUES (?, 1, ?, ?, ?) ON CONFLICT(id) DO UPDATE SET version = schedules.version + 1, hash = excluded.hash, updated_at = excluded.updated_at, body = excluded.body", id, sha256(text), now(), text);
    this.#tellPages(space);
  }
  #change(space: UserSpace, id: string, change: Partial<Kept & { enabled: boolean }>): void { this.#write(space, id, { ...this.#body(this.#row(space, id)), ...change }); }
  /** When it is due next. Refuses what never comes round, also while it is switched off. */
  #next({ when, enabled }: StartDraft): string | null {
    if (when.kind === "once") {
      const at = Date.parse(when.at);
      if (Number.isNaN(at)) throw new UserError("invalid", "That is not a time.");
      if (enabled && at <= this.#clock()) throw new UserError("invalid", "That time has passed.");
      return enabled ? new Date(at).toISOString() : null;
    }
    if (when.kind !== "repeat") return null;
    parseCron(when.cron);
    const next = nextRun(when.cron, when.timeZone, this.#clock());
    if (next === undefined) throw new UserError("invalid", "That schedule never comes round.");
    return enabled ? new Date(next).toISOString() : null;
  }
  #save(space: UserSpace, id: string, body: Body): void {
    // Whoever saves it has looked at it, so failures from before do not count any more.
    space.db.transaction(() => { this.#write(space, id, { ...body, problem: "" }); this.#setFailures(space, id, 0); });
  }
  save(space: UserSpace, { id, start }: { id?: string | undefined; start: StartDraft }, named: NamedTool[] = []): Start {
    const existing = id === undefined ? undefined : this.#body(this.#row(space, id));
    checkDraft(start);
    if (start.does.kind === "agent" && !this.#s.workspaceExists(space, start.does.workspaceId)) throw notFound("workspace");
    if (start.does.kind === "chat" && start.does.projectId !== null && !this.#s.projectExists(space, start.does.projectId)) throw notFound("project");
    if (start.does.kind === "agent" && start.does.ownCopy) {
      const refusal = this.#s.copyRefusal(space, start.does.workspaceId);
      if (refusal) throw new UserError("refused", refusal);
    }
    const when = start.when.kind === "repeat" ? { ...start.when, cron: start.when.cron.trim() } : start.when;
    const startId = id ?? newId();
    this.#save(space, startId, { ...start, when, nextRunAt: this.#next({ ...start, when }), lastRunAt: existing?.lastRunAt ?? null, lastJobId: existing?.lastJobId ?? null, ...(named.length ? { named } : {}), ...(existing?.copyId === undefined ? {} : { copyId: existing.copyId }) });
    return this.get(space, startId);
  }
  /** What the person agreed to when they named the tools. One that is not among them asks as usual. */
  namedTools(space: UserSpace, id: string): NamedTool[] {
    const { named = [], ...body } = this.#body(this.#row(space, id));
    const { tools } = draftOf(body as Body);
    return named.filter(({ full }) => tools.includes(full));
  }
  delete(space: UserSpace, id: string): void {
    const row = space.db.get("SELECT * FROM schedules WHERE id = ?", id);
    if (!row || !space.db.run("DELETE FROM schedules WHERE id = ?", id)) throw notFound("start");
    const { copyId } = this.#body(row);
    if (copyId !== undefined) this.#s.dropCopy(space, copyId);
    this.#tellPages(space);
  }

  // Schedules: the repeating agent work among the starts, in the shape it has always had

  #schedule(row: Row): Schedule | undefined {
    const body = this.#body(row);
    const { when, does, name, prompt, model, enabled } = draftOf(body);
    if (when.kind !== "repeat" || does.kind !== "agent") return undefined;
    const web = isNew(body) ? does.web : body.web;
    return {
      id: String(row.id), version: Number(row.version), name, prompt, workspaceId: does.workspaceId, mode: does.mode, model, limits: does.limits, enabled, cron: when.cron, timeZone: when.timeZone,
      nextRunAt: body.nextRunAt, lastRunAt: body.lastRunAt, lastJobId: body.lastJobId, ...(web === undefined ? {} : { web }),
    };
  }
  schedules(space: UserSpace): Schedule[] { return space.db.all("SELECT * FROM schedules ORDER BY id").flatMap((row) => this.#schedule(row) ?? []); }
  schedule(space: UserSpace, id: string): Schedule {
    const row = space.db.get("SELECT * FROM schedules WHERE id = ?", id);
    const schedule = row && this.#schedule(row);
    if (!schedule) throw notFound("schedule");
    return schedule;
  }
  saveSchedule(space: UserSpace, input: ScheduleInput): Schedule {
    if (!this.#s.workspaceExists(space, input.workspaceId)) throw notFound("workspace");
    const existing = input.id === undefined ? undefined : this.schedule(space, input.id);
    const id = existing?.id ?? newId();
    const usual = this.#s.settings().limits;
    const { name, prompt, workspaceId, mode, enabled, timeZone, cron } = input;
    const limits: JobLimits = { turns: input.limits?.turns ?? usual.turns, minutes: input.limits?.minutes ?? usual.minutes };
    const web = input.web ?? existing?.web;
    const old: OldBody = { name, prompt, workspaceId, mode, model: input.model ?? null, limits, enabled, cron: cron.trim(), timeZone, nextRunAt: null, lastRunAt: existing?.lastRunAt ?? null, lastJobId: existing?.lastJobId ?? null, ...(web === undefined ? {} : { web }) };
    const kept = existing && this.#body(this.#row(space, id));
    const { when, does, model } = draftOf(old);
    // What only the newer shape can say stays as it is.
    const body: Body = kept && isNew(kept) ? { ...kept, name, prompt, enabled, model, when, does } : old;
    this.#save(space, id, { ...body, nextRunAt: this.#next(draftOf(body)) });
    return this.schedule(space, id);
  }
  /** Gives every schedule that has the one limit of steps the other. */
  raiseSteps(space: UserSpace, from: number, to: number): void {
    for (const { id, version: _version, ...body } of this.schedules(space)) {
      if (body.limits.turns !== from) continue;
      const stored = this.#body(this.#row(space, id));
      const limits = { ...body.limits, turns: to };
      this.#write(space, id, isNew(stored) ? { ...stored, does: { ...stored.does, limits } as StartDraft["does"] } : { ...stored, limits });
    }
  }
  /** Begins one now and returns its job. What keeps it from beginning is an error, as for a job that is started by hand. */
  async runSchedule(space: UserSpace, id: string): Promise<Job> {
    this.schedule(space, id);
    const { run, problem } = this.#launch(space, this.get(space, id), { byHand: true });
    if (problem) throw problem;
    await this.#preparing.get(run.id)?.done;
    const { jobId, reason } = this.#readRun(space, run.id);
    if (!jobId) throw new UserError("conflict", reason || "It did not begin.");
    return this.#s.jobs.get(space, jobId);
  }

  // Keys of what came in, so that nothing starts work twice

  known(space: UserSpace, startId: string, key: string): boolean { return space.db.get("SELECT 1 AS one FROM start_keys WHERE start_id = ? AND key = ?", startId, key) !== undefined; }
  /** Keeps the newest ten thousand. */
  remember(space: UserSpace, startId: string, keys: readonly string[]): void {
    space.db.transaction(() => {
      const at = this.#after(space.db.get("SELECT max(at) AS at FROM start_keys WHERE start_id = ?", startId)?.at);
      space.db.run("INSERT INTO start_keys SELECT DISTINCT ?, value, ? FROM jsonb_array_elements_text(?::jsonb) ON CONFLICT DO NOTHING", startId, at, jsonFor(keys));
      space.db.run("DELETE FROM start_keys WHERE start_id = ? AND key IN (SELECT key FROM start_keys WHERE start_id = ? ORDER BY at DESC, key OFFSET ?)", startId, startId, mostKeys);
    });
  }
  /** Now, but always later than the last one, so that the oldest can be told. */
  #after(last: unknown): string { return new Date(Math.max(this.#clock(), typeof last === "string" ? Date.parse(last) + 1 : 0)).toISOString(); }

  // Runs

  #record(space: UserSpace, startId: string, state: StartRun["state"], reason: string, content: string | null = null): string {
    const id = newId();
    space.db.transaction(() => {
      const at = this.#after(space.db.get("SELECT max(at) AS at FROM start_runs WHERE start_id = ?", startId)?.at);
      space.db.run("INSERT INTO start_runs VALUES (?, ?, ?, ?, ?, NULL, NULL, ?)", id, startId, at, state, reason, content);
      // One that has not ended is still needed, however old it is.
      space.db.run("DELETE FROM start_runs WHERE state NOT IN ('started', 'waiting') AND id IN (SELECT id FROM start_runs WHERE start_id = ? ORDER BY at DESC OFFSET ?)", startId, mostRuns);
      if (content !== null) {
        // One that waits has not given it to the model yet.
        space.db.run("UPDATE start_runs SET content = NULL WHERE state <> 'waiting' AND id IN (SELECT id FROM (SELECT id, sum(octet_length(content)) OVER (ORDER BY at DESC) AS total FROM start_runs WHERE start_id = ? AND content IS NOT NULL) kept WHERE total > ?)", startId, mostContent);
      }
    });
    this.#s.push(space.id, { type: "starts.changed" });
    return id;
  }
  #setRun(space: UserSpace, id: string, state: StartRun["state"], reason: string): void {
    space.db.run("UPDATE start_runs SET state = ?, reason = ? WHERE id = ?", state, reason, id);
    this.#s.push(space.id, { type: "starts.changed" });
  }
  #readRun(space: UserSpace, id: string): StartRun { return this.#run(space, space.db.get("SELECT * FROM start_runs WHERE id = ?", id) as Row); }
  #setFailures(space: UserSpace, startId: string, failures: number): void {
    space.db.run("INSERT INTO start_state VALUES (?, 0, ?, '{}') ON CONFLICT(start_id) DO UPDATE SET failures = excluded.failures", startId, failures);
  }
  /** Counts a run that failed, and after five in a row switches the start off. Returns whether it did, which the person is then told. */
  #failed(space: UserSpace, start: Start): boolean {
    const failures = Number(space.db.get("SELECT failures FROM start_state WHERE start_id = ?", start.id)?.failures ?? 0) + 1;
    this.#setFailures(space, start.id, failures);
    if (failures < mostFailures || !this.#body(this.#row(space, start.id)).enabled) return false;
    this.switchOff(space, start, `${start.name} failed five times and is switched off.`);
    return true;
  }
  /** Switches it off and tells the person why. */
  switchOff(space: UserSpace, { id, name }: Start, problem: string): void {
    this.#change(space, id, { enabled: false, nextRunAt: null, problem });
    this.#s.engine.notices.tell(space, { kind: "schedule", title: name, state: problem, text: "" });
  }
  /** Why it does not do its work now, though it is on; empty when it does. */
  setProblem(space: UserSpace, id: string, problem: string): void { if ((this.#body(this.#row(space, id)).problem ?? "") !== problem) this.#change(space, id, { problem }); }

  /**
   * One run. When the last one still goes, it is left out, or waits for it. `content` is what came from outside. It is kept in the history, and the
   * model reads it in an attached file. It counts as private unless `private` is false.
   */
  begin(space: UserSpace, start: Start, { content: given, private: isPrivate = true, by }: { content?: string; private?: boolean; by: "time" | "hand" | "outside" }): StartRun {
    // The database keeps no such character.
    const content = given?.replaceAll("\0", "");
    // Whoever begins one by hand has seen what goes on.
    if (by === "hand") return this.#launch(space, start, { byHand: true, content, isPrivate }).run;
    const { id, begins } = this.#enter(space, start, content, isPrivate);
    return begins ? this.#launch(space, start, { byHand: false, runId: id, content, isPrivate }).run : this.#readRun(space, id);
  }
  /** Writes down a run and whether it may begin now. Until it has begun it stands there as waiting, so that a restart in between loses nothing. */
  #enter(space: UserSpace, start: Start, content: string | undefined, isPrivate: boolean): { id: string; begins: boolean } {
    const going = this.#s.jobs.goingFor(space, start.id);
    const waits = space.db.get("SELECT 1 AS one FROM start_runs WHERE start_id = ? AND state = 'waiting'", start.id) !== undefined;
    const begins = !going.length && !waits;
    const [state, reason] = begins ? ["waiting", ""] as const : start.ifStillGoing === "skip"
      ? ["skipped", going.some((each) => each === "waiting_approval" || each === "waiting_answer") ? "Skipped, because the last run still waits for you." : "Skipped, because the last run still goes."] as const
      : waits ? ["skipped", "Skipped, because another run already waits for the last one to end."] as const : ["waiting", "It begins when the last run has ended."] as const;
    const id = this.#record(space, start.id, state, reason, content ?? null);
    // Only one waits at a time.
    if (state === "waiting") space.db.run("INSERT INTO start_state VALUES (?, 0, 0, ?) ON CONFLICT(start_id) DO UPDATE SET body = (start_state.body::jsonb || excluded.body::jsonb)::text", start.id, JSON.stringify({ publicRun: isPrivate ? null : id }));
    return { id, begins };
  }
  /** Whether what a waiting run brings is known to be public. */
  #isPublic(space: UserSpace, startId: string, runId: string): boolean {
    return space.db.get("SELECT body::jsonb->>'publicRun' AS id FROM start_state WHERE start_id = ?", startId)?.id === runId;
  }
  runNow(space: UserSpace, id: string): StartRun { return this.begin(space, this.get(space, id), { by: "hand" }); }

  #launch(space: UserSpace, start: Start, { byHand, runId, content, isPrivate = true, copyId }: { byHand: boolean; runId?: string; content?: string | undefined; isPrivate?: boolean; /** The copy it works in is ready. */ copyId?: string }): { run: StartRun; problem?: UserError } {
    const { does, name, prompt } = start;
    if (does.kind === "agent" && does.ownCopy && copyId === undefined) return this.#prepare(space, start, { byHand, runId, content, isPrivate });
    const id = runId ?? this.#record(space, start.id, "started", "", content ?? null);
    const lastRunAt = new Date(this.#clock()).toISOString();
    try {
      if (does.kind === "tell") {
        this.#setRun(space, id, "finished", "");
        this.#change(space, start.id, { lastRunAt });
        this.#s.engine.notices.tell(space, { kind: "schedule", title: name, ...(content === undefined ? { state: "It is time.", text: prompt } : { state: "Something new came in.", text: prompt.trim() || content.slice(0, 1000) }) });
        return { run: this.#readRun(space, id) };
      }
      if (does.kind === "research") throw new UserError("unavailable", "Research cannot start by itself on this server yet.");
      checkCopy(start, content !== undefined);
      if (does.kind === "agent" && !this.#s.workspaceExists(space, does.workspaceId)) throw new UserError("not-found", "Its workspace was deleted.");
      if (does.kind === "chat" && does.projectId !== null && !this.#s.projectExists(space, does.projectId)) throw new UserError("not-found", "Its project was deleted.");
      const place = does.kind === "agent" ? { kind: "agent" as const, workspaceId: copyId ?? does.workspaceId, mode: does.mode, limits: does.limits, hostsClosed: !does.hosts } : { kind: "chat" as const, workspaceId: null, projectId: does.projectId, mode: "ask" as const };
      const job = this.#s.jobs.create(space, { ...place, prompt, title: name, model: start.model ?? undefined, scheduleId: start.id, web: does.web || undefined, ...(content === undefined ? {} : { searchesAsk: isPrivate, startedBy: { kind: start.when.kind, private: isPrivate } }) });
      space.db.run("UPDATE start_runs SET state = 'started', reason = '', conversation_id = ?, job_id = ? WHERE id = ?", job.conversationId, job.id, id);
      this.#change(space, start.id, { lastRunAt, lastJobId: job.id });
      if (does.kind === "chat") this.#archiveOlder(space, start.id);
      return { run: this.#readRun(space, id) };
    } catch (error) {
      return { run: this.#readRun(space, id), problem: this.#notBegun(space, start, id, error, byHand) };
    }
  }
  #notBegun(space: UserSpace, start: Start, id: string, error: unknown, byHand: boolean): UserError {
    if (error instanceof DatabaseError) throw error;
    if (!(error instanceof UserError)) this.#s.log(`Start ${start.id}: ${error instanceof Error ? (error.stack ?? error.message) : String(error)}`);
    const problem = error instanceof UserError ? error : new UserError("internal", "Something went wrong inside the server.");
    this.#setRun(space, id, "failed", problem.message);
    // Whoever began it by hand is told by the page.
    if (!this.#failed(space, start) && !byHand) this.#s.engine.notices.tell(space, { kind: "schedule", title: start.name, ...notStarted(problem.message) });
    return problem;
  }
  /** Gets the copy ready that a run works in, and then begins it. The run stands there as waiting meanwhile, so a restart in between loses nothing. */
  #prepare(space: UserSpace, start: Start, { byHand, runId, content, isPrivate }: { byHand: boolean; runId: string | undefined; content: string | undefined; isPrivate: boolean }): { run: StartRun } {
    if (runId === undefined && [...this.#preparing.values()].some(({ startId }) => startId === start.id)) throw new UserError("conflict", "It is just beginning.");
    const id = runId ?? this.#record(space, start.id, "waiting", "Its copy is being prepared.", content ?? null);
    if (!this.#preparing.has(id)) {
      const done = this.#begunInCopy(space, start, id, { byHand, content, isPrivate })
        .catch((error: unknown) => { this.#s.log(`Start ${start.id}: ${error instanceof Error ? (error.stack ?? error.message) : String(error)}`); })
        .finally(() => this.#preparing.delete(id));
      this.#preparing.set(id, { startId: start.id, done });
    }
    return { run: this.#readRun(space, id) };
  }
  async #begunInCopy(space: UserSpace, start: Start, id: string, { byHand, content, isPrivate }: { byHand: boolean; content: string | undefined; isPrivate: boolean }): Promise<void> {
    // Whoever begins it still writes something down.
    await Promise.resolve();
    const { does } = start;
    if (does.kind !== "agent") return;
    const waits = () => space.db.get("SELECT 1 AS one FROM start_runs WHERE id = ? AND state = 'waiting'", id) !== undefined;
    let copy: StartCopy;
    try {
      checkCopy(start, content !== undefined);
      if (!this.#s.workspaceExists(space, does.workspaceId)) throw new UserError("not-found", "Its workspace was deleted.");
      copy = await this.#s.copyFor(space, does.workspaceId, this.#body(this.#row(space, start.id)).copyId);
    } catch (error) { if (waits()) this.#notBegun(space, start, id, error, byHand); return; }
    if ("workspaceId" in copy && space.db.get("SELECT 1 AS one FROM schedules WHERE id = ?", start.id)) this.#change(space, start.id, { copyId: copy.workspaceId });
    // Deleted or switched off meanwhile.
    if (!waits()) return;
    if ("workspaceId" in copy) { this.#launch(space, start, { byHand, runId: id, content, isPrivate, copyId: copy.workspaceId }); return; }
    const last = space.db.get("SELECT reason FROM start_runs WHERE start_id = ? AND id <> ? ORDER BY at DESC LIMIT 1", start.id, id)?.reason;
    this.#setRun(space, id, "skipped", copy.skipped);
    // Only the first time in a row.
    if (last !== copy.skipped && !byHand) this.#s.engine.notices.tell(space, { kind: "schedule", title: start.name, state: copy.skipped, text: "" });
  }

  // Calls of other programs. One is written down before it is answered, and begins a run as soon as the hour has room for one.

  /** When calls may begin the next run, and the runs they began within the last hour. */
  #room({ when }: Start, begun: readonly number[]): { at: number; recent: number[] } {
    const at = this.#clock();
    const recent = begun.filter((time) => time > at - hour && time <= at);
    const first = when.kind === "address" ? recent.at(-when.perHour) : undefined;
    return { at: first === undefined ? at : first + hour, recent };
  }
  /** Takes in a call and its key in one step. `known`: it came before. `full`: too many wait already, and nothing of it is kept, so that it can come again. */
  takeCall(space: UserSpace, start: Start, key: string | null, content: string): { is: "new" | "known" } | { is: "full"; waitMs: number } {
    return space.db.transaction(() => {
      if (key !== null && this.known(space, start.id, key)) return { is: "known" };
      const row = space.db.get("SELECT (body::jsonb->'begun')::text AS begun, jsonb_array_length(coalesce(body::jsonb->'calls', '[]'::jsonb)) AS calls FROM start_state WHERE start_id = ?", start.id);
      const { at } = this.#room(start, JSON.parse(String(row?.begun ?? "[]")) as number[]);
      // Those that wait are looked at every ten seconds.
      if (Number(row?.calls ?? 0) >= mostCalls) return { is: "full", waitMs: Math.max(10_000, at - this.#clock()) };
      if (key !== null) this.remember(space, start.id, [key]);
      // The database reads this as JSON, and refuses these characters in it.
      const calls = [{ at: this.#clock(), content: content.replaceAll("\0", "").toWellFormed() }];
      space.db.run(
        `INSERT INTO start_state VALUES (?, ?, 0, ?) ON CONFLICT(start_id) DO UPDATE SET next_at = excluded.next_at,
           body = (start_state.body::jsonb || jsonb_build_object('calls', coalesce(start_state.body::jsonb->'calls', '[]'::jsonb) || (excluded.body::jsonb->'calls')))::text`, start.id, at, JSON.stringify({ calls }));
      return { is: "new" };
    });
  }
  /** Begins one run with all calls that wait, if the hour has room for it. */
  beginCalled(space: UserSpace, startId: string): void {
    const start = this.get(space, startId);
    const next = space.db.transaction(() => {
      const row = space.db.get("SELECT body FROM start_state WHERE start_id = ?", startId);
      const { calls = [], begun = [], ...rest } = JSON.parse(String(row?.body ?? "{}")) as { calls?: { at: number; content: string }[]; begun?: number[] };
      if (!calls.length) return undefined;
      const { at, recent } = this.#room(start, begun);
      const isOn = start.enabled && start.when.kind === "address";
      if (isOn && at > this.#clock()) {
        space.db.run("UPDATE start_state SET next_at = ? WHERE start_id = ?", at, startId);
        return undefined;
      }
      space.db.run("UPDATE start_state SET next_at = 0, body = ? WHERE start_id = ?", JSON.stringify({ ...rest, begun: isOn ? [...recent, this.#clock()] : recent }), startId);
      const content = calls.map((call) => call.content).join(betweenArrivals);
      if (isOn) return { ...this.#enter(space, start, content, false), content };
      this.#record(space, startId, "skipped", "Skipped, because it was switched off.", content);
      return undefined;
    });
    if (next?.begins) this.#launch(space, start, { byHand: false, runId: next.id, content: next.content, isPrivate: false });
  }

  /** Archives the chats that have ten newer ones. One that is pinned, that the person wrote in, or that still goes stays in the list. */
  #archiveOlder(space: UserSpace, startId: string): void {
    // The body holds free text, which PostgreSQL may refuse as JSON. Inside a text every quotation mark has a backslash, so these are found only as fields.
    const rows = space.db.all(
      `SELECT * FROM (SELECT j.id AS job, j.state, c.id, c.archived FROM jobs j JOIN conversations c ON c.id = j.conversation_id
         WHERE strpos(j.body, ?) > 0 AND strpos(j.body, '"kind":"chat"') > 0 ORDER BY j.created_at DESC, j.place DESC OFFSET ?) older
       WHERE archived = 0 AND state NOT IN ('queued', 'running', 'waiting_approval', 'waiting_answer', 'waiting_device')`, `"scheduleId":${JSON.stringify(startId)}`, mostChats);
    for (const row of rows) {
      const id = String(row.id);
      const { prompt } = this.#s.jobs.get(space, String(row.job));
      const written = space.conversations.events(id).flatMap((event) => (event.kind === "user" ? [event.body.text] : []));
      // The first message is the task itself, unless the run failed before it.
      if (space.conversations.get(id).pinned || written.length > 1 || written.some((text) => text !== prompt)) continue;
      space.conversations.update(id, { archived: true });
      this.#s.engine.announce(space, id);
    }
  }

  async brings(space: UserSpace, job: Job, startedBy: StartedBy): Promise<Attachment> {
    const content = space.db.get("SELECT content FROM start_runs WHERE job_id = ?", job.id)?.content;
    return this.#s.attach(space, job.conversationId, typeof content === "string" ? content : null, startedBy);
  }

  /** From the jobs: one has ended. For a start of the newer kind the person is told here, or not at all, as they chose. */
  ended(space: UserSpace, job: Job, state: "finished" | "failed" | "paused" | "cancelled"): boolean {
    if (job.scheduleId === null) return false;
    try { return this.#ended(space, job, state, true); } catch (error) {
      // The next look at the clock puts the history right.
      this.#s.log(`Start ${job.scheduleId}: ${String(error)}`);
      return false;
    }
  }
  #ended(space: UserSpace, job: Job, state: "finished" | "failed" | "paused" | "cancelled", telling: boolean): boolean {
    const row = space.db.get("SELECT * FROM start_runs WHERE job_id = ?", job.id);
    if (!row) return false;
    const start = this.get(space, String(row.start_id));
    const id = String(row.id);
    const isOld = !isNew(this.#body(this.#row(space, start.id)));
    if (state === "cancelled") { this.#setRun(space, id, "skipped", "You cancelled it."); return true; }
    let news = true;
    if (state === "finished") {
      const nothing = start.tellMe === "when-something" && isNothing(job.summary);
      this.#setRun(space, id, nothing ? "nothing" : "finished", "");
      this.#setFailures(space, start.id, 0);
      if (nothing && job.kind === "chat") { space.conversations.update(job.conversationId, { archived: true }); this.#s.engine.announce(space, job.conversationId); }
      news = !nothing && start.tellMe !== "never";
    } else if (state === "failed") {
      this.#setRun(space, id, "failed", job.problem);
      // Resumed and failed once more, it is still the same run.
      if (row.state === "started" && this.#failed(space, start)) return true;
    }
    // Schedules of before are told of as jobs, as they always were.
    if (isOld) return false;
    if (news && telling) this.#s.engine.notices.tell(space, { kind: "schedule", conversationId: job.conversationId, title: job.title, ...jobEnded(state, job) });
    return true;
  }

  /** From the clock of the jobs. Starts what is due. Runs missed while the server was off are due too, once. */
  check(spaces: readonly UserSpace[], at: number): void {
    for (const space of spaces) {
      // One person's trouble does not hold up the others.
      try { this.#look(space, at); } catch (error) {
        if (error instanceof DatabaseError) throw error;
        this.#s.log(`Starts of account ${space.id}: ${error instanceof Error ? (error.stack ?? error.message) : String(error)}`);
      }
    }
    this.watch(spaces, at);
  }
  #look(space: UserSpace, at: number): void {
    this.#tidy(space);
    for (const { id, enabled, nextRunAt } of space.db.all("SELECT * FROM schedules ORDER BY id").map((row) => ({ ...this.#body(row), id: String(row.id) }))) {
      if (enabled && nextRunAt && Date.parse(nextRunAt) <= at) this.#due(space, this.get(space, id), Date.parse(nextRunAt), at);
    }
    for (const row of space.db.all("SELECT start_id FROM start_state WHERE next_at > 0 AND next_at <= ? AND body::jsonb->'calls' IS NOT NULL", at)) this.beginCalled(space, String(row.start_id));
    for (const row of space.db.all("SELECT * FROM start_runs WHERE state = 'waiting' ORDER BY at")) {
      const start = this.get(space, String(row.start_id));
      if (!start.enabled && start.when.kind !== "once") this.#setRun(space, String(row.id), "skipped", "Skipped, because it was switched off.");
      else if (!this.#s.jobs.goingFor(space, start.id).length) {
        const id = String(row.id);
        this.#launch(space, start, { byHand: false, runId: id, content: row.content === null ? undefined : String(row.content), isPrivate: !this.#isPublic(space, start.id, id) });
      }
    }
  }
  #due(space: UserSpace, start: Start, due: number, at: number): void {
    if (start.when.kind === "once") {
      // It is over, whatever becomes of it.
      this.#change(space, start.id, { enabled: false, nextRunAt: null });
      if (at - due > day) {
        const reason = "Missed, because the server was off.";
        this.#record(space, start.id, "missed", reason);
        if (start.tellMe !== "never") this.#s.engine.notices.tell(space, { kind: "schedule", title: start.name, state: reason, text: "" });
        return;
      }
    } else if (start.when.kind === "repeat") {
      const next = nextRun(start.when.cron, start.when.timeZone, at);
      this.#change(space, start.id, { nextRunAt: next === undefined ? null : new Date(next).toISOString() });
    } else return;
    this.begin(space, start, { by: "time" });
  }
  /** Runs whose end was not noted, because the server or its database went away just then. */
  #tidy(space: UserSpace): void {
    const rows = space.db.all("SELECT r.id, j.id AS job, j.state FROM start_runs r LEFT JOIN jobs j ON j.id = r.job_id WHERE r.state = 'started' AND (j.id IS NULL OR j.state IN ('finished', 'failed', 'cancelled'))");
    for (const row of rows) {
      if (row.job === null) this.#setRun(space, String(row.id), "failed", "It did not get to its end, or its conversation was deleted.");
      else this.#ended(space, this.#s.jobs.get(space, String(row.job)), row.state as "finished" | "failed" | "cancelled", false);
    }
  }
  /** What came from outside is kept for 30 days, or until the run that waits with it has begun. */
  forgetContent(space: UserSpace): void { space.db.run("UPDATE start_runs SET content = NULL WHERE content IS NOT NULL AND state <> 'waiting' AND at < ?", new Date(this.#clock() - 30 * day).toISOString()); }
}

/** Kept for each server, because several can run in one process. */
const known = new WeakMap<UserSpaces, Starts>();
export function provideStarts(services: Services): Starts {
  const { bus, config, engine, jobs, projects, settings, spaces, workspaceExists } = services;
  const starts = new Starts({
    jobs, engine, settings, workspaceExists, log: config.log, push: (userId, event) => bus.toUser(userId, event), attach: (...given) => attachContent(services, ...given),
    copyRefusal: (space, id) => services.workspaceManager.copyRefusal(space, id), copyFor: (...given) => copyWork(services).forStart(...given), dropCopy: (...given) => copyWork(services).drop(...given),
    projectExists: (space, id) => { try { projects.get(space, id); return true; } catch (error) { if (error instanceof UserError) return false; throw error; } },
  });
  known.set(spaces, starts);
  return starts;
}
/** The starts of this server. */
export function startsOf({ spaces }: Pick<Services, "spaces">): Starts {
  const starts = known.get(spaces);
  if (!starts) throw new Error("The starts are not there yet.");
  return starts;
}

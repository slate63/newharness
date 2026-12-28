import type { Asks, Brief, CheckResult, Job, JobState, LineSettings, WorkOrder } from "@newharness/protocol";
import { UserError } from "../errors.ts";
import { underWay } from "../jobs/jobs.ts";
import type { Services } from "../server/services.ts";
import { inUse } from "../server/session-place.ts";
import { snapshotsOf } from "../snapshots/service.ts";
import type { UserSpace } from "../users/space.ts";
import { copyWork } from "../workspace/copy-work.ts";
import { hashBrief, readBrief } from "./brief.ts";
import { aloneGate, andOf, baselineGate, type Changed, type Gate, leftGate, newTestIn, notCompared, type Ran, reproduceGate, uncompared } from "./gates.ts";
import { atWork, type Ground, trustAgain } from "./ground.ts";
import type { Judge } from "./judge.ts";
import { hasEnded, steps } from "./states.ts";
import { type FactoryStore, type OrderChange, sentOrder, type StoredLine, type StoredOrder } from "./store.ts";
import { words } from "./words.ts";

/** What its jobs carry as the name of their feature. */
const feature = "factory";
type Ended = Parameters<Services["jobs"]["owners"]["set"]>[1]["ended"];

/** Orders of one person that are in `brief` or `approve`. */
const mostBriefs = 10;
/** Orders of one line that can hold a copy, so that others stay free for the clean check and for the person. */
const mostHeld = 3;
/** One for the work and one for the clean check. */
const copiesNeeded = 2;
/** At the test that shows the bug. */
const mostTries = 2;
const notShown = "The bug could not be shown with a test.";
/** The server or its database can go away just when a job ends, and then nobody hears of it. */
const lookEveryMs = 5 * 60_000;
const goingOn: readonly JobState[] = ["queued", ...underWay];
/** A job belongs to one step, so it is found again after a restart. */
const stepOf = ({ state, round }: StoredOrder): string => `${state}:${round}`;
/** Why the work of a step ended before it was finished. */
function endOf(job: Job | undefined): string {
  if (!job) return "The conversation of this step was deleted.";
  // What a paused job says of itself is how to go on in its conversation, and that moves no order.
  return job.state === "cancelled" ? "The work on this step was cancelled." : job.state === "paused" ? "The work on this step stopped before it was finished." : job.problem || "The work on this step ended early.";
}
/** What an order has from the moment it leaves `waiting`. */
function begunWith({ id, settings, workspaceId, held }: StoredOrder): { settings: LineSettings; copy: string; held: string } {
  if (!settings || workspaceId === null || held === null) throw new Error(`Work order ${id} is in a step without its settings or its copy.`);
  return { settings, copy: workspaceId, held };
}
/** The model works on the same step once more, in a new conversation that is told why. */
const againWith = ({ round }: StoredOrder, { reason, output, mark }: Gate & { ok: false }): OrderChange => ({ reason, lastOutput: output, lastMark: mark, round: round + 1, conversationId: null });
/** The gate was cut off, and nobody knows how it would have ended. So the same try begins again, and is no failure that a later one could be the same as. */
const cutOff = (order: StoredOrder, gate: Gate & { ok: false }): OrderChange => againWith(order, { ...gate, mark: `cut off\n${gate.mark}` });
const summaryOf = ({ files }: Changed): WorkOrder["changed"] => ({ files: files.length, lines: files.reduce((sum, { added, removed }) => sum + added + removed, 0), paths: files.map(({ path }) => path) });
/** Gives up waiting once `signal` ends. What was waited for goes on by itself. */
async function unless<T>(signal: AbortSignal, work: Promise<T>): Promise<T> {
  const stopped = Promise.withResolvers<never>(), stop = () => { stopped.reject(signal.reason); };
  signal.addEventListener("abort", stop, { once: true });
  try { signal.throwIfAborted(); return await Promise.race([work, stopped.promise]); } finally { signal.removeEventListener("abort", stop); work.catch(() => undefined); }
}

/** The building that goes on for one person. */
type Going = {
  /** Something happened meanwhile, so it is all looked at once more. */
  again: boolean;
  closing: AbortController;
  /** The order that is being taken further, and what ends its checks. */
  at: { id: string; stop: AbortController } | null;
  done: Promise<void>;
};

/**
 * Moves work orders from state to state. The model only writes: what comes next is decided here, from what the tables say now and never from what a
 * job said when it ended. So an order can be looked at at any time, and as often as anybody likes.
 */
export class Factory {
  readonly #s: Services;
  readonly #kept: FactoryStore;
  readonly #ground: Ground;
  readonly #judge: Judge;
  /** By person, because a long step of one holds up nobody else. */
  readonly #going = new Map<string, Going>();
  /** Orders whose step is to be done again, although it could not be done before. */
  readonly #again = new Set<string>();
  /** What such an order asked until then, so that the same is not written down each time. */
  readonly #said = new Map<string, Asks>();
  #timer: NodeJS.Timeout | undefined;
  #closed = false;
  constructor(services: Services, kept: FactoryStore, { ground, judge }: { ground: Ground; judge: Judge }) { this.#s = services; this.#kept = kept; this.#ground = ground; this.#judge = judge; }

  begin(): void {
    // Before unused copies are cleared, because the server can have been off for longer than they are kept.
    this.upkeep();
    // Before any copy is made.
    this.#everybody((space) => { this.#dropUnnamed(space); });
    this.#lookAtAll();
    this.#timer = setInterval(() => { this.#lookAtAll(); }, lookEveryMs).unref();
  }
  /** Ends the checks that run, and waits for them. The next start goes on from what the tables say. */
  async close(): Promise<void> {
    this.#closed = true;
    clearInterval(this.#timer);
    await Promise.all([...this.#going.keys()].map((id) => this.leave(id)));
  }
  /** Ends what is being done for one person, whose account can be about to go. */
  async leave(userId: string): Promise<void> {
    const going = this.#going.get(userId);
    going?.closing.abort();
    await going?.done;
  }
  /** Copies that an order still needs count as used, because unused ones are deleted after a week. */
  upkeep(): void {
    this.#everybody((space) => {
      const manager = this.#s.workspaceManager;
      for (const { state, workspaceId, cleanId } of this.#kept.orders(space)) if (!hasEnded(state)) for (const id of [workspaceId, cleanId]) if (id !== null && manager.has(space, id)) manager.touch(space, id);
    });
  }
  /** Saved states that must not be cleaned away. */
  states(space: UserSpace): string[] { return this.#kept.orders(space).flatMap(({ held, seen, judged }) => [held, seen, judged]).filter((state) => state !== null); }
  /** Called from inside the queue of jobs, so the work is done once that is through. It can come twice for one step, and then the second look finds nothing to do. */
  readonly ended: Ended = (space) => { setImmediate(() => { this.look(space); }); };

  // What a person or a program with a key asks for

  create(space: UserSpace, input: { lineId: string; title: string; report: string }): WorkOrder {
    this.#kept.line(space, input.lineId);
    if (this.#kept.inState(space, "brief", "approve").length >= mostBriefs) throw new UserError("conflict", "Ten briefs wait already. Decide on one first.");
    const { id } = this.#kept.create(space, input);
    this.look(space);
    return this.#sent(space, id);
  }
  saveBrief(space: UserSpace, { id, version, brief }: { id: string; version: number; brief: Brief }): WorkOrder {
    const order = this.#toApprove(space, id);
    if (order.version !== version) throw new UserError("conflict", "This work order has changed. Look again.");
    return sentOrder(this.#kept.change(space, id, { brief, briefHash: hashBrief(brief) }, { reason: "The brief was edited." }));
  }
  approve(space: UserSpace, { id, briefHash }: { id: string; briefHash: string }): WorkOrder {
    if (this.#toApprove(space, id).briefHash !== briefHash) throw new UserError("conflict", "The brief has changed. Read it again.");
    this.#kept.change(space, id, { state: "waiting" });
    this.look(space);
    return this.#sent(space, id);
  }
  async turnDown(space: UserSpace, { id, reason }: { id: string; reason: string }): Promise<WorkOrder> {
    // Before its work is ended, so that nobody begins it again meanwhile.
    this.#kept.change(space, id, { state: "turned-down", asks: null, reason });
    const at = this.#going.get(space.id)?.at;
    if (at?.id === id) at.stop.abort();
    try { await this.endWork(space, id); } finally { this.look(space); }
    return this.#sent(space, id);
  }
  /** Tries again what the order asks about. */
  async goOn(space: UserSpace, { id }: { id: string }): Promise<WorkOrder> {
    const { asks, state } = this.#kept.order(space, id);
    if (!asks) throw new UserError("conflict", "This work order asks for nothing now.");
    if (asks.kind === "work-ended") {
      await this.endWork(space, id);
      const order = this.#kept.order(space, id);
      // Somebody can have asked for the same meanwhile.
      if (order.asks?.kind === "work-ended") this.#kept.change(space, id, { asks: null, round: order.round + 1, conversationId: null }, { reason: "Begun again." });
    } else if (steps.includes(state)) this.#again.add(id);
    this.look(space);
    return this.#sent(space, id);
  }
  release(space: UserSpace, { id }: { id: string; path: string }): WorkOrder {
    this.#kept.order(space, id);
    throw new UserError("conflict", "This work order does not ask for a file.");
  }
  /** Cancels the jobs of an order, paused ones too, because nobody can resume them. */
  async endWork(space: UserSpace, id: string): Promise<void> {
    for (const { job } of this.#s.jobs.ownedBy(space, feature, id)) {
      if (!goingOn.includes(job.state) && job.state !== "paused") continue;
      // It can have ended just before.
      try { await this.#s.jobs.cancel(space, job.id); } catch (error) { if (!(error instanceof UserError)) throw error; }
    }
  }
  #sent(space: UserSpace, id: string): WorkOrder { return sentOrder(this.#kept.order(space, id)); }
  #toApprove(space: UserSpace, id: string): StoredOrder {
    const order = this.#kept.order(space, id);
    if (order.state !== "approve") throw new UserError("conflict", "This work order is in another state now. Look again.");
    return order;
  }

  // Looking at what there is to do

  #log(what: string, error: unknown): void { this.#s.config.log(`Factory, ${what}: ${error instanceof Error ? (error.stack ?? error.message) : String(error)}`); }
  #everybody(work: (space: UserSpace) => void): void {
    try {
      for (const { id, disabled } of this.#s.accounts.users()) {
        if (disabled) continue;
        try { work(this.#s.spaces.get(id)); } catch (error) { this.#log(`account ${id}`, error); }
      }
    } catch (error) { this.#log("accounts", error); }
  }
  /** Also tries again what could not be done before. */
  #lookAtAll(): void {
    this.#everybody((space) => {
      for (const { id, asks } of this.#kept.inState(space, ...steps)) if (asks?.kind === "cannot-now") this.#again.add(id);
      this.look(space);
    });
  }
  /** Takes every order of a person as far as it goes now. One that fails does not hold up the others. What takes long is only begun here. */
  look(space: UserSpace): void {
    if (this.#closed) return;
    try {
      const user = this.#s.accounts.user(space.id);
      if (!user || user.disabled) return;
      this.#stopWithoutCopy(space);
      this.#lookAtBriefs(space);
      this.#build(space);
    } catch (error) { this.#log(`account ${space.id}`, error); }
  }
  #each(space: UserSpace, orders: readonly StoredOrder[], work: (order: StoredOrder) => void): void {
    for (const order of orders) try { work(order); } catch (error) { this.#log(`work order ${order.id} of account ${space.id}`, error); }
  }
  #jobOf(space: UserSpace, order: StoredOrder): Job | undefined {
    return this.#s.jobs.ownedBy(space, feature, order.id).find(({ owner }) => owner.step === stepOf(order))?.job;
  }
  /** Said once, however often it is found again. */
  #ask(space: UserSpace, { id, asks }: StoredOrder, next: Asks, conversationId: string | null = null): void {
    if (asks?.kind === next.kind && asks.text === next.text) return;
    const said = this.#said.get(id);
    this.#kept.change(space, id, { asks: next }, said?.kind === next.kind && said.text === next.text ? undefined : { reason: next.text, conversationId });
  }
  /** The job of an order's step once it has finished. One that ended in another way makes the order ask, and a person says whether to go on. */
  #finished(space: UserSpace, order: StoredOrder): Job | undefined {
    if (order.asks?.kind === "work-ended") return undefined;
    const job = this.#jobOf(space, order);
    if (job ? goingOn.includes(job.state) : order.conversationId === null) return undefined;
    if (job?.state === "finished") return job;
    this.#ask(space, order, { kind: "work-ended", text: endOf(job) }, job?.conversationId);
    return undefined;
  }

  // The brief

  #lookAtBriefs(space: UserSpace): void {
    const briefs = () => this.#kept.inState(space, "brief");
    this.#each(space, briefs(), (order) => { const job = this.#finished(space, order); if (job) this.#readBrief(space, order, job); });
    // One of a line at a time, because they share its workspace.
    const busy = new Set<string>(), idle: StoredOrder[] = [];
    this.#each(space, briefs(), (order) => {
      if (order.asks?.kind === "work-ended") return;
      const job = this.#jobOf(space, order);
      if (!job) idle.push(order); else if (goingOn.includes(job.state)) busy.add(order.lineId);
    });
    // An order that is approved goes first, because it needs the workspace for itself for a moment.
    const waited = idle.length ? this.#linesWaitedFor(space) : new Set<string>();
    this.#each(space, idle, (order) => { if (!waited.has(order.lineId) && !busy.has(order.lineId) && this.#askForBrief(space, order)) busy.add(order.lineId); });
  }
  #readBrief(space: UserSpace, { id, try: tries, round }: StoredOrder, { summary, conversationId }: Job): void {
    const read = readBrief(summary), change = (patch: Parameters<FactoryStore["change"]>[2], reason = patch.reason) => { this.#kept.change(space, id, { asks: null, conversationId, ...patch }, { reason, conversationId }); };
    if ("brief" in read) change({ state: "approve", brief: read.brief, briefHash: hashBrief(read.brief), try: 0, lastOutput: "" });
    else if ("no" in read) change({ state: "stopped", reason: read.no });
    else if (tries > 0) change({ state: "stopped", reason: "The model gave no complete brief." });
    else change({ try: 1, round: round + 1, lastOutput: read.missing.join("\n"), conversationId: null }, `The brief lacks: ${read.missing.join(", ")}.`);
  }
  /** Returns whether the model is at work on it now. */
  #askForBrief(space: UserSpace, order: StoredOrder): boolean {
    const { workspaceId, settings } = this.#kept.line(space, order.lineId), { limits, models } = settings;
    let job: Job;
    try {
      if (!this.#s.workspaceManager.trusted(space, workspaceId)) throw new UserError("conflict", trustAgain);
      job = this.#s.jobs.create(space, {
        kind: "agent", workspaceId, title: `Brief: ${order.title}`, prompt: words.brief({ ...order, settings }, order.lastOutput.split("\n").filter(Boolean)), mode: "plan", hostsClosed: true, web: false,
        model: models.brief ?? undefined, limits: { turns: limits.turns, minutes: limits.minutes }, owner: { feature, id: order.id, step: stepOf(order) },
      });
    } catch (error) {
      if (!(error instanceof UserError)) throw error;
      this.#ask(space, order, { kind: "cannot-now", text: error.message });
      return false;
    }
    this.#kept.change(space, order.id, { asks: null, conversationId: job.conversationId });
    return true;
  }

  // Which order is built, one at a time for each person

  /** Goes on beside everything else. While it does, a further look only makes it look once more. */
  #build(space: UserSpace): void {
    const known = this.#going.get(space.id);
    if (known) { known.again = true; return; }
    const going: Going = { again: true, closing: new AbortController(), at: null, done: Promise.resolve() };
    this.#going.set(space.id, going);
    going.done = (async () => {
      try {
        while (going.again && !going.closing.signal.aborted) {
          going.again = false;
          await this.#buildNext(space, going);
          // An order that could not begin leaves the workspace to the briefs.
          if (!going.closing.signal.aborted) this.#lookAtBriefs(space);
        }
      } catch (error) { this.#log(`account ${space.id}`, error); } finally { this.#going.delete(space.id); }
    })();
  }
  /** Until the model is at work, or no order can go on. Each round moves an order or makes it ask. */
  async #buildNext(space: UserSpace, going: Going): Promise<void> {
    await this.#endLeftWork(space);
    while (!going.closing.signal.aborted) {
      const building = this.#kept.building(space);
      if (building.some((order) => order.state !== "reproduce" || this.#isAtWork(space, order))) return;
      // One whose model has worked goes before one that has only been told to go on.
      const order = building.find(({ conversationId }) => conversationId !== null) ?? building[0] ?? this.#nextAgain(space);
      if (order) await this.#step(space, order, going);
      else if (!await this.#beginNext(space, going)) return;
    }
  }
  #isAtWork(space: UserSpace, order: StoredOrder): boolean { const job = this.#jobOf(space, order); return job !== undefined && goingOn.includes(job.state); }
  /** An order whose step could not be done before and is to be tried again. */
  #nextAgain(space: UserSpace): StoredOrder | undefined {
    const order = this.#kept.inState(space, "reproduce").find(({ id, asks }) => asks?.kind === "cannot-now" && this.#again.has(id));
    if (!order?.asks) return undefined;
    this.#again.delete(order.id);
    this.#said.set(order.id, order.asks);
    return this.#kept.change(space, order.id, { asks: null });
  }
  /** Turning down can fail once the state has changed, and a line can go while a job is being ended. */
  async #endLeftWork(space: UserSpace): Promise<void> {
    const open = this.#s.jobs.openOf(space, feature);
    if (!open.length) return;
    const orders = new Map(this.#kept.orders(space).map((order) => [order.id, order]));
    for (const id of new Set(open.map((owner) => owner.id))) {
      const order = orders.get(id);
      if (order && !hasEnded(order.state) && order.state !== "stopped") continue;
      try { await this.endWork(space, id); } catch (error) { this.#log(`the work on order ${id} of account ${space.id}`, error); }
    }
  }
  /** What the server had not written down before it stopped. One that holds changes stays. */
  #dropUnnamed(space: UserSpace): void {
    const manager = this.#s.workspaceManager, named = new Set(this.#kept.orders(space).flatMap(({ workspaceId, cleanId, leaving }) => [workspaceId, cleanId, leaving]));
    for (const id of manager.allCopies(space)) if (manager.copyInfo(space, id)?.madeFor !== undefined && !named.has(id)) copyWork(this.#s).drop(space, id);
  }
  #stopWithoutCopy(space: UserSpace): void {
    this.#each(space, this.#kept.inState(space, ...steps, "ready"), ({ id, workspaceId }) => {
      if (workspaceId !== null && !this.#s.workspaceManager.has(space, workspaceId)) this.#kept.change(space, id, { state: "stopped", asks: null, reason: "Its copy was deleted." });
    });
  }

  // Beginning an order

  /** Why no order of this line can have its copies now, or undefined. */
  #noRoom(space: UserSpace, { id, workspaceId }: StoredLine): string | undefined {
    const manager = this.#s.workspaceManager;
    const held = this.#kept.orders(space, id).filter((order) => !hasEnded(order.state) && order.workspaceId !== null && manager.has(space, order.workspaceId));
    if (held.length >= mostHeld) return "Three orders of this line hold a copy. Decide on one first.";
    return copyWork(this.#s).copies.free(space, workspaceId) < copiesNeeded ? "A work order needs room for two more copies of the workspace. Bring one back or delete it first." : undefined;
  }
  /** Lines whose workspace has to stay free, because an order could begin there next. */
  #linesWaitedFor(space: UserSpace): Set<string> {
    const lines = new Set<string>(), looked = new Set<string>();
    if (this.#kept.building(space).length) return lines;
    this.#each(space, this.#kept.inState(space, "waiting"), ({ lineId, asks }) => {
      // As in `#beginNext`, the oldest of a line speaks for the others.
      if (looked.has(lineId)) return;
      looked.add(lineId);
      const line = this.#kept.line(space, lineId);
      // What made it wait can have been the brief that is written now.
      const isNext = asks === null || (asks.text === atWork && !inUse(this.#s, space, line.workspaceId));
      if (isNext && line.on && this.#noRoom(space, line) === undefined) lines.add(lineId);
    });
    return lines;
  }
  /** The oldest that can begin. What holds up one order of a line holds up the others too, so only one of each line is tried. Returns whether one began. */
  async #beginNext(space: UserSpace, going: Going): Promise<boolean> {
    const tried = new Set<string>();
    for (const order of this.#kept.inState(space, "waiting")) {
      // Something can have been told to go on meanwhile.
      if (going.closing.signal.aborted || this.#kept.building(space).length) return false;
      const now = this.#still(space, order);
      if (!now || tried.has(now.lineId)) continue;
      tried.add(now.lineId);
      if (await this.#begin(space, now, going.closing.signal)) return true;
    }
    return false;
  }
  /** Until the order leaves `waiting`, nothing of this is written down. So a stop in between leaves at most a copy that the next start drops. */
  async #begin(space: UserSpace, order: StoredOrder, signal: AbortSignal): Promise<boolean> {
    let copy: string | undefined;
    try {
      const line = this.#kept.line(space, order.lineId), wait = (text: string) => { const now = this.#still(space, order); if (now) this.#ask(space, now, { kind: "cannot-now", text }); return false; };
      const problem = this.#noRoom(space, line);
      if (problem !== undefined) return wait(problem);
      const base = await unless(signal, this.#ground.base(space, line));
      if ("waits" in base) return wait(base.waits);
      if (!this.#still(space, order)) return false;
      const { workspaceId, branch, held } = await unless(signal, this.#ground.copy(space, { ...order, base: base.commit }));
      copy = workspaceId;
      if (this.#kept.line(space, line.id).version !== line.version) throw new UserError("conflict", "The line was changed meanwhile.");
      this.#kept.change(space, order.id, {
        state: "reproduce", asks: null, reason: "", try: 0, base: base.commit, workspaceId, branch, held, settings: line.settings, packages: line.packages, conversationId: null, lastOutput: "", lastMark: "",
      });
      return true;
    } catch (error) {
      if (copy !== undefined) copyWork(this.#s).drop(space, copy);
      this.#failed(space, order, error, signal);
      return false;
    }
  }

  // The steps in the copy

  /** The order as it is now, if it is still at the same step. While something is waited for, the person can turn it down or delete it. */
  #still(space: UserSpace, order: StoredOrder): StoredOrder | undefined {
    try { const now = this.#kept.order(space, order.id); return stepOf(now) === stepOf(order) ? now : undefined; } catch (error) {
      if (error instanceof UserError) return undefined;
      throw error;
    }
  }
  /** Nothing is known about the work then, so no try is used up. */
  #failed(space: UserSpace, order: StoredOrder, error: unknown, signal: AbortSignal): void {
    if (signal.aborted) return;
    const isExpected = error instanceof UserError, now = this.#still(space, order);
    if (!isExpected) this.#log(`work order ${order.id} of account ${space.id}`, error);
    if (now) this.#ask(space, now, { kind: "cannot-now", text: isExpected ? error.message : "Something went wrong inside the server." });
  }
  /** Does what comes next, by what the tables say. */
  async #step(space: UserSpace, order: StoredOrder, going: Going): Promise<void> {
    const stop = new AbortController(), signal = AbortSignal.any([going.closing.signal, stop.signal]);
    going.at = { id: order.id, stop };
    this.#again.delete(order.id);
    try {
      if (!this.#kept.tests(space, order.id)) await this.#baseline(space, order, signal);
      else if (order.conversationId === null && !this.#jobOf(space, order)) await this.#askForTest(space, order);
      else await this.#checkTest(space, order, signal);
    } catch (error) { this.#failed(space, order, error, signal); } finally {
      going.at = null;
      this.#said.delete(order.id);
    }
  }
  /** Ends what the model left running in the copy. The person can be at work there too, and then this is not the moment. */
  async #quiet(space: UserSpace, order: StoredOrder): Promise<string> {
    const { copy } = begunWith(order), manager = this.#s.workspaceManager;
    await this.#ground.quiet(space, order);
    if (!manager.trusted(space, copy)) throw new UserError("conflict", trustAgain);
    return copy;
  }
  /** With nobody else at work in the copy until it is done. */
  async #alone(space: UserSpace, order: StoredOrder, work: (copy: string) => Promise<void>): Promise<void> {
    const manager = this.#s.workspaceManager, copy = await this.#quiet(space, order), tell = () => { this.#s.bus.toUser(space.id, { type: "workspaces.changed" }); };
    try { await manager.alone(copy, "checking a work order", () => inUse(this.#s, space, copy), () => { tell(); return work(copy); }); } finally {
      if (manager.has(space, copy)) manager.measureAfterWork(space, copy);
      tell();
    }
  }
  /** The checks in their order, and then all tests. */
  async #runAll(space: UserSpace, copy: string, { checks, tests }: LineSettings, signal: AbortSignal): Promise<Ran> {
    const results: CheckResult[] = [];
    for (const check of checks) results.push(await this.#judge.check(space, copy, check, signal));
    const { result, report } = await this.#judge.test(space, copy, tests, null, signal);
    return { results: [...results, result], report };
  }
  async #runAlone(space: UserSpace, copy: string, { tests }: LineSettings, file: string, signal: AbortSignal): Promise<Ran> {
    const { result, report } = await this.#judge.test(space, copy, tests, file, signal);
    return { results: [{ ...result, name: `Tests of ${file}` }], report };
  }
  /** What the runs left behind since `state`. When it cannot be compared, they did not leave it as it was. `now`: the files after them. */
  async #leftBy(who: "The new test" | "The checks", space: UserSpace, copy: string, state: string): Promise<{ gate: Gate; now: string }> {
    try { const left = await this.#ground.changed(space, copy, state); return { gate: leftGate(who, left), now: left.state }; } catch (error) {
      if (!(error instanceof UserError)) throw error;
      return { gate: uncompared(who, error.message), now: state };
    }
  }
  #baseline(space: UserSpace, order: StoredOrder, signal: AbortSignal): Promise<void> {
    return this.#alone(space, order, async (copy) => {
      const { settings, held } = begunWith(order);
      // Nobody has worked here yet, so whatever is there is what the checks left when the server stopped.
      if (order.judged !== null) await this.#ground.putBack(space, copy, held);
      this.#kept.change(space, order.id, { judged: held });
      let ran: Ran;
      try { ran = await this.#runAll(space, copy, settings, signal); } catch (error) {
        // At once, because from now on the person can change something there.
        if (!signal.aborted) { await this.#ground.putBack(space, copy, held); if (this.#still(space, order)) this.#kept.change(space, order.id, { judged: null }); }
        throw error;
      }
      const { results, report } = ran, left = await this.#leftBy("The checks", space, copy, held), passed = baselineGate(ran), gate = passed.ok ? left.gate : passed;
      if (!this.#still(space, order)) return;
      const its: OrderChange = { judged: null, seen: left.now };
      if (!gate.ok) { this.#kept.change(space, order.id, { ...its, state: "stopped", reason: gate.reason, lastOutput: gate.output, lastMark: gate.mark }, { results }); return; }
      this.#kept.change(space, order.id, its, { reason: "Everything passed before any work.", conversationId: null, results });
      // Last, because the next step begins once they are there.
      this.#kept.keepTests(space, order.id, report?.tests ?? []);
    });
  }
  async #askForTest(space: UserSpace, order: StoredOrder): Promise<void> {
    const { settings } = begunWith(order), { limits, models } = settings, { brief, base, lastMark, reason, lastOutput } = order;
    if (!brief) throw new Error(`Work order ${order.id} is in a step without its brief.`);
    const copy = await this.#quiet(space, order), doing = this.#s.workspaceManager.doing(copy), problem = doing === undefined ? inUse(this.#s, space, copy) : `The copy is busy: ${doing}.`;
    if (problem !== undefined) throw new UserError("conflict", problem);
    if (!this.#still(space, order)) return;
    const job = this.#s.jobs.create(space, {
      kind: "agent", workspaceId: copy, title: `Test: ${order.title}`, prompt: words.reproduce({ brief, base, settings }, lastMark ? { reason, output: lastOutput } : null), mode: "auto-run", hostsClosed: true, web: false,
      model: models.work ?? undefined, limits: { turns: limits.turns, minutes: limits.minutes }, owner: { feature, id: order.id, step: stepOf(order) },
    });
    this.#kept.change(space, order.id, { conversationId: job.conversationId });
  }
  /** What the model left in the copy once it has ended, and nothing it said. Undefined when the order has gone on already, or asks. */
  async #workIn(space: UserSpace, order: StoredOrder, copy: string, who: "The new test" | "The checks"): Promise<{ changed: Changed; job: Job | undefined; conversationId: string | null } | undefined> {
    const { held } = begunWith(order), job = this.#jobOf(space, order), conversationId = job?.conversationId ?? null;
    let changed: Changed;
    try { changed = await this.#ground.changed(space, copy, held); } catch (error) {
      const wasTold = job?.state === "finished" && order.lastMark.split("\n").includes(notCompared);
      if (!(error instanceof UserError) || (order.judged === null && !wasTold)) throw error;
      // The runs left it, and it would be asked about without end.
      if (!this.#still(space, order)) return undefined;
      const gate = uncompared(who, error.message);
      if (order.judged !== null) this.#kept.change(space, order.id, { ...cutOff(order, gate), judged: null }, { reason: gate.reason, conversationId });
      else this.#tryAgain(space, order, {}, gate, { conversationId, results: [] });
      return undefined;
    }
    if (!this.#still(space, order)) return undefined;
    // `seen` is what the try before left. What was judged already is judged to its end.
    if (order.judged === null && job?.state !== "finished" && (!changed.files.length || changed.state === order.seen)) { this.#ask(space, order, { kind: "work-ended", text: endOf(job) }, conversationId); return undefined; }
    // Nobody can resume it, and what it did is judged now.
    if (job?.state === "paused") await this.endWork(space, order.id);
    if (order.judged !== null) {
      const { gate, now } = await this.#leftBy(who, space, copy, order.judged);
      if (!this.#still(space, order)) return undefined;
      if (!gate.ok) { this.#kept.change(space, order.id, { ...cutOff(order, gate), seen: now, judged: null, changed: summaryOf(changed) }, { reason: gate.reason, conversationId }); return undefined; }
    }
    return { changed, job, conversationId };
  }
  #checkTest(space: UserSpace, order: StoredOrder, signal: AbortSignal): Promise<void> {
    return this.#alone(space, order, async (copy) => {
      const { settings } = begunWith(order), work = await this.#workIn(space, order, copy, "The new test");
      if (!work) return;
      const { changed, conversationId } = work, found = newTestIn(settings, changed), results: CheckResult[] = [];
      let gate: ReturnType<typeof reproduceGate> = found, testHash: string | null = null, seen = changed.state;
      if (found.ok) {
        testHash = (await snapshotsOf(this.#s).of(space).of(copy, this.#s.workspaceManager.folder(space, copy)).entryOf(changed.state, found.test))?.hash ?? null;
        if (!this.#still(space, order)) return;
        this.#kept.change(space, order.id, { judged: changed.state });
        const alone: [Ran, Ran] = [await this.#runAlone(space, copy, settings, found.test, signal), await this.#runAlone(space, copy, settings, found.test, signal)];
        results.push(...alone.flatMap((ran) => ran.results));
        gate = aloneGate(alone);
        if (gate.ok) {
          const all = await this.#runAll(space, copy, settings, signal);
          results.push(...all.results);
          gate = reproduceGate({ settings, released: order.released, changed, alone, all, before: this.#kept.tests(space, order.id) ?? [] });
        }
        // The model wrote what ran here, so it can have changed what it was judged by.
        const left = await this.#leftBy("The new test", space, copy, changed.state);
        gate = andOf(left.gate, gate);
        seen = left.now;
      }
      if (!this.#still(space, order)) return;
      const its: OrderChange = { seen, judged: null, changed: summaryOf(changed) };
      if (gate.ok) {
        const { test = null, shown = [] } = gate;
        this.#kept.change(space, order.id, { ...its, state: "repair", try: 0, reason: "", test, testHash, shown, conversationId: null, lastOutput: "", lastMark: "" }, { reason: "A new test shows the bug.", conversationId, results });
      } else this.#tryAgain(space, order, its, gate, { conversationId, results });
    });
  }
  /** The next try goes on from the files as they are, in a conversation of its own. */
  #tryAgain(space: UserSpace, order: StoredOrder, its: OrderChange, gate: Gate & { ok: false }, log: { conversationId: string | null; results: CheckResult[] }): void {
    const { reason, output, mark } = gate, tries = order.try + 1;
    if (tries >= mostTries) this.#kept.change(space, order.id, { ...its, state: "stopped", reason: notShown, lastOutput: output, lastMark: mark }, { ...log, reason: `${notShown} ${reason}` });
    else this.#kept.change(space, order.id, { ...its, ...againWith(order, gate), try: tries }, { ...log, reason });
  }
}

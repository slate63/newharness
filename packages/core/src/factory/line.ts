import { posix } from "node:path";
import { type Asks, type Brief, type CheckResult, type Job, type JobState, type LineSettings, mostTries, type WorkOrder } from "@newharness/protocol";
import { UserError } from "../errors.ts";
import { overTime, underWay } from "../jobs/jobs.ts";
import { storable } from "../online/characters.ts";
import type { Services } from "../server/services.ts";
import { inUse } from "../server/session-place.ts";
import { snapshotsOf } from "../snapshots/service.ts";
import type { UserSpace } from "../users/space.ts";
import { inside } from "../workfiles/workfiles.ts";
import { copyWork } from "../workspace/copy-work.ts";
import { refusalFor } from "../workspace/files.ts";
import { hashBrief, readBrief } from "./brief.ts";
import { aloneGate, andOf, baselineGate, type Changed, cleanGate, type Gate, leftGate, lockedGate, named, neededFile, newTestIn, notCompared, type Ran, repairedGate, repairGate, reproduceGate, sizeGate, textGate, uncompared } from "./gates.ts";
import { atWork, type Ground, trustAgain } from "./ground.ts";
import type { Judge } from "./judge.ts";
import { isLocked } from "./patterns.ts";
import { hasEnded, steps } from "./states.ts";
import { checkingOrder, type FactoryStore, type OrderChange, sentOrder, type StoredLine, type StoredOrder } from "./store.ts";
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
/** So often in a row a step whose model could not answer is begun again by itself. */
const mostUnanswered = 3;
/** So many paths of changed files are kept with an order. A repair can have no more, and the gates look at all of them. */
const mostPaths = 1000;
const notShown = "The bug could not be shown with a test.";
const staysHere = "Its copy stays, because it holds changes that the work order does not know.";
const otherPackages = "The packages in the workspace are others than when this order began. Go on with these, or turn it down.";
const hour = 60 * 60_000, minute = 60_000;
/** A timer cannot wait longer. */
const longestMs = 2 ** 31 - 1;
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
/** Whether the model could not answer, for example because its server was off. Then nothing is known about the work. */
const isUnanswered = (job: Job | undefined): boolean => job?.state === "failed" && !job.problem.startsWith(overTime);
/** What an order has from the moment it leaves `waiting`. */
function begunWith({ id, settings, workspaceId, held }: StoredOrder): { settings: LineSettings; copy: string; held: string } {
  if (!settings || workspaceId === null || held === null) throw new Error(`Work order ${id} is in a step without its settings or its copy.`);
  return { settings, copy: workspaceId, held };
}
/** The model works on the same step once more, in a new conversation that is told why. */
const againWith = ({ round }: StoredOrder, { reason, output, mark }: Gate & { ok: false }): OrderChange => ({ reason, lastOutput: output, lastMark: mark, round: round + 1, conversationId: null });
/** The gate was cut off, and nobody knows how it would have ended. So the same try begins again, and is no failure that a later one could be the same as. */
const cutOff = (order: StoredOrder, gate: Gate & { ok: false }): OrderChange => againWith(order, { ...gate, mark: `cut off\n${gate.mark}` });
/** Its clean copy is to be deleted. The one before has been by then. */
const leavesClean = ({ cleanId }: StoredOrder): OrderChange => (cleanId === null ? {} : { cleanId: null, leaving: cleanId, leavingSeen: null });
/** For runs that showed the bug: what failed there had to. Said only once the gate has passed. */
const asExpected = (results: readonly CheckResult[]): CheckResult[] => results.map((result) => (result.ok ? result : { ...result, expected: true }));
/** What the model changed, as it is told in the next conversation. */
const diffOf = ({ files }: Changed): string => files.map(({ path, status, binary, diff }) => diff || `${status}: ${path}${binary ? " (not text)" : ""}\n`).join("");
/** Why the try before did not count, for the next one. */
const failureOf = ({ lastMark, reason, lastOutput }: StoredOrder): { reason: string; output: string } | null => (lastMark ? { reason, output: lastOutput } : null);
const leftIn = (files: Changed["files"]): string => `What was changed in its copy until then: ${named(files.map(({ path }) => path))}.`;
const summaryOf = ({ files }: Changed): WorkOrder["changed"] => ({ files: files.length, lines: files.reduce((sum, { added, removed }) => sum + added + removed, 0), paths: files.slice(0, mostPaths).map(({ path }) => path) });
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
  at: { id: string; stop: AbortController; done: Promise<void> } | null;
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
  /** Copies that are being deleted, by person, one after the other. */
  readonly #clearing = new Map<string, Promise<void>>();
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
    await Promise.all(this.#clearing.values());
  }
  /** Ends what is being done for one person, whose account can be about to go. */
  async leave(userId: string): Promise<void> {
    const going = this.#going.get(userId);
    going?.closing.abort();
    await going?.done;
    await this.#clearing.get(userId);
  }
  /** Copies that an order still needs count as used, because unused ones are deleted after a week. */
  upkeep(): void {
    this.#everybody((space) => {
      const manager = this.#s.workspaceManager;
      for (const { state, workspaceId, cleanId } of this.#kept.orders(space)) if (!hasEnded(state)) for (const id of [workspaceId, cleanId]) if (id !== null && manager.has(space, id)) manager.touch(space, id);
    });
  }
  /** Saved states that must not be cleaned away. */
  states(space: UserSpace): string[] { return this.#kept.orders(space).flatMap(({ held, seen, judged, leavingSeen }) => [held, seen, judged, leavingSeen]).filter((state) => state !== null); }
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
  saveBrief(space: UserSpace, { id, version, brief: given }: { id: string; version: number; brief: Brief }): WorkOrder {
    const order = this.#toApprove(space, id), brief = storable(given);
    if (order.version !== version) throw new UserError("conflict", "This work order has changed. Look again.");
    return sentOrder(this.#kept.change(space, id, { brief, briefHash: hashBrief(brief) }, { reason: "The brief was edited." }), this.#s.workspaceManager);
  }
  approve(space: UserSpace, { id, briefHash }: { id: string; briefHash: string }): WorkOrder {
    if (this.#toApprove(space, id).briefHash !== briefHash) throw new UserError("conflict", "The brief has changed. Read it again.");
    this.#kept.change(space, id, { state: "waiting" });
    this.look(space);
    return this.#sent(space, id);
  }
  async turnDown(space: UserSpace, { id, reason }: { id: string; reason: string }): Promise<WorkOrder> {
    const order = this.#kept.order(space, id), { state, seen, judged, held } = order, isAtWork = this.#going.get(space.id)?.at?.id === id || this.#isAtWork(space, order);
    // Work that is not finished is known to nobody yet, so it is looked at once it has ended. When no step of this order is at work, a person can have changed files, and only what was known before may go with the copy.
    const known = isAtWork && steps.includes(state) && state !== "clean" ? null : judged ?? seen ?? held;
    // Before its work is ended, so that nobody begins it again meanwhile.
    this.#kept.change(space, id, { state: "turned-down", asks: null, reason, seen: known, judged: null });
    const at = this.#going.get(space.id)?.at;
    if (at?.id === id) at.stop.abort();
    try {
      if (at?.id === id) await at.done;
      await this.endWork(space, id);
      await this.clear(space, id);
    } finally { this.look(space); }
    return this.#sent(space, id);
  }
  /** Tries again what the order asks about. */
  async goOn(space: UserSpace, { id }: { id: string }): Promise<WorkOrder> {
    const order = this.#kept.order(space, id), { asks, state } = order;
    if (!asks) throw new UserError("conflict", "This work order asks for nothing now.");
    if (asks.kind === "work-ended") {
      await this.endWork(space, id);
      const now = this.#kept.order(space, id);
      // Somebody can have asked for the same meanwhile.
      if (now.asks?.kind === "work-ended") this.#kept.change(space, id, { asks: null, round: now.round + 1, conversationId: null }, { reason: "Begun again." });
    } else if (asks.kind === "packages") {
      const packages = await this.#ground.packages(space, order);
      if (this.#kept.order(space, id).asks?.kind === "packages") this.#kept.change(space, id, { asks: null, packages }, { reason: "Goes on with the packages that are installed now." });
    } else if (asks.kind === "release") {
      const reason = `${named([asks.path])} stays locked. Repair the bug without it.`;
      this.#kept.change(space, id, { asks: null, ...againWith(order, { ok: false, reason, output: "", mark: `not released\n${asks.path}` }) }, { reason });
    } else if (steps.includes(state) || state === "brief") this.#again.add(id);
    this.look(space);
    return this.#sent(space, id);
  }
  /** The same try begins again, and may change this file. */
  release(space: UserSpace, { id, path }: { id: string; path: string }): WorkOrder {
    const { asks, released, round } = this.#kept.order(space, id);
    if (asks?.kind !== "release" || asks.path !== path) throw new UserError("conflict", "This work order does not ask for a file.");
    this.#kept.change(space, id, { asks: null, released: [...released, path], round: round + 1, conversationId: null, lastMark: "" }, { reason: `Released: ${named([path])}.` });
    this.look(space);
    return this.#sent(space, id);
  }
  /** Cancels the jobs of an order, paused ones too, because nobody can resume them. */
  async endWork(space: UserSpace, id: string): Promise<void> {
    for (const { job } of this.#s.jobs.ownedBy(space, feature, id)) {
      if (!goingOn.includes(job.state) && job.state !== "paused") continue;
      // It can have ended just before.
      try { await this.#s.jobs.cancel(space, job.id); } catch (error) { if (!(error instanceof UserError)) throw error; }
    }
  }
  /** Whether there is still a copy that goes with this order. */
  holds(space: UserSpace, id: string): boolean {
    const { workspaceId, cleanId, leaving } = this.#kept.order(space, id);
    return [workspaceId, cleanId, leaving].some((copy) => copy !== null && this.#s.workspaceManager.has(space, copy));
  }
  /** Deletes the copies that an order left, and all of one that has ended. What cannot be deleted now is tried again at a later look. */
  clear(space: UserSpace, id: string): Promise<void> {
    const work = (this.#clearing.get(space.id) ?? Promise.resolve()).then(() => this.#clearNow(space, id)).catch((error: unknown) => {
      if (!(error instanceof UserError)) this.#log(`the copies of work order ${id} of account ${space.id}`, error);
    }).finally(() => { if (this.#clearing.get(space.id) === work) this.#clearing.delete(space.id); });
    this.#clearing.set(space.id, work);
    return work;
  }
  async #clearNow(space: UserSpace, id: string): Promise<void> {
    const drop = async (copy: string, seen: string | null, gone: OrderChange, commit: string | null = null) => {
      const { kept } = await this.#ground.drop(space, copy, seen, commit);
      this.#kept.change(space, id, gone, kept ? { reason: staysHere } : undefined);
    };
    const { leaving, leavingSeen } = this.#kept.order(space, id);
    if (leaving !== null) await drop(leaving, leavingSeen, { leaving: null, leavingSeen: null });
    const order = this.#kept.order(space, id), { state, workspaceId, cleanId, held } = order;
    // While its work is still being ended nobody can say what is in them.
    if (!hasEnded(state) || this.#going.get(space.id)?.at?.id === id || this.#s.jobs.openOf(space, feature).some((owner) => owner.id === id)) return;
    if (cleanId !== null) await drop(cleanId, null, { cleanId: null });
    if (workspaceId === null) return;
    let { seen } = order;
    if (seen === null && held !== null && this.#s.workspaceManager.has(space, workspaceId)) {
      await this.#ground.quiet(space, order);
      const left = await this.#ground.changed(space, workspaceId, held);
      seen = left.state;
      this.#kept.change(space, id, { seen }, left.files.length ? { reason: leftIn(left.files) } : undefined);
    }
    // Without any state nobody knows what is in it.
    if (seen === null) this.#kept.change(space, id, { workspaceId: null }, this.#s.workspaceManager.has(space, workspaceId) ? { reason: staysHere } : undefined);
    else await drop(workspaceId, seen, { workspaceId: null }, order.commit);
  }
  #sent(space: UserSpace, id: string): WorkOrder { return sentOrder(this.#kept.order(space, id), this.#s.workspaceManager); }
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
      for (const { id, asks } of this.#kept.inState(space, "brief", ...steps)) if (asks?.kind === "cannot-now") this.#again.add(id);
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
      for (const { id } of this.#kept.withLeftCopies(space)) void this.clear(space, id);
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
  /** The step ended early and nothing came of it. It begins again by itself a few times when only the model could not answer. Otherwise a person says whether to go on. */
  #endedEarly(space: UserSpace, order: StoredOrder, job: Job | undefined): void {
    const text = endOf(job), conversationId = job?.conversationId ?? null, unanswered = (order.unanswered ?? 0) + 1;
    if (!isUnanswered(job) || unanswered > mostUnanswered) { this.#ask(space, order, { kind: "work-ended", text }, conversationId); return; }
    this.#kept.change(space, order.id, { asks: { kind: "cannot-now", text }, round: order.round + 1, conversationId: null, unanswered }, { reason: text, conversationId });
  }
  /** The job of an order's step once it has finished. */
  #finished(space: UserSpace, order: StoredOrder): Job | undefined {
    if (order.asks?.kind === "work-ended") return undefined;
    const job = this.#jobOf(space, order);
    if (job ? goingOn.includes(job.state) : order.conversationId === null) return undefined;
    if (job?.state === "finished") return job;
    this.#endedEarly(space, order, job);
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
      const job = this.#jobOf(space, order), isEarly = order.asks !== null && order.unanswered > 0 && !this.#again.has(order.id);
      if (!job) { if (!isEarly) idle.push(order); } else if (goingOn.includes(job.state)) busy.add(order.lineId);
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
    this.#again.delete(order.id);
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
      if (building.some((order) => this.#isAtWork(space, order))) return;
      // One whose model has worked goes before one that has only been told to go on.
      const order = building.find(({ conversationId }) => conversationId !== null) ?? building[0] ?? this.#nextAgain(space);
      if (order) await this.#step(space, order, going);
      else if (!await this.#beginNext(space, going)) return;
    }
  }
  #isAtWork(space: UserSpace, order: StoredOrder): boolean { const job = this.#jobOf(space, order); return job !== undefined && goingOn.includes(job.state); }
  /** An order whose step could not be done before and is to be tried again. */
  #nextAgain(space: UserSpace): StoredOrder | undefined {
    const order = this.#kept.inState(space, ...steps).find(({ id, asks }) => asks?.kind === "cannot-now" && this.#again.has(id));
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
    this.#each(space, this.#kept.inState(space, ...steps, "ready"), (order) => {
      const { id, workspaceId } = order;
      if (workspaceId !== null && !this.#s.workspaceManager.has(space, workspaceId)) this.#kept.change(space, id, { ...leavesClean(order), state: "stopped", asks: null, reason: "Its copy was deleted." });
    });
  }

  // Beginning an order

  /** Why no order of this line can have its copies now, or undefined. */
  #noRoom(space: UserSpace, { id, workspaceId }: StoredLine): string | undefined {
    const manager = this.#s.workspaceManager;
    const held = this.#kept.orders(space, id).filter((order) => !hasEnded(order.state) && order.workspaceId !== null && manager.has(space, order.workspaceId));
    if (held.length >= mostHeld) return "Three orders of this line hold a copy. Turn one of them down to make room.";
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
  /** How long an order may still work. Its jobs count, and everything that was done beside them, whether it was finished or not. */
  #left(space: UserSpace, { id, workedMs, settings }: StoredOrder): number {
    return (settings?.limits.hours ?? Infinity) * hour - workedMs - this.#s.jobs.ownedBy(space, feature, id).reduce((sum, { spentMs }) => sum + spentMs, 0);
  }
  /** Writes down what a step takes, once a minute too, so that one that ends the server each time comes to an end. Call it when the step is over. */
  #clock(space: UserSpace, id: string): () => void {
    let since = performance.now();
    const write = () => {
      const now = performance.now(), ms = Math.ceil(now - since);
      since = now;
      try { this.#kept.change(space, id, { workedMs: this.#kept.order(space, id).workedMs + ms }); } catch (error) { if (!(error instanceof UserError)) this.#log(`the time of work order ${id} of account ${space.id}`, error); }
    }, timer = setInterval(write, minute).unref();
    return () => { clearInterval(timer); write(); };
  }
  async #stopAtLimit(space: UserSpace, order: StoredOrder): Promise<void> {
    const { settings, copy, held } = begunWith(order), { hours } = settings.limits;
    let { seen } = order, left = "";
    // What the model or the checks did last was judged by nobody, and is known from now on. Without such work only a person can have changed something, and that stays unknown.
    if (order.state !== "clean" && (order.judged !== null || this.#jobOf(space, order))) {
      try {
        await this.#ground.quiet(space, order);
        const { state, files } = await this.#ground.changed(space, copy, held);
        seen = state;
        if (files.length) left = ` ${leftIn(files)}`;
      } catch (error) { if (!(error instanceof UserError)) this.#log(`work order ${order.id} of account ${space.id}`, error); }
    }
    const reason = `It reached its limit of ${hours} hour${hours === 1 ? "" : "s"}.`;
    if (this.#still(space, order)) this.#kept.change(space, order.id, { ...leavesClean(order), state: "stopped", seen, judged: null, reason }, { reason: reason + left });
    await this.clear(space, order.id);
  }
  /** Does what comes next, by what the tables say. */
  async #step(space: UserSpace, order: StoredOrder, going: Going): Promise<void> {
    const leftMs = this.#left(space, order);
    if (leftMs <= 0) { await this.#stopAtLimit(space, order); return; }
    const stop = new AbortController(), signal = AbortSignal.any([going.closing.signal, stop.signal, AbortSignal.timeout(Math.min(leftMs + 1000, longestMs))]);
    const over = Promise.withResolvers<void>(), ended = this.#clock(space, order.id);
    going.at = { id: order.id, stop, done: over.promise };
    this.#again.delete(order.id);
    try {
      if (order.state === "clean") await this.#checkClean(space, order, signal);
      else if (order.state === "reproduce" && !this.#kept.tests(space, order.id)) await this.#baseline(space, order, signal);
      else if (order.conversationId === null && !this.#jobOf(space, order)) await (order.state === "repair" ? this.#askForRepair(space, order) : this.#askForTest(space, order));
      else await (order.state === "repair" ? this.#checkRepair(space, order, signal) : this.#checkTest(space, order, signal));
    } catch (error) { this.#failed(space, order, error, signal); } finally {
      ended();
      going.at = null;
      this.#said.delete(order.id);
      over.resolve();
    }
  }
  /** Ends what the model left running in the copy. The person can be at work there too, and then this is not the moment. */
  async #quiet(space: UserSpace, order: StoredOrder): Promise<string> {
    const { copy } = begunWith(order);
    await this.#ground.quiet(space, order);
    return copy;
  }
  /** Before anything runs in the copy or the model reads its instructions. What the work changed is judged first, so nobody is asked to trust what may not count. */
  #needTrust(space: UserSpace, copy: string): void { if (!this.#s.workspaceManager.trusted(space, copy)) throw new UserError("conflict", trustAgain); }
  /** With nobody else at work in the copy until it is done. */
  async #alone(space: UserSpace, order: StoredOrder, work: (copy: string) => Promise<void>): Promise<void> {
    return this.#aloneIn(space, await this.#quiet(space, order), work);
  }
  async #aloneIn<T>(space: UserSpace, copy: string, work: (copy: string) => Promise<T>): Promise<T> {
    const manager = this.#s.workspaceManager, tell = () => { for (const type of ["workspaces.changed", "factory.changed"] as const) this.#s.bus.toUser(space.id, { type }); };
    try { return await manager.alone(copy, checkingOrder, () => inUse(this.#s, space, copy), () => { tell(); return work(copy); }); } finally {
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
      this.#needTrust(space, copy);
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
  /** Gives the model the next piece of work in the copy, in a conversation of its own. */
  async #askForWork(space: UserSpace, order: StoredOrder, title: string, prompt: (copy: string, brief: Brief) => Promise<string>): Promise<void> {
    const { settings: { limits, models } } = begunWith(order), { brief } = order;
    if (!brief) throw new Error(`Work order ${order.id} is in a step without its brief.`);
    const copy = await this.#quiet(space, order);
    this.#needTrust(space, copy);
    const text = await prompt(copy, brief), doing = this.#s.workspaceManager.doing(copy), problem = doing === undefined ? inUse(this.#s, space, copy) : `The copy is busy: ${doing}.`;
    if (problem !== undefined) throw new UserError("conflict", problem);
    if (!this.#still(space, order)) return;
    const job = this.#s.jobs.create(space, {
      kind: "agent", workspaceId: copy, title: `${title}: ${order.title}`, prompt: text, mode: "auto-run", hostsClosed: true, web: false,
      model: models.work ?? undefined, limits: { turns: limits.turns, minutes: Math.min(limits.minutes, Math.max(1, Math.ceil(this.#left(space, order) / minute))) }, owner: { feature, id: order.id, step: stepOf(order) },
    });
    this.#kept.change(space, order.id, { conversationId: job.conversationId });
  }
  #askForTest(space: UserSpace, order: StoredOrder): Promise<void> {
    const { settings } = begunWith(order), { base } = order;
    return this.#askForWork(space, order, "Test", async (_copy, brief) => words.reproduce({ brief, base, settings }, failureOf(order)));
  }
  #askForRepair(space: UserSpace, order: StoredOrder): Promise<void> {
    const { settings, held } = begunWith(order), { base, test, released } = order;
    if (test === null) throw new Error(`Work order ${order.id} is to be repaired without a test.`);
    return this.#askForWork(space, order, "Repair", async (copy, brief) => {
      let changes: string;
      // The model is told of what cannot be compared, and can put it right.
      try { changes = diffOf(await this.#ground.changed(space, copy, held)); } catch (error) { if (!(error instanceof UserError)) throw error; changes = error.message; }
      return words.repair({ brief, base, test, released, settings }, changes, failureOf(order));
    });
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
    if (order.judged === null && job?.state !== "finished" && (!changed.files.length || changed.state === order.seen)) { this.#endedEarly(space, order, job); return undefined; }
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
      const { settings, held } = begunWith(order), work = await this.#workIn(space, order, copy, "The new test");
      if (!work) return;
      const { changed, conversationId } = work, found = newTestIn(settings, changed), text = found.ok ? textGate(await this.#ground.uncounted(space, copy, held, changed)) : found, results: CheckResult[] = [];
      let gate: ReturnType<typeof reproduceGate> = text, testHash: string | null = null, seen = changed.state;
      if (found.ok && text.ok) {
        this.#needTrust(space, copy);
        testHash = (await snapshotsOf(this.#s).of(space).of(copy, this.#s.workspaceManager.folder(space, copy)).entryOf(changed.state, found.test))?.hash ?? null;
        if (!this.#still(space, order)) return;
        this.#kept.change(space, order.id, { judged: changed.state });
        const alone: [Ran, Ran] = [await this.#runAlone(space, copy, settings, found.test, signal), await this.#runAlone(space, copy, settings, found.test, signal)];
        results.push(...alone.flatMap((ran) => ran.results));
        gate = aloneGate(alone);
        if (gate.ok) {
          const all = await this.#runAll(space, copy, settings, signal);
          results.push(...all.results);
          gate = reproduceGate({ settings, changed, alone, all, before: this.#kept.tests(space, order.id) ?? [] });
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
        this.#kept.change(space, order.id, { ...its, state: "repair", try: 0, reason: "", test, testHash, shown, conversationId: null, lastOutput: "", lastMark: "" }, { reason: "A new test shows the bug.", conversationId, results: asExpected(results) });
      } else this.#tryAgain(space, order, its, gate, { conversationId, results });
    });
  }
  /** The locked file that the model asks the person for. Any other path is no question, nor is a file that is not there at the base, nor the test of the order, which nobody can release. */
  async #neededBy(space: UserSpace, order: StoredOrder, copy: string, job: Job | undefined): Promise<string | undefined> {
    const said = job?.state === "finished" ? neededFile(job.summary) : undefined, path = said === undefined ? "" : inside(posix.resolve("/workspace", said));
    if (!path || path.startsWith("/") || refusalFor(path, "copy") !== undefined || path.toLowerCase() === order.test?.toLowerCase()) return undefined;
    const { settings, held } = begunWith(order);
    if (!isLocked(settings, order.released, path)) return undefined;
    const kind = (await snapshotsOf(this.#s).of(space).of(copy, this.#s.workspaceManager.folder(space, copy)).entryOf(held, path))?.kind;
    return kind === "file" || kind === "run" ? path : undefined;
  }
  #checkRepair(space: UserSpace, order: StoredOrder, signal: AbortSignal): Promise<void> {
    return this.#alone(space, order, async (copy) => {
      const { settings, held } = begunWith(order), { test, testHash, released, shown } = order, who = "The checks", work = await this.#workIn(space, order, copy, who);
      if (!work) return;
      if (test === null || testHash === null) throw new Error(`Work order ${order.id} is to be repaired without a test.`);
      const { changed, job, conversationId } = work, needed = order.judged === null ? await this.#neededBy(space, order, copy, job) : undefined;
      if (!this.#still(space, order)) return;
      if (needed !== undefined) {
        const text = `The repair needs a change to ${needed}, which is locked.`;
        this.#kept.change(space, order.id, { asks: { kind: "release", path: needed, text }, seen: changed.state, changed: summaryOf(changed) }, { reason: text, conversationId });
        return;
      }
      const now = changed.files.some(({ path }) => path === test) ? await snapshotsOf(this.#s).of(space).of(copy, this.#s.workspaceManager.folder(space, copy)).entryOf(changed.state, test) : undefined;
      if (!this.#still(space, order)) return;
      const locked = lockedGate({ settings, released, changed, test: { path: test, hash: testHash }, hashOf: (path) => (path === test ? now?.hash ?? null : null) }), results: CheckResult[] = [];
      const size = locked.ok ? sizeGate(settings.limits, changed) : locked, text = size.ok ? textGate(await this.#ground.uncounted(space, copy, held, changed)) : size;
      let gate = text.ok ? repairedGate(changed, test) : text, seen = changed.state;
      if (gate.ok) {
        this.#needTrust(space, copy);
        this.#kept.change(space, order.id, { judged: changed.state });
        const ran = await this.#runAll(space, copy, settings, signal), left = await this.#leftBy(who, space, copy, changed.state);
        results.push(...ran.results);
        gate = andOf(left.gate, repairGate({ ran, before: this.#kept.tests(space, order.id) ?? [], shown }));
        seen = left.now;
      }
      if (!this.#still(space, order)) return;
      const its: OrderChange = { seen, judged: null, changed: summaryOf(changed) };
      if (gate.ok) this.#kept.change(space, order.id, { ...its, state: "clean", try: order.try + 1, reason: "" }, { reason: "The repair passed every check.", conversationId, results });
      else this.#tryAgain(space, order, its, gate, { conversationId, results });
    });
  }

  // The clean check

  /** Deletes the clean copy of an earlier check, because nobody knows how far that came. */
  async #dropClean(space: UserSpace, id: string): Promise<void> {
    const order = this.#kept.order(space, id);
    if (order.cleanId !== null) this.#kept.change(space, id, leavesClean(order));
    await this.clear(space, id);
    if (this.#kept.order(space, id).leaving !== null) throw new UserError("conflict", "An earlier copy of this work order could not be deleted yet.");
  }
  /** A fresh copy at the base with these of the changed files in it. `problem`: they can never be made there. Undefined when the order has gone on already, or asks. */
  async #makeClean(space: UserSpace, order: StoredOrder, changed: Changed, paths: readonly string[]): Promise<{ workspaceId: string; held: string } | { problem: string } | undefined> {
    await this.#dropClean(space, order.id);
    const place = await this.#ground.clean(space, order, (cleanId) => {
      try { this.#kept.change(space, order.id, { cleanId }); } catch (error) { void this.#ground.drop(space, cleanId, null).catch((why: unknown) => { this.#log(`copy ${cleanId}`, why); }); throw error; }
      if (!this.#still(space, order)) throw new UserError("conflict", "This work order is in another state now. Look again.");
    });
    const now = this.#still(space, order);
    if (!now) return undefined;
    if (place === "packages") { this.#ask(space, now, { kind: "packages", text: otherPackages }); return undefined; }
    if (place === "differs") { this.#kept.change(space, order.id, { ...leavesClean(now), state: "stopped", reason: "The clean copy is not the same as the base." }, { conversationId: null }); return undefined; }
    return await this.#ground.bring(space, place.workspaceId, changed, paths) ?? place;
  }
  /**
   * What was judged is judged once more where nothing else is. Three copies are made for that, one after the other. In the first the new test alone has
   * to show the bug: it is code of the model, and could change a tool there that the checks use. In the second everything runs. The commit is made in
   * the third, in which nothing ever ran, because code that runs in a repository can also change what git says and commits there.
   */
  async #checkClean(space: UserSpace, order: StoredOrder, signal: AbortSignal): Promise<void> {
    const { settings, copy, held } = begunWith(order), { test, shown, seen, brief, title } = order, results: CheckResult[] = [];
    if (test === null || seen === null || !brief) throw new Error(`Work order ${order.id} is to be checked without its repair.`);
    const fails = ({ reason, output, mark }: Gate & { ok: false }) => {
      const now = this.#still(space, order);
      if (now) this.#tryAgain(space, order, leavesClean(now), { ok: false, reason: `In a clean copy: ${reason}`, output, mark: `clean\n${mark}` }, { conversationId: order.conversationId, results });
    };
    const cannotBe = (problem: string) => { fails({ ok: false, reason: problem, output: "", mark: problem }); };
    try {
      const changed = await this.#ground.changed(space, copy, held, seen), all = changed.files.map(({ path }) => path);
      const first = await this.#makeClean(space, order, changed, [test]);
      if (!first) return;
      if ("problem" in first) { cannotBe(first.problem); return; }
      const alone = await this.#aloneIn(space, first.workspaceId, (clean) => this.#runAlone(space, clean, settings, test, signal)), shows = cleanGate(alone, shown), now = this.#still(space, order);
      results.push(...(shows.ok ? asExpected(alone.results) : alone.results));
      if (!now) return;
      // No repair can mend that.
      if (!shows.ok) { this.#kept.change(space, order.id, { ...leavesClean(now), state: "stopped", reason: shows.reason, lastOutput: shows.output, lastMark: shows.mark }, { conversationId: null, results }); return; }

      const second = await this.#makeClean(space, order, changed, all);
      if (!second) return;
      if ("problem" in second) { cannotBe(second.problem); return; }
      const ran = await this.#aloneIn(space, second.workspaceId, (clean) => this.#runAll(space, clean, settings, signal)), gate = repairGate({ ran, before: this.#kept.tests(space, order.id) ?? [], shown });
      results.push(...ran.results);
      if (!gate.ok) { fails(gate); return; }
      const wrong = await this.#ground.unlike(space, second, changed);
      if (wrong.length) { cannotBe(`The checks changed files: ${named(wrong)}.`); return; }
      if (!this.#still(space, order)) return;

      const third = await this.#makeClean(space, order, changed, all);
      if (!third) return;
      if ("problem" in third) { cannotBe(third.problem); return; }
      const made = await this.#ground.commit(space, order, third, changed, words.commit(title, brief));
      if ("problem" in made) { cannotBe(made.problem); return; }
      if (!this.#still(space, order)) return;
      this.#kept.change(space, order.id, {
        state: "ready", reason: "", workspaceId: third.workspaceId, cleanId: null, leaving: copy, leavingSeen: seen, held: third.held, seen: made.seen, commit: made.commit, lastOutput: "", lastMark: "",
      }, { reason: "The repair passed every check in a clean copy and is committed in another one.", results });
    } finally {
      // When it was cut off the copy is deleted here too, unless the server stops. Then the next start does it.
      if (!this.#closed) await this.#dropClean(space, order.id).catch((error: unknown) => { if (!(error instanceof UserError)) throw error; });
    }
  }

  /** The next try goes on from the files as they are, in a conversation of its own. One that passed in the copy and failed in the clean one was counted already. */
  #tryAgain(space: UserSpace, order: StoredOrder, its: OrderChange, gate: Gate & { ok: false }, log: { conversationId: string | null; results: CheckResult[] }): void {
    const { reason, output, mark } = gate, { state, lastMark } = order, tries = state === "clean" ? order.try : order.try + 1, stop = (text: string, why = text) => {
      this.#kept.change(space, order.id, { ...its, state: "stopped", try: tries, reason: text, lastOutput: output, lastMark: mark }, { ...log, reason: why });
    };
    if (state === "reproduce") { if (tries >= mostTries.reproduce) { stop(notShown, `${notShown} ${reason}`); return; } }
    else if (mark === lastMark) { stop(`The same failure came twice: ${reason}`); return; }
    else if (tries >= mostTries.repair) { stop(`Three tries did not pass the checks. ${reason}`); return; }
    this.#kept.change(space, order.id, { ...its, ...againWith(order, gate), try: tries, ...(state === "clean" && { state: "repair" }) }, { ...log, reason });
  }
}

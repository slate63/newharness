import type { Asks, Brief, Job, JobState, WorkOrder } from "@newharness/protocol";
import { UserError } from "../errors.ts";
import { underWay } from "../jobs/jobs.ts";
import type { Services } from "../server/services.ts";
import type { UserSpace } from "../users/space.ts";
import { hashBrief, readBrief } from "./brief.ts";
import { type FactoryStore, sentOrder, type StoredOrder } from "./store.ts";
import { words } from "./words.ts";

/** What its jobs carry as the name of their feature. */
const feature = "factory";
type Ended = Parameters<Services["jobs"]["owners"]["set"]>[1]["ended"];

/** Orders of one person that are in `brief` or `approve`. */
const mostBriefs = 10;
/** The server or its database can go away just when a job ends, and then nobody hears of it. */
const lookEveryMs = 5 * 60_000;
const goingOn: readonly JobState[] = ["queued", ...underWay];
/** A job belongs to one step, so it is found again after a restart. */
const stepOf = ({ state, round }: StoredOrder): string => `${state}:${round}`;

/**
 * Moves work orders from state to state. The model only writes: what comes next is decided here, from what the tables say now and never from what a
 * job said when it ended. So an order can be looked at at any time, and as often as anybody likes.
 */
export class Factory {
  readonly #s: Services;
  readonly #kept: FactoryStore;
  #timer: NodeJS.Timeout | undefined;
  #closed = false;
  constructor(services: Services, kept: FactoryStore) { this.#s = services; this.#kept = kept; }

  begin(): void {
    this.#lookAtAll();
    this.#timer = setInterval(() => { this.#lookAtAll(); }, lookEveryMs).unref();
  }
  close(): void { this.#closed = true; clearInterval(this.#timer); }
  /** Called from inside the queue of jobs, so the work is done once that is through. It can come twice for one step, and then the second look finds nothing to do. */
  readonly ended: Ended = (space) => { setImmediate(() => { this.#look(space); }); };

  // What a person or a program with a key asks for

  create(space: UserSpace, input: { lineId: string; title: string; report: string }): WorkOrder {
    this.#kept.line(space, input.lineId);
    if (this.#kept.inState(space, "brief", "approve").length >= mostBriefs) throw new UserError("conflict", "Ten briefs wait already. Decide on one first.");
    const { id } = this.#kept.create(space, input);
    this.#look(space);
    return this.#sent(space, id);
  }
  saveBrief(space: UserSpace, { id, version, brief }: { id: string; version: number; brief: Brief }): WorkOrder {
    const order = this.#toApprove(space, id);
    if (order.version !== version) throw new UserError("conflict", "This work order has changed. Look again.");
    return sentOrder(this.#kept.change(space, id, { brief, briefHash: hashBrief(brief) }, { reason: "The brief was edited." }));
  }
  approve(space: UserSpace, { id, briefHash }: { id: string; briefHash: string }): WorkOrder {
    if (this.#toApprove(space, id).briefHash !== briefHash) throw new UserError("conflict", "The brief has changed. Read it again.");
    return sentOrder(this.#kept.change(space, id, { state: "waiting" }));
  }
  async turnDown(space: UserSpace, { id, reason }: { id: string; reason: string }): Promise<WorkOrder> {
    // Before its work is ended, so that nobody begins it again meanwhile.
    this.#kept.change(space, id, { state: "turned-down", asks: null, reason });
    await this.endWork(space, id);
    return this.#sent(space, id);
  }
  /** Tries again what the order asks about. */
  async goOn(space: UserSpace, { id }: { id: string }): Promise<WorkOrder> {
    const { asks } = this.#kept.order(space, id);
    if (!asks) throw new UserError("conflict", "This work order asks for nothing now.");
    if (asks.kind === "work-ended") {
      await this.endWork(space, id);
      const order = this.#kept.order(space, id);
      // Somebody can have asked for the same meanwhile.
      if (order.asks?.kind === "work-ended") this.#kept.change(space, id, { asks: null, round: order.round + 1, conversationId: null }, { reason: "Begun again." });
    }
    this.#look(space);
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
  #lookAtAll(): void {
    try {
      for (const { id, disabled } of this.#s.accounts.users()) {
        if (disabled) continue;
        try { this.#look(this.#s.spaces.get(id)); } catch (error) { this.#log(`account ${id}`, error); }
      }
    } catch (error) { this.#log("accounts", error); }
  }
  /** Takes every order of a person as far as it goes now. One that fails does not hold up the others. */
  #look(space: UserSpace): void {
    if (this.#closed) return;
    try {
      const user = this.#s.accounts.user(space.id);
      if (!user || user.disabled) return;
      this.#lookAtBriefs(space);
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
    if (asks?.kind !== next.kind || asks.text !== next.text) this.#kept.change(space, id, { asks: next }, { reason: next.text, conversationId });
  }
  /** The job of an order's step once it has finished. One that ended in another way makes the order ask, and a person says whether to go on. */
  #finished(space: UserSpace, order: StoredOrder): Job | undefined {
    if (order.asks?.kind === "work-ended") return undefined;
    const job = this.#jobOf(space, order);
    if (!job) {
      if (order.conversationId !== null) this.#ask(space, order, { kind: "work-ended", text: "The conversation of this step was deleted." });
      return undefined;
    }
    if (goingOn.includes(job.state)) return undefined;
    if (job.state === "finished") return job;
    // What a paused job says of itself is how to go on in its conversation, and that moves no order.
    const text = job.state === "cancelled" ? "The work on this step was cancelled." : job.state === "paused" ? "The work on this step stopped before it was finished." : job.problem || "The work on this step ended early.";
    this.#ask(space, order, { kind: "work-ended", text }, job.conversationId);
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
    this.#each(space, idle, (order) => { if (!busy.has(order.lineId) && this.#askForBrief(space, order)) busy.add(order.lineId); });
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
      if (!this.#s.workspaceManager.trusted(space, workspaceId)) throw new UserError("conflict", "The workspace needs your trust again, because its instructions changed.");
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
}

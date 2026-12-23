import type { ModelRef, Research, ResearchPlan, ResearchSize } from "@newharness/protocol";
import { ModelError } from "@newharness/runtime";
import { UserError } from "../errors.ts";
import type { ResolvedModel } from "../models/connections.ts";
import { within } from "../online/fetch-page.ts";
import type { UserSpace } from "../users/space.ts";
import { changeResearch, keepPiece, readPiece, readResearch, type ResearchStep, type StoredResearch, workedMs } from "./store.ts";

/** The most that each size may use. `gaps`: how many of the searches are kept for what is still missing after the first round. */
export const sizes: Record<ResearchSize, Research["limits"] & { gaps: number }> = {
  short: { searches: 6, gaps: 1, pages: 8, minutes: 10 }, standard: { searches: 12, gaps: 3, pages: 20, minutes: 30 }, thorough: { searches: 30, gaps: 7, pages: 50, minutes: 90 },
};
const minute = 60_000;
/** How long it waits before a model that did not answer is asked again. */
const retryAfter = [30_000, 2 * minute, 10 * minute];
const beforeOutline: readonly ResearchStep[] = ["plan", "search", "read", "gaps"];

/** Something has to pass before the work can go on. Whatever else is thrown ends it as failed: a `UserError` with its sentence. */
export class ResearchPaused extends UserError { constructor(message: string) { super("unavailable", message); } }

/** What research does. The run gives them all they may know, and keeps what they have done. They can be called again from the beginning at any time. */
export type Steps = { plan: (run: Run) => Promise<ResearchPlan>; work: (run: Run) => Promise<{ title: string; summary: string; report: string }> };

/** What a piece of work may use. `signal` ends it. */
export type Piece = {
  signal: AbortSignal;
  /** Asks the model once it is this one's turn. When the model does not answer, `ask` is called again later. */
  atModel: <T>(ask: (model: ResolvedModel, signal: AbortSignal) => Promise<T>) => Promise<T>;
};

/** Time that a test can move. Whoever waits is let go by a timer or by `tick`. */
export class Clock {
  now: () => number = Date.now;
  readonly #waiting = new Set<() => void>();
  /** Waits until that time, or fails when the signal ends it. */
  until(at: number, signal: AbortSignal): Promise<void> {
    return new Promise((resolve, reject) => {
      if (signal.aborted) return reject(signal.reason as Error);
      let timer: NodeJS.Timeout | undefined;
      const done = (settle: () => void) => { clearTimeout(timer); this.#waiting.delete(look); signal.removeEventListener("abort", stop); settle(); };
      const stop = () => done(() => reject(signal.reason as Error));
      const look = () => {
        clearTimeout(timer);
        const left = at - this.now();
        if (left <= 0) done(resolve); else timer = setTimeout(look, left);
      };
      signal.addEventListener("abort", stop, { once: true });
      this.#waiting.add(look);
      look();
    });
  }
  tick(): void { for (const look of [...this.#waiting]) look(); }
}

/** What a run needs of the server. */
export type RunHost = {
  clock: Clock;
  /** Whether the administrator lets it search. */
  mayUseWeb: () => boolean;
  ensureRoom: (userId: string, bytes: number) => Promise<() => void>;
  /** Calls `work` with a place at the model, once no chat needs it. */
  withPlace: <T>(space: UserSpace, model: ModelRef, signal: AbortSignal, work: (model: ResolvedModel) => Promise<T>) => Promise<T>;
  changed: (space: UserSpace, research: StoredResearch) => void;
};

/** One research at work, from a start or a restart to its next rest. */
export class Run {
  readonly space: UserSpace;
  readonly id: string;
  readonly conversationId: string;
  readonly question: string;
  readonly useProject: boolean;
  /** Null only while it is being made. */
  readonly plan: ResearchPlan | null;
  readonly limits: (typeof sizes)[ResearchSize];
  readonly model: ModelRef;
  readonly signal: AbortSignal;
  readonly #host: RunHost;
  /** Pieces that are at work now and do not wait. Those side by side count once. */
  #busy = 0;
  #since: number;
  #worked: number;
  /** How much of that stands with the pieces. */
  #kept: number;

  constructor(host: RunHost, space: UserSpace, { id, conversationId, question, useProject, plan, size, model }: StoredResearch, signal: AbortSignal) {
    this.#host = host;
    this.space = space;
    this.id = id;
    this.conversationId = conversationId;
    this.question = question;
    this.useProject = useProject;
    this.plan = plan;
    this.limits = sizes[size];
    this.model = model;
    this.signal = signal;
    this.#since = host.clock.now();
    this.#worked = this.#kept = workedMs(space, id);
  }

  /** The time it was at work, in all its runs. Waiting for the model, for a person or for other research is no work. */
  get workedMs(): number { return this.#worked + (this.#busy > 0 ? Math.max(0, this.#host.clock.now() - this.#since) : 0); }
  /** Whether to search and read on: the person did not ask to finish, and a quarter of the time is left for writing. */
  get mayRead(): boolean { return !readResearch(this.space, this.id).finishNow && this.workedMs < this.limits.minutes * minute * 0.75; }
  /** Whether to write on. When not, the report is made from what there is. */
  get mayWrite(): boolean { return this.workedMs < this.limits.minutes * minute; }
  #atWork(change: 1 | -1): void {
    this.#worked = this.workedMs;
    this.#since = this.#host.clock.now();
    this.#busy += change;
  }

  /** Says how far it is. Totals, not what was added, so that a step can say them again after a restart. */
  count(totals: Partial<Research["counts"]>): void {
    const { counts } = readResearch(this.space, this.id);
    if (Object.entries(totals).every(([name, total]) => counts[name as keyof typeof counts] === total)) return;
    this.#host.changed(this.space, changeResearch(this.space, this.id, { counts: { ...counts, ...totals } }));
  }

  /**
   * One piece of work, done once: what it gave is kept under its step and key, and given again after a restart, a pause or a failure. It has to survive
   * JSON. `anew` does it again all the same, in place of the old one.
   */
  async piece<T>(step: ResearchStep, key: string, work: (piece: Piece) => Promise<T>, { anew = false }: { anew?: boolean } = {}): Promise<T> {
    this.signal.throwIfAborted();
    const known = anew ? undefined : readPiece(this.space, this.id, step, key);
    if (known) return known.value as T;
    if (beforeOutline.includes(step) && !this.#host.mayUseWeb()) throw new ResearchPaused("The administrator has switched the web off.");
    if (readResearch(this.space, this.id).step !== step) this.#host.changed(this.space, changeResearch(this.space, this.id, { step }));
    this.#atWork(1);
    let value: T;
    try { value = await within(() => work({ signal: this.signal, atModel: (ask) => this.#atModel(ask) }), this.signal); } finally { this.#atWork(-1); }
    this.signal.throwIfAborted();
    const body = JSON.stringify({ value });
    const release = await this.#host.ensureRoom(this.space.id, Buffer.byteLength(body)).catch((error: unknown) => { throw error instanceof UserError ? new ResearchPaused(error.message) : error; });
    try {
      // Paused, or its chat deleted, while the room was looked for.
      this.signal.throwIfAborted();
      const worked = this.workedMs;
      keepPiece(this.space, this.id, step, key, body, Math.round(worked - this.#kept));
      this.#kept = worked;
    } finally { release(); }
    // As it will be read later, so that a value that JSON changes shows at once and not after a restart.
    return (JSON.parse(body) as { value: T }).value;
  }

  async #atModel<T>(ask: (model: ResolvedModel, signal: AbortSignal) => Promise<T>): Promise<T> {
    for (let tries = 0; ; tries++) {
      let waits = true;
      this.#atWork(-1);
      try {
        return await this.#host.withPlace(this.space, this.model, this.signal, (model) => { this.#atWork(1); waits = false; return ask(model, this.signal); });
      } catch (error) {
        if (this.signal.aborted || !isSilent(error)) throw error;
        const wait = retryAfter[tries];
        if (wait === undefined) throw new ResearchPaused("The model did not answer. Continue when it runs.");
        if (!waits) { this.#atWork(-1); waits = true; }
        await this.#host.clock.until(this.#host.clock.now() + wait, this.signal);
      } finally { if (waits) this.#atWork(1); }
    }
  }
}

/** Whether the program gave no answer, or one that says it is not ready. Anything else would be answered in the same way again. */
const isSilent = (error: unknown): boolean => error instanceof ModelError && (["unreachable", "interrupted"].includes(error.code) || (error.status ?? 0) >= 500 || error.status === 429);

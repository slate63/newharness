import { type FolderMode, type FromHolder, HolderCall, type HolderProblem, type HolderResult, holderResults, type ToHolder } from "@newharness/protocol/holder";
import type { HolderStream, Streams } from "./streams.ts";

/** How long a lost connection may be away before the computer counts as away. */
export const awayAfter = 30_000;

/** A call that did not go well. The words can come from the computer, so for a model they are text from outside. */
export class HolderError extends Error {
  readonly problem: HolderProblem;
  constructor(problem: HolderProblem, message: string) { super(message); this.problem = problem; }
}

export type Answered = { value: unknown } | { error: unknown };
/**
 * What is done with an answer before its caller has it and before the computer is told that it can forget it. `n` is the number of the call, and
 * `late` says that the caller was told something else long ago. `answer` is absent when none will come: the call was given up, or never arrived there.
 * With "again" the computer keeps the answer, because nothing was made of it. When this fails with "interrupted" the call stays open, and its answer is
 * asked for once more at the next connection. Any other error is given to the caller, and the answer is done with.
 */
export type OnAnswer = (answer: Answered | undefined, about: { n: number; late: boolean }) => Promise<"done" | "again">;
export type CallOptions = {
  mode: FolderMode; conversationId?: string | null; jobId?: string | null; signal?: AbortSignal;
  /** What a command prints while it runs. Only to be shown. */
  onOutput?: (text: string) => void;
  onAnswer?: OnAnswer;
};
/** One connection to the computer. `last` is the highest number it had seen for each folder when it connected. */
export type Line = { send(message: ToHolder): void; streams: Streams; last: Readonly<Record<string, number>> };

type Open = {
  message: Extract<ToHolder, { type: "call" }>; onOutput: ((text: string) => void) | undefined;
  onAnswer: OnAnswer | undefined;
  sent: boolean; cancelled: boolean;
  /** Its answer came and is being dealt with. */
  arrived: boolean;
  /** Gives the caller the outcome, once. Undefined when they have it, or did not wait for it. */
  settle: ((outcome: Answered) => void) | undefined;
};

const keyOf = (folderId: string, n: number): string => `${n} ${folderId}`;
/** The numbers of the streams that a result brings. */
const streamsIn = (value: unknown): number[] =>
  (typeof value === "object" && value !== null ? ["stream", "input", "output", "errors"].map((name) => (value as Record<string, unknown>)[name]).filter((each) => typeof each === "number") : []);

/**
 * The calls to one computer, across all its connections. Each has a number that the computer carries out at most once, so after a lost connection the
 * same call can be sent again: the answer is the result that was missed, or that nobody knows how it ended.
 */
export class Calls {
  readonly #name: () => string;
  readonly #nextNumber: (folderId: string, ownerId: string, seen: number) => number | undefined;
  readonly #changed: () => void;
  readonly #open = new Map<string, Open>();
  #line: Line | undefined;
  #away: NodeJS.Timeout | undefined;
  #last: Readonly<Record<string, number>> = {};
  /** The last number that was used here for each folder. Once a copy is deleted nobody else remembers it, and an answer to an older call must never be taken for that of a new one. */
  readonly #used = new Map<string, number>();
  /** What the computer could not be told, because the connection was gone when the answer had been dealt with. */
  #unsaid: { folderId: string; n: number }[] = [];

  /** `nextNumber` writes the number down before it gives it, and gives none for a folder of somebody else. `changed` is told when the computer comes or goes. */
  constructor(parts: { name: () => string; nextNumber: (folderId: string, ownerId: string, seen: number) => number | undefined; changed: () => void }) {
    this.#name = parts.name;
    this.#nextNumber = parts.nextNumber;
    this.#changed = parts.changed;
  }

  /** A short break in the connection does not count as away. */
  get online(): boolean { return this.#line !== undefined || this.#away !== undefined; }

  /** Whether there is a connection at this moment. */
  get isConnected(): boolean { return this.#line !== undefined; }

  async call<Call extends HolderCall>(folderId: string, ownerId: string, call: Call, { mode, conversationId = null, jobId = null, signal, onOutput, onAnswer }: CallOptions): Promise<HolderResult<Call["do"]>> {
    signal?.throwIfAborted();
    if (!this.online) throw this.#notConnected();
    const checked = HolderCall.safeParse(call);
    if (!checked.success) throw new HolderError("invalid", "This cannot be asked of another computer.");
    const n = this.#nextNumber(folderId, ownerId, Math.max(this.#used.get(folderId) ?? 0, Object.hasOwn(this.#last, folderId) ? (this.#last[folderId] ?? 0) : 0));
    if (n === undefined) throw new HolderError("refused", "This folder belongs to somebody else.");
    this.#used.set(folderId, n);
    return new Promise<HolderResult<Call["do"]>>((resolve, reject) => {
      const open: Open = { message: { type: "call", n, folderId, ownerId, conversationId, jobId, mode, call: checked.data }, onOutput, onAnswer, sent: false, cancelled: false, arrived: false, settle: undefined };
      const abort = () => { this.#cancel(open, signal?.reason); };
      open.settle = (outcome) => {
        open.settle = undefined;
        open.onOutput = undefined;
        signal?.removeEventListener("abort", abort);
        if ("error" in outcome) reject(outcome.error as Error); else resolve(outcome.value as HolderResult<Call["do"]>);
      };
      signal?.addEventListener("abort", abort, { once: true });
      this.#open.set(keyOf(folderId, n), open);
      this.#send(open);
    });
  }
  #notConnected(): HolderError { return new HolderError("unavailable", `${this.#name()} is not connected, so this did not run.`); }
  #lost(): HolderError { return new HolderError("interrupted", `The connection to ${this.#name()} was lost while this ran, so its result is unknown. Check before running it again.`); }

  #forget({ message }: Open): void { this.#open.delete(keyOf(message.folderId, message.n)); }
  /** No answer will come any more. */
  #giveUp(open: Open): void {
    this.#forget(open);
    if (!open.arrived) void open.onAnswer?.(undefined, { n: open.message.n, late: open.settle === undefined }).catch(() => undefined);
  }
  #send(open: Open): void {
    if (!this.#line) return;
    try {
      open.sent = true;
      this.#line.send(open.message);
      if (open.cancelled) this.#line.send({ type: "cancel", folderId: open.message.folderId, n: open.message.n });
    } catch (error) {
      // Too large to be sent at all.
      this.#giveUp(open);
      open.settle?.({ error });
    }
  }
  #cancel(open: Open, reason: unknown): void {
    open.cancelled = true;
    if (open.sent) this.#line?.send({ type: "cancel", folderId: open.message.folderId, n: open.message.n }); else this.#giveUp(open);
    open.settle?.({ error: reason });
  }

  /** The computer is there. `first` may make calls that come before all others. Whatever it still owes is asked for again, with the same numbers. */
  connected(line: Line, first: () => void = () => {}): void {
    clearTimeout(this.#away);
    this.#away = undefined;
    this.#line = line;
    this.#last = line.last;
    const owed = [...this.#open.values()];
    for (const each of this.#unsaid.splice(0)) line.send({ type: "ack", ...each });
    first();
    for (const open of owed) {
      const { folderId, n } = open.message;
      if (open.arrived || this.#open.get(keyOf(folderId, n)) !== open) continue;
      // Nobody waits for this one any more. When it never arrived there, it must not begin now.
      if (!open.settle && n > (Object.hasOwn(line.last, folderId) ? (line.last[folderId] ?? 0) : 0)) { this.#giveUp(open); continue; }
      this.#send(open);
    }
    this.#changed();
  }
  /** The connection is gone. `isAway` when nobody need wait for the next one. */
  disconnected(line: Line, isAway: boolean): void {
    if (this.#line !== line) return;
    this.#line = undefined;
    // What was to come in a stream of the lost connection cannot be sent again under the same number.
    for (const open of this.#open.values()) if ("stream" in open.message.call) open.settle?.({ error: this.#lost() });
    if (isAway) return this.#goAway();
    this.#away = setTimeout(() => { this.#goAway(); }, awayAfter);
    this.#away.unref();
  }
  #goAway(): void {
    clearTimeout(this.#away);
    this.#away = undefined;
    for (const open of [...this.#open.values()]) {
      if (!open.sent) this.#giveUp(open);
      open.settle?.({ error: open.sent ? this.#lost() : this.#notConnected() });
    }
    this.#changed();
  }
  /** The computer does not belong to this server any more, or the server stops. */
  close(): void {
    this.#line = undefined;
    this.#goAway();
    for (const open of [...this.#open.values()]) this.#giveUp(open);
  }
  /** Gives up all calls for a folder whose copy is about to go. */
  abandon(folderId: string): void {
    for (const open of [...this.#open.values()]) {
      if (open.message.folderId !== folderId || open.arrived) continue;
      this.#giveUp(open);
      open.settle?.({ error: new HolderError("cancelled", "This was stopped.") });
    }
  }
  /** Ends what runs for people who may not use the computer any more. */
  endFor(isOut: (ownerId: string) => boolean): void {
    for (const open of [...this.#open.values()]) if (!open.cancelled && isOut(open.message.ownerId)) this.#cancel(open, this.#notConnected());
  }

  output({ folderId, n, text }: Extract<FromHolder, { type: "output" }>): void { this.#open.get(keyOf(folderId, n))?.onOutput?.(text); }
  result({ folderId, n, ok, value, problem, message }: Extract<FromHolder, { type: "result" }>): void {
    const line = this.#line;
    const open = this.#open.get(keyOf(folderId, n));
    if (!open || open.arrived) {
      // One that is not known here was answered before the server started, or comes for the second time.
      if (!open) this.#ack(folderId, n);
      return line?.streams.leave(streamsIn(value));
    }
    const answer = this.#read(open, { ok, value, problem, message });
    if ("error" in answer) line?.streams.leave(streamsIn(value));
    if (open.onAnswer) { void this.#dealWith(open, open.onAnswer, answer, () => line?.streams.leave(streamsIn(value))); return; }
    this.#ack(folderId, n);
    this.#forget(open);
    if (open.settle) open.settle(answer); else line?.streams.leave(streamsIn(value));
  }
  #read({ message: { call } }: Open, { ok, value, problem, message }: Pick<Extract<FromHolder, { type: "result" }>, "ok" | "value" | "problem" | "message">): Answered {
    if (!ok) return { error: new HolderError(problem ?? "failed", message ?? `${this.#name()} could not do this.`) };
    const checked = holderResults[call.do].safeParse(value);
    return checked.success ? { value: checked.data } : { error: new HolderError("failed", `${this.#name()} gave an answer that this server does not understand.`) };
  }
  #ack(folderId: string, n: number): void {
    if (this.#line) this.#line.send({ type: "ack", folderId, n }); else if (this.#unsaid.push({ folderId, n }) > 1000) this.#unsaid.shift();
  }
  async #dealWith(open: Open, onAnswer: OnAnswer, answer: Answered, leave: () => void): Promise<void> {
    const { folderId, n } = open.message;
    open.arrived = true;
    try {
      const done = await onAnswer(answer, { n, late: open.settle === undefined });
      if (done === "again") leave(); else this.#ack(folderId, n);
      this.#forget(open);
      open.settle?.(done === "again" ? { error: this.#lost() } : answer);
    } catch (error) {
      open.arrived = false;
      if (error instanceof HolderError && error.problem === "interrupted") {
        open.settle?.({ error });
        // The computer came back before this was known, so nobody else asks again.
        if (this.#line) this.#send(open);
        return;
      }
      this.#ack(folderId, n);
      this.#forget(open);
      open.settle?.({ error });
    }
  }

  /** For what a call that is made next brings to the computer. */
  openStream(): HolderStream {
    if (!this.#line) throw this.#notConnected();
    return this.#line.streams.open();
  }
  /** One that a result named. */
  streamAt(number: number): HolderStream {
    if (!this.#line) throw this.#lost();
    return this.#line.streams.at(number);
  }
}

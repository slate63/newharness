import { type FolderMode, type FromHolder, HolderCall, type HolderProblem, type HolderResult, holderResults, type ToHolder } from "@newharness/protocol/holder";
import type { HolderStream, Streams } from "./streams.ts";

/** How long a lost connection may be away before the computer counts as away. */
export const awayAfter = 30_000;

/** A call that did not go well. The words can come from the computer, so for a model they are text from outside. */
export class HolderError extends Error {
  readonly problem: HolderProblem;
  constructor(problem: HolderProblem, message: string) { super(message); this.problem = problem; }
}

export type CallOptions = {
  mode: FolderMode; conversationId?: string | null; jobId?: string | null; signal?: AbortSignal;
  /** What a command prints while it runs. Only to be shown. */
  onOutput?: (text: string) => void;
};
/** One connection to the computer. `last` is the highest number it had seen for each folder when it connected. */
export type Line = { send(message: ToHolder): void; streams: Streams; last: Readonly<Record<string, number>> };

type Open = {
  message: Extract<ToHolder, { type: "call" }>; onOutput: ((text: string) => void) | undefined;
  sent: boolean; cancelled: boolean;
  /** Gives the caller the outcome, once. Undefined when they have it, or did not wait for it. */
  settle: ((outcome: { value: unknown } | { error: unknown }) => void) | undefined;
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

  /** `nextNumber` writes the number down before it gives it, and gives none for a folder of somebody else. `changed` is told when the computer comes or goes. */
  constructor(parts: { name: () => string; nextNumber: (folderId: string, ownerId: string, seen: number) => number | undefined; changed: () => void }) {
    this.#name = parts.name;
    this.#nextNumber = parts.nextNumber;
    this.#changed = parts.changed;
  }

  /** A short break in the connection does not count as away. */
  get online(): boolean { return this.#line !== undefined || this.#away !== undefined; }

  async call<Call extends HolderCall>(folderId: string, ownerId: string, call: Call, { mode, conversationId = null, jobId = null, signal, onOutput }: CallOptions): Promise<HolderResult<Call["do"]>> {
    signal?.throwIfAborted();
    if (!this.online) throw this.#notConnected();
    const checked = HolderCall.safeParse(call);
    if (!checked.success) throw new HolderError("invalid", "This cannot be asked of another computer.");
    const n = this.#nextNumber(folderId, ownerId, Object.hasOwn(this.#last, folderId) ? (this.#last[folderId] ?? 0) : 0);
    if (n === undefined) throw new HolderError("refused", "This folder belongs to somebody else.");
    return new Promise<HolderResult<Call["do"]>>((resolve, reject) => {
      const open: Open = { message: { type: "call", n, folderId, ownerId, conversationId, jobId, mode, call: checked.data }, onOutput, sent: false, cancelled: false, settle: undefined };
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
  #send(open: Open): void {
    if (!this.#line) return;
    try {
      open.sent = true;
      this.#line.send(open.message);
      if (open.cancelled) this.#line.send({ type: "cancel", folderId: open.message.folderId, n: open.message.n });
    } catch (error) {
      // Too large to be sent at all.
      this.#forget(open);
      open.settle?.({ error });
    }
  }
  #cancel(open: Open, reason: unknown): void {
    open.cancelled = true;
    if (open.sent) this.#line?.send({ type: "cancel", folderId: open.message.folderId, n: open.message.n }); else this.#forget(open);
    open.settle?.({ error: reason });
  }

  /** The computer is there. Whatever it still owes is asked for again, with the same numbers. */
  connected(line: Line): void {
    clearTimeout(this.#away);
    this.#away = undefined;
    this.#line = line;
    this.#last = line.last;
    for (const open of [...this.#open.values()]) {
      const { folderId, n } = open.message;
      // Nobody waits for this one any more. When it never arrived there, it must not begin now.
      if (!open.settle && n > (Object.hasOwn(line.last, folderId) ? (line.last[folderId] ?? 0) : 0)) { this.#forget(open); continue; }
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
      if (!open.sent) this.#forget(open);
      open.settle?.({ error: open.sent ? this.#lost() : this.#notConnected() });
    }
    this.#changed();
  }
  /** The computer does not belong to this server any more, or the server stops. */
  close(): void {
    this.#line = undefined;
    this.#goAway();
    this.#open.clear();
  }
  /** Ends what runs for people who may not use the computer any more. */
  endFor(isOut: (ownerId: string) => boolean): void {
    for (const open of [...this.#open.values()]) if (!open.cancelled && isOut(open.message.ownerId)) this.#cancel(open, this.#notConnected());
  }

  output({ folderId, n, text }: Extract<FromHolder, { type: "output" }>): void { this.#open.get(keyOf(folderId, n))?.onOutput?.(text); }
  result({ folderId, n, ok, value, problem, message }: Extract<FromHolder, { type: "result" }>): void {
    const line = this.#line;
    // Also for one that is not known here: it was answered before the server started, or this is the second time it comes.
    line?.send({ type: "ack", folderId, n });
    const open = this.#open.get(keyOf(folderId, n));
    if (open) this.#forget(open);
    if (!open?.settle) return line?.streams.leave(streamsIn(value));
    if (!ok) return open.settle({ error: new HolderError(problem ?? "failed", message ?? `${this.#name()} could not do this.`) });
    const checked = holderResults[open.message.call.do].safeParse(value);
    if (checked.success) return open.settle({ value: checked.data });
    line?.streams.leave(streamsIn(value));
    open.settle({ error: new HolderError("failed", `${this.#name()} gave an answer that this server does not understand.`) });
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

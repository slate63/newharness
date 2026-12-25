import type { ToHolder } from "@newharness/protocol/holder";

/** How much may be on its way in one direction of a stream before the other side has said that it took some of it. */
export const streamWindow = 256 * 1024;
/** A frame holds up to 1 MB. Smaller pieces let the messages of other calls through in between. */
const largestPiece = 64 * 1024;
const mostStreams = 1000;
/** What may lie here unread, for all streams of a connection together. */
const mostUnread = 16 * 1024 * 1024;

/** Bytes to or from a computer, which wait when the other side does not keep up. It lasts no longer than the connection. */
export type HolderStream = {
  readonly number: number;
  /** Returns when all of it was sent. Fails when the stream has ended. */
  write(bytes: Uint8Array): Promise<void>;
  /** Nothing more will be written. With a problem the whole stream is over, also for what would still come. */
  end(problem?: string): void;
  /** What comes, until the computer ends it. Fails when it broke off. Leaving the loop early tells the computer to stop. Only one may read. */
  read(): AsyncGenerator<Uint8Array, void, undefined>;
};

export type StreamLine = { send(message: ToHolder): void; sendData(stream: number, bytes: Uint8Array): void };

class Stream implements HolderStream {
  readonly number: number;
  readonly #line: StreamLine;
  readonly #settled: () => void;
  #credit = streamWindow;
  #writing: Promise<void> = Promise.resolve();
  #written = false;
  #ownEnd = false;
  #otherEnd = false;
  #broken: Error | undefined;
  #chunks: Uint8Array[] = [];
  /** Read, but not told to the computer yet. */
  #taken = 0;
  #unread = 0;
  /** Those who wait for something to change. */
  #wake: (() => void)[] = [];
  /** Whether somebody here knows of it. What came before that is kept for them. */
  claimed = false;

  constructor(number: number, line: StreamLine, settled: () => void) { this.number = number; this.#line = line; this.#settled = settled; }

  get unread(): number { return this.#unread; }
  get hasOtherEnd(): boolean { return this.#otherEnd; }
  /** Nothing more can happen to it that the other side has to be told. */
  get isOver(): boolean { return this.#broken !== undefined || (this.#otherEnd && (this.#ownEnd || !this.#written)); }

  #changed(): void { for (const wake of this.#wake.splice(0)) wake(); if (this.isOver) this.#settled(); }
  #change(): Promise<void> { return new Promise((resolve) => { this.#wake.push(resolve); }); }

  write(bytes: Uint8Array): Promise<void> {
    this.#written = true;
    const work = this.#writing.then(async () => {
      for (let start = 0; start < bytes.length;) {
        if (this.#broken) throw this.#broken;
        if (this.#ownEnd) throw new Error("This stream has ended.");
        if (this.#credit === 0) { await this.#change(); continue; }
        const piece = bytes.subarray(start, start + Math.min(this.#credit, largestPiece));
        this.#credit -= piece.length;
        start += piece.length;
        this.#line.sendData(this.number, piece);
      }
    });
    this.#writing = work.catch(() => undefined);
    return work;
  }
  end(problem?: string): void {
    // Whoever has written everything can still want nothing more of what comes.
    const isDone = () => this.#broken !== undefined || (this.#ownEnd && (problem === undefined || this.#otherEnd));
    if (isDone()) return;
    const say = () => {
      if (isDone()) return;
      this.#ownEnd = true;
      this.#line.send({ type: "end", stream: this.number, ...(problem !== undefined && { problem: problem.slice(0, 400) }) });
      if (problem !== undefined) this.break(new Error(problem)); else this.#changed();
    };
    // What was written before still goes first, unless it does not matter any more.
    if (problem === undefined) void this.#writing.then(say); else say();
  }
  async *read(): AsyncGenerator<Uint8Array, void, undefined> {
    let complete = false;
    try {
      for (;;) {
        const chunk = this.#chunks.shift();
        if (chunk) {
          this.#unread -= chunk.length;
          this.#taken += chunk.length;
          // Told in larger amounts, so that many small pieces do not each cause a message.
          if (!this.#otherEnd && !this.#broken && this.#taken >= streamWindow / 4) {
            this.#line.send({ type: "credit", stream: this.number, bytes: this.#taken });
            this.#taken = 0;
          }
          yield chunk;
        } else if (this.#broken) throw this.#broken;
        else if (this.#otherEnd) { complete = true; return; }
        else await this.#change();
      }
    } finally {
      this.#chunks = [];
      this.#unread = 0;
      if (!complete && !this.#otherEnd) this.end("Not needed any more.");
    }
  }

  /** From here on: what the computer says. False when it sent more than it may. */
  arrived(bytes: Uint8Array): boolean {
    if (this.#broken || this.#otherEnd) return true;
    if (this.#unread + this.#taken + bytes.length > streamWindow) return false;
    if (bytes.length === 0) return true;
    this.#chunks.push(bytes);
    this.#unread += bytes.length;
    this.#changed();
    return true;
  }
  credited(bytes: number): void { this.#credit = Math.min(streamWindow, this.#credit + bytes); this.#changed(); }
  otherEnded(problem: string | undefined): void {
    this.#otherEnd = true;
    if (problem !== undefined) this.break(new Error(problem || "The computer broke this off.")); else this.#changed();
  }
  break(error: Error): void {
    this.#broken ??= error;
    this.#changed();
  }
}

/** The streams of one connection. The server opens the even ones and the computer the odd ones. */
export class Streams {
  readonly #line: StreamLine;
  readonly #open = new Map<number, Stream>();
  /** Those of the computer that were given up here, until it says that they have ended. */
  readonly #left = new Set<number>();
  #next = 2;
  #lost: Error | undefined;
  constructor(line: StreamLine) { this.#line = line; }

  #add(number: number): Stream {
    const stream: Stream = new Stream(number, this.#line, () => {
      if (!stream.claimed || this.#open.get(number) !== stream) return;
      this.#open.delete(number);
      if (number % 2 === 1 && !stream.hasOtherEnd) this.#left.add(number);
    });
    if (this.#lost) stream.break(this.#lost); else this.#open.set(number, stream);
    return stream;
  }
  /** A new one, to send something to the computer. */
  open(): HolderStream {
    const stream = this.#add(this.#next);
    this.#next += 2;
    stream.claimed = true;
    return stream;
  }
  /** One that the computer opened and named in a result. */
  at(number: number): HolderStream {
    const stream = this.#open.get(number) ?? this.#add(number);
    stream.claimed = true;
    if (stream.isOver) this.#open.delete(number);
    return stream;
  }
  /** Nobody will read these. */
  leave(numbers: readonly number[]): void {
    for (const number of numbers) {
      const stream = this.#open.get(number);
      if (!stream?.isOver) { this.#left.add(number); this.#line.send({ type: "end", stream: number, problem: "Not needed any more." }); }
      this.#open.delete(number);
    }
  }

  /** The three below give a reason when the computer did not keep to the rules, and the connection is over then. */
  data(number: number, bytes: Uint8Array): string | undefined {
    let stream = this.#open.get(number);
    if (!stream) {
      // Of one that has ended here something can still be on its way.
      if (number % 2 === 0 || this.#left.has(number)) return undefined;
      if (this.#open.size >= mostStreams) return "It opened too many streams.";
      stream = this.#add(number);
    }
    if (!stream.arrived(bytes)) return "It sent more than there was room for.";
    let unread = 0;
    for (const each of this.#open.values()) unread += each.unread;
    return unread > mostUnread ? "It sent more than was read." : undefined;
  }
  credit(number: number, bytes: number): void { this.#open.get(number)?.credited(bytes); }
  ended(number: number, problem: string | undefined): string | undefined {
    if (this.#left.delete(number)) return undefined;
    let stream = this.#open.get(number);
    if (!stream) {
      if (number % 2 === 0) return undefined;
      if (this.#open.size >= mostStreams) return "It opened too many streams.";
      stream = this.#add(number);
    }
    stream.otherEnded(problem);
    return undefined;
  }
  close(error: Error): void {
    this.#lost = error;
    for (const stream of [...this.#open.values()]) stream.break(error);
    this.#open.clear();
  }
}

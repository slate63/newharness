import { type Channel, ChannelError } from "@newharness/protocol/holder-channel";

/** What may be on its way in one stream before the other side says that it has used some. */
export const windowSize = 256 * 1024;
const largestPiece = 64 * 1024;
const mostUnasked = 100;

type Outgoing = { credit: number; stopped: string | undefined; wake: (() => void) | undefined; tell: (() => void) | undefined };
type Incoming = { pieces: Uint8Array[]; waiting: number; used: number; over: boolean; problem: string | undefined; asked: boolean; wake: (() => void) | undefined };

/**
 * Large contents of one connection. The holder's own streams have odd numbers and the server's even ones. A stream can go both ways, and each
 * direction ends by itself. When the connection ends, so do all of them.
 */
export class Streams {
  readonly #channel: Pick<Channel, "send" | "sendData">;
  #next = 1;
  #closed: string | undefined;
  readonly #out = new Map<number, Outgoing>();
  readonly #in = new Map<number, Incoming>();
  /** Numbers whose incoming side has ended. */
  readonly #over = new Set<number>();
  constructor(channel: Pick<Channel, "send" | "sendData">) { this.#channel = channel; }

  /** The number of a new stream, for a message that names it. */
  open(): number { const stream = this.#next; this.#next += 2; return stream; }

  /**
   * Sends all that the source gives, as fast as the other side uses it, and then the end. Never throws: a source that fails ends the stream with its reason.
   * `stopped` is told when the other side wants nothing more, or the connection is gone, for a source that may be silent for long.
   */
  async send(stream: number, source: AsyncIterable<Uint8Array>, { window = windowSize, stopped }: { window?: number; stopped?: () => void } = {}): Promise<void> {
    if (this.#closed) { stopped?.(); return; }
    const out: Outgoing = { credit: window, stopped: undefined, wake: undefined, tell: stopped };
    this.#out.set(stream, out);
    let problem: string | undefined;
    try {
      for await (const chunk of source) {
        for (let at = 0; at < chunk.length && !out.stopped;) {
          if (out.credit <= 0) { await new Promise<void>((done) => { out.wake = done; }); continue; }
          const piece = chunk.subarray(at, at + Math.min(out.credit, largestPiece));
          this.#channel.sendData(stream, piece);
          out.credit -= piece.length;
          at += piece.length;
        }
        if (out.stopped) break;
      }
    } catch (error) { problem = (error instanceof Error ? error.message : String(error)).slice(0, 400); }
    this.#out.delete(stream);
    if (!this.#closed && !out.stopped) this.#channel.send({ type: "end", stream, ...(problem === undefined ? {} : { problem }) });
  }

  /** What the other side sends on this stream. For a stream of its own the data may have come before; for one of ours this is asked before the stream is named. Fails when the stream ends with a problem or the connection ends. */
  async *receive(stream: number): AsyncGenerator<Uint8Array> {
    const incoming = this.#incoming(stream, true);
    if (!incoming || incoming.asked) throw new Error("That stream is over.");
    incoming.asked = true;
    try {
      for (;;) {
        const piece = incoming.pieces.shift();
        if (piece) {
          yield piece;
          incoming.waiting -= piece.length;
          incoming.used += piece.length;
          // Said in larger steps, so that small pieces do not each cost a message.
          if (!incoming.over && !this.#closed && (incoming.used >= windowSize / 4 || !incoming.pieces.length)) {
            this.#channel.send({ type: "credit", stream, bytes: incoming.used });
            incoming.used = 0;
          }
        } else if (incoming.over || this.#closed) {
          const problem = incoming.over ? incoming.problem : this.#closed;
          if (problem !== undefined) throw new Error(problem);
          return;
        } else await new Promise<void>((done) => { incoming.wake = done; });
      }
    } finally {
      this.#in.delete(stream);
      this.#over.add(stream);
      if (!incoming.over && !this.#closed) this.#channel.send({ type: "end", stream, problem: "Nobody reads this any more." });
    }
  }

  #incoming(stream: number, asked = false): Incoming | undefined {
    const known = this.#in.get(stream);
    if (known) return known;
    if (this.#over.has(stream) || this.#closed) return undefined;
    if (stream % 2 === 1 && !asked) {
      if (stream >= this.#next) throw new ChannelError("A stream was used that nobody opened.");
      return undefined;
    }
    if ([...this.#in.values()].filter(({ asked }) => !asked).length >= mostUnasked) throw new ChannelError("Too many streams were opened.");
    const made: Incoming = { pieces: [], waiting: 0, used: 0, over: false, problem: undefined, asked: false, wake: undefined };
    this.#in.set(stream, made);
    return made;
  }

  /** Data that came. Throws when the other side sends more than it may, and the connection is over then. */
  data(stream: number, bytes: Uint8Array): void {
    const incoming = this.#incoming(stream);
    if (!incoming) return;
    if (incoming.over) throw new ChannelError("Data came after the end of a stream.");
    incoming.waiting += bytes.length;
    if (incoming.waiting + incoming.used > windowSize) throw new ChannelError("More came in a stream than was asked for.");
    if (bytes.length) incoming.pieces.push(bytes);
    incoming.wake?.();
  }
  credit(stream: number, bytes: number): void {
    const out = this.#out.get(stream);
    if (!out) return;
    out.credit += bytes;
    if (out.credit > windowSize) throw new ChannelError("More of a stream was used than was sent.");
    out.wake?.();
  }
  /** Without a problem only the other side's direction ends; with one it wants nothing more either. */
  end(stream: number, problem?: string): void {
    const out = this.#out.get(stream);
    if (out && problem !== undefined) { out.stopped = problem; out.wake?.(); out.tell?.(); }
    const incoming = this.#incoming(stream);
    if (!incoming) return;
    incoming.over = true;
    incoming.problem = problem;
    incoming.wake?.();
  }
  /** The connection has ended. */
  close(): void {
    this.#closed ??= "The connection to the server was lost.";
    for (const out of this.#out.values()) { out.stopped = this.#closed; out.wake?.(); out.tell?.(); }
    for (const incoming of this.#in.values()) incoming.wake?.();
  }
}

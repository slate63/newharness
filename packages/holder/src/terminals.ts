import type { Duplex } from "node:stream";
import type { HolderCall } from "@newharness/protocol/holder";
import { type TerminalFrame, TerminalFrames, Unheard, writeTerminalFrame } from "@newharness/protocol/holder-terminal";
import { type CommandPlace, type Commands, keyOf, Problem } from "./commands.ts";
import type { Streams } from "./streams.ts";

type Source = Awaited<ReturnType<NonNullable<ReturnType<Commands["placeFor"]>["openTerminal"]>>>;
/** One stream to the server. `isLive` once the server has said how much it has. */
type Line = { tell: (frame: TerminalFrame) => void; close: () => void; isLive: boolean };
type Held = {
  folderId: string; source: Source; line?: Line | undefined; wasSeen: boolean;
  /** What it printed, until the server has it. */
  printed: Unheard; waits: boolean;
  /** How much was typed, and how much of that the server knows of. */
  typed: number; told: number;
  busy: boolean; ended?: { code: number | null; why: string }; over: Promise<void>;
  alone?: NodeJS.Timeout | undefined;
};

/** The server holds the limits of each person. These are only for one that does not. */
const mostEach = 8;
const mostInAll = 24;
/** How long a terminal goes on without the server. That gives up after 30 seconds. */
const aloneFor = 40_000;
/** With more than this that the server does not have, the program waits. */
const mostPrinted = 512 * 1024;
const toldEvery = 32 * 1024;

/** Pieces for a stream, given as they come. */
class Queue implements AsyncIterable<Uint8Array> {
  #pieces: Uint8Array[] = [];
  #isOver = false;
  #wake: (() => void) | undefined;
  push(piece: Uint8Array): void { if (!this.#isOver) { this.#pieces.push(piece); this.#wake?.(); } }
  end(): void { this.#isOver = true; this.#wake?.(); }
  async *[Symbol.asyncIterator](): AsyncGenerator<Uint8Array> {
    for (;;) {
      const piece = this.#pieces.shift();
      if (piece) yield piece;
      else if (this.#isOver) return;
      else await new Promise<void>((done) => { this.#wake = done; });
    }
  }
}

/**
 * The terminals that the server opened here for people. Each belongs to one person and one folder. It outlives a short break of the connection: what the
 * server did not get by then is sent again, and nothing is sent twice.
 */
export class Terminals {
  readonly #commands: Commands;
  readonly #held = new Map<string, Held>();
  constructor(commands: Commands) { this.#commands = commands; }

  #name({ ownerId, folderId }: Pick<CommandPlace, "ownerId" | "folderId">, id: string): string { return keyOf(ownerId, folderId, id); }
  has(place: CommandPlace, id: string): boolean { return this.#held.has(this.#name(place, id)); }

  async open(place: CommandPlace, { id, hosts, cols, rows }: Extract<HolderCall, { do: "terminal.open" }>, signal: AbortSignal): Promise<void> {
    if (place.conversationId !== null) throw new Problem("invalid", "A terminal belongs to no conversation.");
    if (this.#held.size >= mostInAll || [...this.#held.values()].filter(({ folderId }) => folderId === place.folderId).length >= mostEach) throw new Problem("refused", "Too many terminals are open on this computer.");
    const name = this.#name(place, id), key = keyOf("terminal", name);
    const engine = this.#commands.placeFor(place, key, hosts);
    if (!engine.openTerminal) throw new Problem("unavailable", "There is no terminal on this computer.");
    let source: Source;
    try { source = await engine.openTerminal(id, cols, rows); } catch (error) { await this.#commands.leavePlace(key); throw error; }
    const { promise: over, resolve: isOver } = Promise.withResolvers<void>();
    const held: Held = { folderId: place.folderId, source, wasSeen: false, printed: new Unheard(), waits: false, typed: 0, told: 0, busy: false, over };
    this.#held.set(name, held);
    source.onData((bytes) => {
      held.printed.add(bytes);
      if (held.line?.isLive) held.line.tell({ kind: "data", bytes });
      if (!held.waits && held.printed.size > mostPrinted) { held.waits = true; source.pause(); }
    });
    source.onBusy((busy) => { held.busy = busy; held.line?.tell({ kind: "busy", busy }); });
    source.onEnd((code, why) => {
      held.ended = { code, why };
      held.busy = false;
      if (held.line?.isLive) this.#sayEnded(held, held.line);
      void this.#commands.leavePlace(key).catch(() => undefined).finally(isOver);
    });
    this.#leftAlone(name, held);
    if (signal.aborted) await this.#end(name, held);
  }
  #sayEnded({ ended }: Held, line: Line): void {
    if (!ended) return;
    if (ended.code !== null) line.tell({ kind: "code", code: ended.code });
    line.tell({ kind: "over", why: ended.why });
  }

  /** From now on the server hears and types on this stream, which one of its calls gave it. False when there is no such terminal. */
  attach(place: CommandPlace, id: string, streams: Streams, stream: number): boolean {
    const name = this.#name(place, id);
    const held = this.#held.get(name);
    if (!held) return false;
    held.line?.close();
    clearTimeout(held.alone);
    const queue = new Queue();
    const line: Line = { tell: (frame) => queue.push(writeTerminalFrame(frame)), close: () => queue.end(), isLive: false };
    held.line = line;
    line.tell({ kind: "began", isNew: !held.wasSeen });
    line.tell({ kind: "count", count: held.typed });
    line.tell({ kind: "busy", busy: held.busy });
    held.wasSeen = true;
    held.told = held.typed;
    void this.#hear(name, held, line, streams.receive(stream));
    void streams.send(stream, queue);
    return true;
  }
  async #hear(name: string, held: Held, line: Line, incoming: AsyncIterable<Uint8Array>): Promise<void> {
    const frames = new TerminalFrames("runner");
    try {
      for await (const piece of incoming) {
        for (const frame of frames.read(piece)) {
          if (held.line !== line) return;
          this.#take(name, held, line, frame);
        }
      }
    } catch { /* The connection is gone, or the server ended the stream. It asks for another one if it still wants the terminal. */ } finally {
      line.close();
      if (held.line === line) { held.line = undefined; this.#leftAlone(name, held); }
    }
  }
  #take(name: string, held: Held, line: Line, frame: TerminalFrame): void {
    const { source, printed } = held;
    switch (frame.kind) {
      case "count":
        // The server has more than this one ever printed, so it speaks of one from before this computer was started again. Nobody will want this one.
        try { printed.heard(frame.count); } catch { void this.#end(name, held); return; }
        if (!line.isLive) {
          line.isLive = true;
          for (const bytes of printed.rest()) line.tell({ kind: "data", bytes });
          this.#sayEnded(held, line);
        }
        if (held.waits && printed.size < mostPrinted / 2) { held.waits = false; source.resume(); }
        return;
      case "data":
        held.typed += frame.bytes.length;
        source.write(frame.bytes);
        if (held.typed - held.told >= toldEvery) { held.told = held.typed; line.tell({ kind: "count", count: held.typed }); }
        return;
      case "size": if (frame.cols && frame.rows) source.resize(frame.cols, frame.rows); return;
      case "end": if (held.ended) this.#held.delete(name); else source.end(); return;
    }
  }
  #leftAlone(name: string, held: Held): void {
    clearTimeout(held.alone);
    if (this.#held.get(name) === held) held.alone = setTimeout(() => void this.#end(name, held), aloneFor);
  }

  /** A connection to a port that a program in this terminal opened. */
  async openPort(place: CommandPlace, id: string, port: number): Promise<Duplex | undefined> {
    const held = place.conversationId === null ? this.#held.get(this.#name(place, id)) : undefined;
    return held && !held.ended ? held.source.openPort?.(port) : undefined;
  }

  async #end(name: string, held: Held): Promise<void> {
    if (this.#held.get(name) === held) this.#held.delete(name);
    clearTimeout(held.alone);
    held.source.end();
    await held.over;
    held.line?.close();
  }
  /** Ends those of a folder, whose files are about to go, or all of them. */
  async end(folderId?: string): Promise<void> {
    await Promise.all([...this.#held].filter(([, held]) => folderId === undefined || held.folderId === folderId).map(([name, held]) => this.#end(name, held)));
  }
}

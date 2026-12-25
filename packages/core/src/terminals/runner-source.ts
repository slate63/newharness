import type { Duplex } from "node:stream";
import type { HolderResult } from "@newharness/protocol/holder";
import { type TerminalFrame, TerminalFrames, Unheard, writeTerminalFrame } from "@newharness/protocol/holder-terminal";
import { HolderError } from "../devices/calls.ts";
import type { LinkedDevice } from "../devices/devices.ts";
import { openRunnerPort } from "../devices/ports.ts";
import type { HolderStream } from "../devices/streams.ts";
import { UserError } from "../errors.ts";
import { modelName } from "../files/made.ts";
import { movedAway, type RunnerCopy, type Screen } from "../workspace/engines/runner-copy.ts";
import { isOpenable, type PortWatch, watchPorts } from "../workspace/ports.ts";
import { Told } from "../workspace/terminal-source.ts";
import type { TerminalSource } from "./terminals.ts";

/** How often what a terminal changed is taken while a program goes on in it. */
const roundEvery = 30_000;
/** After a line was entered. A program that is over sooner than this is never seen to run. */
const lineTakes = 2000;
/** For the last words of a terminal, and once more for what it changed last. */
const closeWithin = 5000;
/** What was typed and has not arrived there. More than this is dropped. */
const mostTyped = 4 * 1024 * 1024;
const toldEvery = 32 * 1024;
/** New streams within a minute. An honest computer never needs so many. */
const mostAgain = 20;
/** How long a command that runs there is waited for before a terminal opens. */
const quietWithin = 15_000;
const longestWhy = 300;

export type RunnerTerminalParts = {
  userId: string; workspaceId: string; copy: RunnerCopy; hosts: () => string[];
  /** The computer, for as long as this person may use it. */
  device: () => LinkedDevice | undefined;
  /** Whether programs here have a way in at all. */
  hasDoors: () => boolean;
  /** Told of a port that a program in it opened. */
  found: (port: number) => void;
};

const pause = (ms: number) => new Promise<void>((done) => { setTimeout(done, ms).unref(); });
const lost = (name: string): string => `The connection to ${name} was lost, so this terminal ended.`;

/**
 * A terminal of a person on another computer, in the copy of the workspace there. It outlives a short break of the connection: each side says how much it
 * has, and only the rest is sent again. What the computer sends is not believed: it is drawn as output and nothing more, and files come only through the
 * rounds of the copy, with all their checks.
 */
class RunnerTerminal implements TerminalSource, Screen {
  readonly #parts: RunnerTerminalParts;
  readonly #id: string;
  readonly #name: string;
  #size: { cols: number; rows: number };
  readonly #data = new Told<[Uint8Array]>();
  readonly #busy = new Told<[boolean]>();
  readonly #end = new Told<[number | null, string]>();
  /** Calls that this terminal still waits for end with it. */
  readonly #stop = new AbortController();
  readonly #over = Promise.withResolvers<void>();
  readonly #typed = new Unheard();
  #watch: PortWatch | undefined;
  #clock: NodeJS.Timeout | undefined;
  #entered: NodeJS.Timeout | undefined;
  /** The number of the call that opened it. */
  #n = 0;
  #line: { tell: (frame: TerminalFrame) => void; isLive: boolean } | undefined;
  #got = 0;
  #told = 0;
  #isBusy = false;
  #code: number | null = null;
  #waits: { until: Promise<void>; go: () => void } | undefined;
  #round: "none" | "goes" | "again" = "none";
  #problem = "";
  /** Set once somebody here wants it to end. */
  #endWhy: string | undefined;
  #isOver = false;

  constructor(parts: RunnerTerminalParts, id: string, name: string, size: { cols: number; rows: number }) { this.#parts = parts; this.#id = id; this.#name = name; this.#size = size; }

  async begin(): Promise<void> {
    const { copy, hasDoors, found } = this.#parts;
    const stream = await this.#attach();
    copy.background++;
    copy.screens.add(this);
    // Only ports that were printed here are tried, as for any terminal.
    if (hasDoors()) this.#watch = watchPorts(async (port) => { const socket = await this.openPort(port); socket?.destroy(); return socket !== undefined; }, found, []);
    this.#clock = setInterval(() => this.#goRound(), roundEvery).unref();
    void this.#follow(stream).catch((error: unknown) => this.#finish(null, `This terminal ended: ${error instanceof Error ? error.message : String(error)}`, true));
  }

  /** The first time this opens the terminal, and after a lost connection it gives a new stream to the same one. */
  async #attach(): Promise<HolderStream> {
    const device = this.#parts.device();
    if (!device) throw new HolderError("unavailable", "it cannot be used any more");
    let stream: HolderStream | undefined;
    await device.call(this.#parts.workspaceId, this.#parts.userId, { do: "terminal.open", id: this.#id, hosts: this.#parts.hosts(), ...this.#size }, {
      mode: "auto-run", conversationId: null, signal: this.#stop.signal,
      onAnswer: async (answer, { n, late }) => {
        // A terminal that nobody hears ends there by itself.
        if (late) return "again";
        if (answer && "value" in answer) { stream = device.streamAt((answer.value as HolderResult<"terminal.open">).stream); this.#n = n; }
        return "done";
      },
    });
    if (!stream) throw new HolderError("interrupted", "no answer came");
    return stream;
  }
  async #follow(first: HolderStream): Promise<void> {
    const again: number[] = [];
    for (let stream: HolderStream | undefined = first, isFirst = true; stream; isFirst = false) {
      await this.#hear(stream, isFirst);
      if (this.#isOver) return;
      again.push(Date.now());
      if (again.filter((at) => at > Date.now() - 60_000).length > mostAgain) break;
      stream = await this.#again();
    }
    await this.#finish(null, lost(this.#name), true);
  }
  /** Undefined once the computer counts as away, or does not have the terminal any more. */
  async #again(): Promise<HolderStream | undefined> {
    while (!this.#isOver && this.#parts.device()?.online) {
      try { return await this.#attach(); } catch (error) {
        if (!(error instanceof HolderError) || !["interrupted", "unavailable"].includes(error.problem)) return undefined;
      }
      await pause(500);
    }
    return undefined;
  }

  /** Until this stream is over, whoever ended it. */
  async #hear(stream: HolderStream, isFirst: boolean): Promise<void> {
    const frames = new TerminalFrames("server");
    const line = { tell: (frame: TerminalFrame) => { stream.write(writeTerminalFrame(frame)).catch(() => undefined); }, isLive: false };
    this.#line = line;
    this.#told = this.#got;
    line.tell({ kind: "count", count: this.#got });
    line.tell({ kind: "size", ...this.#size });
    if (this.#endWhy !== undefined) line.tell({ kind: "end" });
    try {
      for await (const piece of stream.read()) {
        await this.#waits?.until;
        for (const frame of frames.read(piece)) {
          if (this.#isOver) return;
          switch (frame.kind) {
            case "began":
              if (!frame.isNew || isFirst) break;
              // The computer was started again meanwhile, and this is not the terminal from before.
              await stream.write(writeTerminalFrame({ kind: "end" }));
              return void await this.#finish(null, lost(this.#name), true);
            case "count":
              this.#typed.heard(frame.count);
              if (line.isLive) break;
              line.isLive = true;
              for (const bytes of this.#typed.rest()) line.tell({ kind: "data", bytes });
              break;
            case "data":
              this.#got += frame.bytes.length;
              this.#data.tell(frame.bytes);
              this.#watch?.heard(Buffer.from(frame.bytes).toString("latin1"));
              if (this.#got - this.#told >= toldEvery) { this.#told = this.#got; line.tell({ kind: "count", count: this.#got }); }
              break;
            case "busy":
              if (frame.busy === this.#isBusy) break;
              this.#isBusy = frame.busy;
              this.#busy.tell(frame.busy);
              // An editor was left, or a program has ended.
              if (!frame.busy) this.#goRound();
              break;
            case "code": this.#code = frame.code; break;
            case "over":
              // So that the computer forgets it at once.
              await stream.write(writeTerminalFrame({ kind: "end" })).catch(() => undefined);
              return void await this.#finish(this.#code, this.#endWhy ?? modelName(frame.why).slice(0, longestWhy), true);
            default: break;
          }
        }
      }
    } catch { /* The connection is gone, or what came was no frame. */ } finally { if (this.#line === line) this.#line = undefined; }
  }

  /** Takes what changed there and brings what changed here. One at a time, and once more when something ended meanwhile. */
  #goRound(): void {
    if (this.#stop.signal.aborted || !this.#parts.device()?.online) return;
    if (this.#round !== "none") { this.#round = "again"; return; }
    this.#round = "goes";
    void this.#parts.copy.round(this.#n, this.#stop.signal).then(() => { this.#problem = ""; }, (error: unknown) => {
      // The next round tries again. The same reason is not told each time.
      if (!(error instanceof UserError) || this.#stop.signal.aborted || this.#problem === error.message || !this.#parts.device()?.online) return;
      this.#problem = error.message;
      this.#say(`[${error.message}]`);
    }).finally(() => {
      const isAgain = this.#round === "again";
      this.#round = "none";
      // The computer says when a program ended, and must not keep this server busy with it.
      if (isAgain) void pause(1000).then(() => this.#goRound());
    });
  }
  #say(line: string): void { this.#data.tell(Buffer.from(`\r\n${line}\r\n`)); }
  /** What the copy has to tell of a round. */
  told(notes: readonly string[]): void { if (!this.#isOver) for (const note of notes) this.#say(note); }

  /** `takes`: what it changed last is taken too, as far as that goes within a few seconds. Otherwise the next command takes it. */
  async #finish(code: number | null, why: string, takes: boolean): Promise<void> {
    if (this.#stop.signal.aborted) return;
    const { copy } = this.#parts;
    clearInterval(this.#clock);
    clearTimeout(this.#entered);
    this.#watch?.end();
    this.#stop.abort(new HolderError("cancelled", "This terminal has ended."));
    if (takes) {
      copy.mustTake();
      if (this.#parts.device()?.online) await Promise.race([copy.take(this.#n).catch(() => undefined), pause(closeWithin)]);
    }
    this.#isOver = true;
    copy.background--;
    copy.screens.delete(this);
    this.#line = undefined;
    this.#end.tell(code, why);
    this.#over.resolve();
  }

  onData(handler: (bytes: Uint8Array) => void): void { this.#data.listen(handler); }
  onBusy(handler: (busy: boolean) => void): void { this.#busy.listen(handler); }
  onEnd(handler: (code: number | null, why: string) => void): void { this.#end.listen(handler); }
  write(bytes: Uint8Array): void {
    if (this.#isOver || this.#typed.size + bytes.length > mostTyped) return;
    this.#typed.add(bytes);
    if (this.#line?.isLive) this.#line.tell({ kind: "data", bytes });
    if (!this.#isBusy && bytes.includes(13)) this.#entered ??= setTimeout(() => { this.#entered = undefined; if (!this.#isBusy) this.#goRound(); }, lineTakes).unref();
  }
  resize(cols: number, rows: number): void { this.#size = { cols, rows }; this.#line?.tell({ kind: "size", cols, rows }); }
  /** What is not read is not said to have come, so the program there waits too. */
  pause(): void { if (this.#waits || this.#endWhy !== undefined) return; const { promise: until, resolve: go } = Promise.withResolvers<void>(); this.#waits = { until, go }; }
  resume(): void { this.#waits?.go(); this.#waits = undefined; }
  end(why = "", takes = true): Promise<void> {
    if (this.#endWhy === undefined) {
      this.#endWhy = why;
      this.resume();
      this.#line?.tell({ kind: "end" });
      if (!takes || !this.#parts.device()?.online) void this.#finish(null, why, takes);
      else void pause(closeWithin).then(() => this.#finish(null, why, true));
    }
    return this.#over.promise;
  }
  async openPort(port: number): Promise<Duplex | undefined> {
    const { workspaceId, userId, hasDoors } = this.#parts;
    const device = this.#parts.device();
    if (this.#isOver || !device || !hasDoors() || !isOpenable(port)) return undefined;
    return openRunnerPort(device, { workspaceId, userId, conversationId: null, handle: this.#id }, port);
  }
}

/** Opens a terminal on another computer, once the copy of the workspace there is as the workspace is now. */
export async function openOnRunner(parts: RunnerTerminalParts, id: string, cols: number, rows: number): Promise<TerminalSource> {
  const device = parts.device();
  const name = device?.name ?? "The computer";
  const away = () => new UserError("unavailable", `${name} is not connected, so there is no terminal now.`);
  if (!device?.online) throw away();
  if (!(await parts.copy.quiet(quietWithin))) throw new UserError("conflict", `A command is running on ${name}. Open the terminal when it is done.`);
  const terminal = new RunnerTerminal(parts, id, name, { cols, rows });
  try {
    await parts.copy.ready(null, new AbortController().signal);
    if (!parts.copy.isLeft) await terminal.begin();
  } catch (error) { throw parts.device()?.online ? error : away(); }
  // Another place was chosen while it opened, or the computer is not open to this person any more.
  if (parts.copy.isLeft) { void terminal.end(movedAway, false); throw new UserError("conflict", movedAway); }
  return terminal;
}

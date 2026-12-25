import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Duplex } from "node:stream";
import type { CommandStatus } from "@newharness/protocol";
import type { HolderResult } from "@newharness/protocol/holder";
import { HolderError } from "../../devices/calls.ts";
import { devicesOf, type LinkedDevice } from "../../devices/devices.ts";
import { openRunnerPort } from "../../devices/ports.ts";
import { UserError } from "../../errors.ts";
import { modelName } from "../../files/made.ts";
import type { Services } from "../../server/services.ts";
import { now } from "../../storage/ids.ts";
import { openOnRunner } from "../../terminals/runner-source.ts";
import type { TerminalSource } from "../../terminals/terminals.ts";
import type { UserSpace } from "../../users/space.ts";
import { isOpenable, type PortWatch, watchPorts } from "../ports.ts";
import type { CommandResult } from "../workspace.ts";
import { countElsewhere } from "./at-work.ts";
import { type BackgroundState, type CommandEngine, type CommandOptions, type CommandsOf, type EnginePlace, type EngineSource, type StoppedBy } from "./engine.ts";
import { copiesOf, type RunnerCopy, words } from "./runner-copy.ts";
import { authorOf } from "./sandbox.ts";

const mostHosts = 50;
const mostBackground = 5;
const mostOutput = 8 * 1024 * 1024;
/** What a computer gives of the output of a command in the background: the end of it. */
const mostLast = 200_000;
const firstLooks = 5;
const closeWithin = 5000;
const stopWithin = 30_000;

const lost = (name: string) => `[The connection to ${name} was lost while this ran, so its result is unknown. Check before running it again.]`;
/** What a command came to that nobody waited for any more. */
function lateNews(name: string, answer: { value: unknown } | { error: unknown }): string {
  if ("error" in answer) return `[The command from before was ended on ${name}. What it had changed was taken.]`;
  const { exitCode, timedOut } = answer.value as HolderResult<"run">;
  return timedOut || exitCode === null ? `[The command from before was ended on ${name}. What it had changed was taken.]` : `[The command from before has ended on ${name} with exit code ${exitCode}. Its changes were taken.]`;
}

type Background = Omit<BackgroundState, "handle"> & { remote: string; polls: number; wake: () => void; woken: Promise<void>; over: Promise<void>; done: () => void; closed: boolean; watch?: PortWatch };

/** Carries out the commands of one conversation on another computer that the person chose for the workspace, on a copy of it. It never does anything else instead. */
class RunnerEngine implements CommandEngine {
  readonly longestMs = 120_000;
  readonly #s: Services;
  readonly #place: EnginePlace;
  readonly #workspaceId: string;
  readonly #deviceId: string;
  readonly #status: () => CommandStatus;
  readonly #background = new Map<string, Background>();
  #next = 1;
  /** Told at the start of the next result. */
  #news: string[] = [];

  constructor(s: Services, place: EnginePlace & { workspaceId: string }, deviceId: string, status: () => CommandStatus) {
    this.#s = s;
    this.#place = place;
    this.#workspaceId = place.workspaceId;
    this.#deviceId = deviceId;
    this.#status = status;
  }
  status(): CommandStatus { return this.#status(); }
  /** Asked for each time, because a copy that was cleared is followed by another one. */
  get #copy(): RunnerCopy { return copiesOf(this.#s).of(this.#s.spaces.get(this.#place.userId), this.#workspaceId, this.#deviceId); }
  #device(): LinkedDevice { return this.#copy.device(); }
  #call = { mode: "auto-run" } as const;
  #hosts(network: false | undefined): { hosts: string[]; network?: false } { return network === false ? { hosts: [], network } : { hosts: this.#place.hosts().slice(0, mostHosts) }; }

  async run(command: string, options: CommandOptions): Promise<CommandResult> {
    const { userId, conversationId, files } = this.#place;
    const { signal, onOutput } = options;
    // The protocol has no word for it, and a command that starts somewhere else than it was told to does harm.
    if (options.folder !== undefined && options.folder !== "/workspace") throw new UserError("invalid", "On another computer a command starts in the workspace folder only.");
    const release = countElsewhere(this.#workspaceId);
    try {
      this.#news.push(...await this.#copy.ready(conversationId, signal));
      const device = this.#device();
      const { name } = device;
      signal.throwIfAborted();
      const isOver = this.#copy.expect();
      let output = "", notes: string[] = [];
      try {
        const { exitCode, timedOut } = await device.call(this.#workspaceId, userId, {
          do: "run", command, environment: { ...authorOf(this.#place), ...options.environment }, timeoutMs: options.timeoutMs ?? this.longestMs, files: files === null ? null : [...files], ...this.#hosts(options.network),
        }, {
          ...this.#call, conversationId, signal, ...(onOutput ? { onOutput } : {}),
          // The computer keeps the result until what the command changed is here too.
          onAnswer: async (answer, { n, late }) => {
            if (!answer) { isOver(); return "done"; }
            if (!late && "value" in answer) output = await this.#outputOf(device, answer.value as HolderResult<"run">);
            notes = await this.#take(n, name);
            if (late) this.#news.push(lateNews(name, answer), ...notes);
            isOver();
            return "done";
          },
        });
        if (options.quiet) { this.#news.push(...notes); return { exitCode, timedOut, stopped: false, output }; }
        const news = this.#news.splice(0);
        return { exitCode, timedOut, stopped: false, output: [...news, notes.length ? output.trimEnd() : output, ...notes].filter(Boolean).join("\n") };
      } catch (error) {
        const isUnknown = error instanceof HolderError && error.problem === "interrupted";
        // In both cases the answer is still to come, and what it brings is told with the next command.
        if (signal.aborted) return { exitCode: null, output: "", timedOut: false, stopped: true };
        if (isUnknown && !notes.length) throw new UserError("unavailable", lost(name));
        isOver();
        this.#news.push(...notes);
        throw inWords(error, device);
      }
    } finally { release(); }
  }
  /** What cannot be taken now is not lost: it is asked for again before the next command. */
  async #take(n: number, name: string): Promise<string[]> {
    try { return await this.#copy.take(n); } catch (error) {
      if (!(error instanceof UserError)) throw error;
      return [`[What was changed on ${name} is not here yet: ${modelName(error.message)}]`];
    }
  }
  async #outputOf(device: LinkedDevice, { output, stream }: HolderResult<"run">): Promise<string> {
    if (stream === null) return output;
    const parts: Uint8Array[] = [];
    let bytes = 0;
    try {
      for await (const part of device.streamAt(stream).read()) {
        parts.push(part);
        bytes += part.length;
        if (bytes > mostOutput) break;
      }
    } catch { return `${output}\n[The rest of the output did not arrive.]`; }
    return Buffer.concat(parts).toString("utf8", 0, mostOutput) + (bytes > mostOutput ? "\n[Output stopped being recorded after 8 MB]" : "");
  }

  async runInBackground(command: string): Promise<{ handle: string; outputPath: string }> {
    const { userId, conversationId, spillFolder } = this.#place;
    if ([...this.#background.values()].filter(({ running }) => running).length >= mostBackground) throw new UserError("refused", "Five background commands are already running. Stop one first.");
    // Nobody can stop a start, so it is waited for as long as it takes.
    this.#news.push(...await this.#copy.ready(conversationId, new AbortController().signal));
    const device = this.#device();
    const { name } = device;
    let remote: string;
    try {
      ({ handle: remote } = await device.call(this.#workspaceId, userId, { do: "start", command, ...this.#hosts(undefined) }, {
        ...this.#call, conversationId,
        onAnswer: async (answer, { late }) => {
          // The model was told that nobody knows whether it runs, so it must not go on unseen.
          if (late && answer && "value" in answer) { this.#copy.mustTake(); void this.#stopRemote((answer.value as HolderResult<"start">).handle).catch(() => undefined); }
          return "done";
        },
      }));
    } catch (error) { throw error instanceof HolderError && error.problem === "interrupted" ? new UserError("unavailable", lost(name)) : inWords(error, device); }
    const handle = `bg${this.#next++}`;
    const outputPath = `/spill/${handle}.txt`;
    mkdirSync(spillFolder, { recursive: true });
    writeFileSync(join(spillFolder, `${handle}.txt`), "");
    const { promise: over, resolve: done } = Promise.withResolvers<void>();
    const { promise: woken, resolve: wake } = Promise.withResolvers<void>();
    const entry: Background = { command, remote, outputPath, exitCode: null, running: true, startedAt: now(), endedAt: null, polls: 0, over, done, woken, wake, closed: false };
    this.#background.set(handle, entry);
    const copy = this.#copy;
    copy.background++;
    if (this.#place.doors?.()) entry.watch = watchPorts(async (port) => { const socket = await this.openPort(handle, port); socket?.destroy(); return socket !== undefined; }, (port) => this.#place.port?.(handle, port));
    const release = countElsewhere(this.#workspaceId);
    // Heard only while it runs, so that an engine that is opened and never used leaves nothing behind.
    const stopListening = devicesOf(this.#s).onEnded((deviceId, folderId, ended) => { if (deviceId === this.#deviceId && folderId === this.#workspaceId && ended === remote) wake(); });
    void this.#follow(handle, entry).catch((error: unknown) => { this.#s.config.log(`A background command on another computer: ${String(error)}`); }).finally(() => {
      stopListening();
      entry.watch?.end();
      copy.background--;
      release();
      entry.endedAt ??= now();
      entry.running = false;
      done();
      this.#place.ended?.();
      if (conversationId !== null) this.#s.bus.toOpen(userId, conversationId, { type: "changes.changed", conversationId });
    });
    return { handle, outputPath };
  }
  /** Brings what it prints to where `read` finds it, until it has ended, and then what it changed. */
  async #follow(handle: string, entry: Background): Promise<void> {
    const { userId, spillFolder } = this.#place;
    const file = join(spillFolder, `${handle}.txt`);
    let printed = "", heard = "";
    const write = (text: string) => {
      if (text === printed) return;
      printed = text;
      // Its conversation can have been deleted meanwhile, and its folder with it.
      try { writeFileSync(file, text); } catch { /* Nobody is left to read it. */ }
    };
    for (;;) {
      const isAsked = await Promise.race([entry.woken.then(() => true), pause(entry.polls++ < firstLooks ? 1000 : 5000)]);
      if (entry.closed) { this.#copy.mustTake(); return; }
      const device = devicesOf(this.#s).usable(userId, this.#deviceId);
      if (!device) { this.#copy.mustTake(); return; }
      if (isAsked) await pause(entry.polls > firstLooks ? 1000 : 50);
      if (!device.online) continue;
      let state: HolderResult<"background">[number] | undefined;
      try { [state] = await device.call(this.#workspaceId, userId, { do: "background", handle: entry.remote }, this.#call); } catch (error) {
        // It ended with the program that ran it, or with a connection that was lost for too long.
        if (!(error instanceof HolderError && error.problem === "not-found")) continue;
      }
      if (state?.output !== undefined && state.output !== heard) { heard = state.output; entry.watch?.heard(heard); }
      if (state?.output !== undefined) write((state.output.length >= mostLast ? "[Only the end of the output is kept.]\n" : "") + state.output);
      if (state?.running) continue;
      try {
        const notes = await this.#take(0, device.name);
        if (notes.length) write(`${printed.trimEnd()}\n${notes.join("\n")}\n`);
      } catch (error) { if (error instanceof HolderError) continue; throw error; }
      entry.exitCode = state?.exitCode ?? null;
      return;
    }
  }
  /** Through the door that this command has there. */
  async openPort(handle: string, port: number): Promise<Duplex | undefined> {
    const { userId, conversationId } = this.#place;
    const entry = this.#background.get(handle);
    const device = devicesOf(this.#s).usable(userId, this.#deviceId);
    if (!entry?.running || entry.closed || conversationId === null || !device || !this.#place.doors?.() || !isOpenable(port)) return undefined;
    return openRunnerPort(device, { workspaceId: this.#workspaceId, userId, conversationId, handle: entry.remote }, port);
  }
  async openTerminal(id: string, cols: number, rows: number): Promise<TerminalSource> {
    const { userId, doors, port: found } = this.#place;
    const device = () => devicesOf(this.#s).usable(userId, this.#deviceId);
    // Nobody chooses another place while it opens.
    const release = countElsewhere(this.#workspaceId);
    try {
      return await openOnRunner({ userId, workspaceId: this.#workspaceId, copy: this.#copy, hosts: () => this.#hosts(undefined).hosts, device, hasDoors: () => doors?.() !== undefined, found: (port) => found?.(id, port) }, id, cols, rows);
    } catch (error) { const there = device(); throw there ? inWords(error, there) : error; } finally { release(); }
  }
  async #stopRemote(remote: string): Promise<boolean> { return this.#device().call(this.#workspaceId, this.#place.userId, { do: "stop", handle: remote }, this.#call); }
  async stopBackground(handle: string, by: StoppedBy = "assistant"): Promise<boolean> {
    const entry = this.#background.get(handle);
    if (!entry?.running) return false;
    entry.stoppedBy = by;
    if (!this.#isOnline()) {
      // Otherwise nobody could choose another place for the commands while the computer is away.
      this.#leave(entry);
      await entry.over;
      return true;
    }
    const device = this.#device();
    let isStopped: boolean;
    try { isStopped = await this.#stopRemote(entry.remote); } catch (error) { delete entry.stoppedBy; throw inWords(error, device); }
    if (!isStopped) delete entry.stoppedBy;
    entry.wake();
    // The connection can break before the last of it has come.
    await Promise.race([entry.over, pause(stopWithin)]);
    return isStopped;
  }
  #isOnline(): boolean { return devicesOf(this.#s).usable(this.#place.userId, this.#deviceId)?.online ?? false; }
  /** It is not followed any more. */
  #leave(entry: Background, isStopped = false): void {
    if (!isStopped) this.#copy.stopLater.add(entry.remote);
    entry.closed = true;
    entry.wake();
  }
  background(): BackgroundState[] {
    return [...this.#background].map(([handle, { command, running, exitCode, outputPath, startedAt, endedAt, stoppedBy }]) => ({ handle, command, running, exitCode, outputPath, startedAt, endedAt, ...(stoppedBy ? { stoppedBy } : {}) }));
  }
  /** What runs there is told to stop, as far as the computer can be reached. What it changed until then is taken before the next command. */
  async close(): Promise<void> {
    await Promise.all([...this.#background.values()].filter(({ running }) => running).map(async (entry) => {
      entry.stoppedBy ??= "assistant";
      const isStopped = this.#isOnline() && await Promise.race([this.#stopRemote(entry.remote).catch(() => false), pause(closeWithin)]);
      this.#leave(entry, isStopped);
      await Promise.race([entry.over, pause(closeWithin)]);
    }));
  }
}

const pause = (ms: number) => new Promise<false>((done) => { setTimeout(() => done(false), ms).unref(); });
/** The computer's own words are text from outside. */
function inWords(error: unknown, { name, online }: LinkedDevice): unknown {
  if (!(error instanceof HolderError)) return error;
  return new UserError("unavailable", error.problem === "unavailable" && !online ? words.away(name) : `${name} did not carry this out: ${modelName(error.message)}`);
}

/** The computers that people chose for the commands of a workspace. One that is away stays chosen: nothing moves by itself. */
export function runnerSource(s: Services): EngineSource {
  const chosen = (space: UserSpace, workspaceId: string) => {
    const deviceId = s.workspaceManager.commandsOn(space, workspaceId);
    return deviceId === null ? undefined : devicesOf(s).usable(space.id, deviceId);
  };
  const status = (space: UserSpace | null, of: CommandsOf): CommandStatus | undefined => {
    // A chat never uses another computer.
    const device = space && of?.kind === "agent" && of.workspaceId ? chosen(space, of.workspaceId) : undefined;
    return device && { engine: "runner", reason: "", background: true, network: true, device: { id: device.id, name: device.name, online: device.online } };
  };
  return {
    status,
    open: (place) => {
      const { workspaceId } = place;
      const space = s.spaces.get(place.userId);
      const device = workspaceId === null ? undefined : chosen(space, workspaceId);
      if (workspaceId === null || !device) throw new UserError("unavailable", "The computer for the commands of this workspace is not there any more. Try again.");
      return new RunnerEngine(s, { ...place, workspaceId }, device.id, () => status(space, { kind: "agent", workspaceId }) ?? { engine: "none", reason: "The computer cannot be used any more.", background: false, network: false, device: null });
    },
  };
}

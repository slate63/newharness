import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { CommandStatus } from "@newharness/protocol";
import type { HolderCall, HolderResult } from "@newharness/protocol/holder";
import { hostsClosed } from "../conversation/closed-hosts.ts";
import { devicesOf } from "../devices/devices.ts";
import { UserError } from "../errors.ts";
import type { Services } from "../server/services.ts";
import { now } from "../storage/ids.ts";
import type { UserSpace } from "../users/space.ts";
import { countElsewhere } from "../workspace/engines/at-work.ts";
import type { BackgroundState, CommandEngine, CommandOptions, EnginePlace, StoppedBy } from "../workspace/engines/engine.ts";
import { authorOf } from "../workspace/engines/sandbox.ts";
import type { CommandResult } from "../workspace/workspace.ts";
import { collect, type HeldAbout, type HeldFolders, heldWords } from "./held.ts";

const mostHosts = 50;
const mostBackground = 5;
const mostOutput = 8 * 1024 * 1024;
/** What a computer gives of the output of a command in the background: the end of it. */
const mostLast = 200_000;
const firstLooks = 5;
const closeWithin = 5000;
const stopWithin = 30_000;
const pause = (ms: number) => new Promise<false>((done) => { setTimeout(() => done(false), ms).unref(); });

type Background = Omit<BackgroundState, "handle"> & { remote: string; polls: number; closed: boolean; wake: () => void; woken: Promise<void>; over: Promise<void>; done: () => void };

/**
 * Carries out the commands of one conversation in a folder that lies on a computer of the person: there, in the folder itself, and never here instead.
 * The computer asks its person and confines the command. What the command changed stays where it is.
 */
export class HeldEngine implements CommandEngine {
  readonly #s: Services;
  readonly #held: HeldFolders;
  readonly #space: UserSpace;
  readonly #place: EnginePlace & { workspaceId: string };
  readonly #background = new Map<string, Background>();
  #next = 1;
  constructor(s: Services, held: HeldFolders, space: UserSpace, place: EnginePlace & { workspaceId: string }) { this.#s = s; this.#held = held; this.#space = space; this.#place = place; }

  get longestMs(): number { return this.status().engine === "built-in" ? 300_000 : 120_000; }
  status(): CommandStatus { return this.#held.status(this.#space, { kind: "agent", workspaceId: this.#place.workspaceId }) ?? { engine: "none", reason: heldWords.gone, background: false, network: false, device: null }; }
  #call<Call extends HolderCall>(call: Call, about: Omit<HeldAbout, "conversationId"> = {}): Promise<HolderResult<Call["do"]>> { return this.#held.call(this.#space, this.#place.workspaceId, call, { conversationId: this.#place.conversationId, ...about }); }
  /** Which hosts a command may reach. Of work whose hosts are closed, and of its helpers, none: the computer is told so too, whatever it allows for the folder. */
  #hosts(network: false | undefined): { hosts: string[]; network?: false } {
    const { conversationId } = this.#place;
    const isClosed = network === false || conversationId === null || !this.#space.has(conversationId) || hostsClosed(this.#space, this.#space.conversation(conversationId));
    return isClosed ? { hosts: [], network: false } : { hosts: this.#place.hosts().slice(0, mostHosts) };
  }

  async run(command: string, options: CommandOptions): Promise<CommandResult> {
    const { signal, onOutput } = options;
    // The protocol has no word for it, and a command that starts somewhere else than it was told to does harm.
    if (options.folder !== undefined && options.folder !== "/workspace") throw new UserError("invalid", "On another computer a command starts in the workspace folder only.");
    const release = countElsewhere(this.#place.workspaceId);
    let output = "";
    try {
      const { files } = this.#place;
      const { exitCode, timedOut } = await this.#call({
        do: "run", command, environment: { ...authorOf(this.#place), ...options.environment }, timeoutMs: options.timeoutMs ?? this.longestMs, files: files === null ? null : [...files], ...this.#hosts(options.network),
      }, {
        signal, onOutput,
        onAnswer: async (device, answer, { late }) => {
          if (!answer || "error" in answer) return "done";
          const { output: printed, stream } = answer.value as HolderResult<"run">;
          output = printed;
          if (stream === null) return "done";
          if (late) { device.streamAt(stream).end("Not needed any more."); return "done"; }
          try {
            const { bytes, more } = await collect(device, stream, mostOutput);
            output = bytes.toString("utf8") + (more ? "\n[Output stopped being recorded after 8 MB]" : "");
          } catch { output += "\n[The rest of the output did not arrive.]"; }
          return "done";
        },
      });
      return { exitCode, timedOut, stopped: false, output };
    } catch (error) {
      if (signal.aborted) return { exitCode: null, output: "", timedOut: false, stopped: true };
      throw error;
    } finally { release(); }
  }

  async runInBackground(command: string): Promise<{ handle: string; outputPath: string }> {
    const { conversationId, files, spillFolder, workspaceId } = this.#place;
    if (!this.status().background) throw new UserError("unavailable", `Background commands do not run here. Run it without background; it may take ${this.longestMs / 1000} seconds.`);
    // The computer is not told of a limit on files for these, so one with such a limit is not begun.
    if (files !== null) throw new UserError("refused", "This work may change only some files, and a command in the background cannot be held to that here. Run it without background.");
    if ([...this.#background.values()].filter(({ running }) => running).length >= mostBackground) throw new UserError("refused", "Five background commands are already running. Stop one first.");
    const { handle: remote } = await this.#call({ do: "start", command, ...this.#hosts(undefined) }, {
      onAnswer: async (_device, answer, { late }) => {
        // The model was told that nobody knows whether it runs, so it must not go on unseen.
        if (late && answer && "value" in answer) void this.#call({ do: "stop", handle: (answer.value as HolderResult<"start">).handle }).catch(() => undefined);
        return "done";
      },
    });
    const handle = `bg${this.#next++}`;
    const outputPath = `/spill/${handle}.txt`;
    mkdirSync(spillFolder, { recursive: true });
    writeFileSync(join(spillFolder, `${handle}.txt`), "");
    const { promise: over, resolve: done } = Promise.withResolvers<void>();
    const { promise: woken, resolve: wake } = Promise.withResolvers<void>();
    const entry: Background = { command, remote, outputPath, exitCode: null, running: true, startedAt: now(), endedAt: null, polls: 0, closed: false, over, done, woken, wake };
    this.#background.set(handle, entry);
    const release = countElsewhere(workspaceId);
    const at = this.#held.of(this.#space, workspaceId);
    const stopListening = devicesOf(this.#s).onEnded((deviceId, folderId, ended) => { if (deviceId === at?.deviceId && folderId === at.folderId && ended === remote) wake(); });
    void this.#follow(handle, entry).catch((error: unknown) => { this.#s.config.log(`A background command in a linked folder: ${String(error)}`); }).finally(() => {
      stopListening();
      release();
      entry.endedAt = now();
      entry.running = false;
      done();
      this.#place.ended?.();
      if (conversationId !== null) this.#s.bus.toOpen(this.#space.id, conversationId, { type: "changes.changed", conversationId });
    });
    return { handle, outputPath };
  }
  /** Brings what it prints to where `read` finds it, until it has ended. */
  async #follow(handle: string, entry: Background): Promise<void> {
    const file = join(this.#place.spillFolder, `${handle}.txt`);
    let printed = "";
    for (;;) {
      const isAsked = await Promise.race([entry.woken.then(() => true), pause(entry.polls++ < firstLooks ? 1000 : 5000)]);
      if (entry.closed) return;
      if (isAsked) await pause(entry.polls > firstLooks ? 1000 : 50);
      const { state } = this.#state();
      if (state === "gone") return;
      if (state !== "online") continue;
      let found: HolderResult<"background">[number] | undefined;
      try { found = (await this.#call({ do: "background", handle: entry.remote })).find((each) => each.handle === entry.remote); } catch (error) {
        if (!(error instanceof UserError)) throw error;
        // It ended with the program that ran it. Everything else can pass.
        if (error.code !== "not-found") continue;
      }
      const text = found?.output === undefined ? printed : (found.output.length >= mostLast ? "[Only the end of the output is kept.]\n" : "") + found.output;
      if (text !== printed) {
        printed = text;
        // Its conversation can have been deleted meanwhile, and its folder with it.
        try { writeFileSync(file, text); } catch { /* Nobody is left to read it. */ }
      }
      if (found?.running) continue;
      entry.exitCode = found?.exitCode ?? null;
      return;
    }
  }
  #state(): { state: string } {
    const held = this.#space.has(this.#place.conversationId ?? "") ? this.#held.of(this.#space, this.#place.workspaceId) : undefined;
    return held ? this.#held.where(this.#space, held) : { state: "gone" };
  }
  async stopBackground(handle: string, by: StoppedBy = "assistant"): Promise<boolean> {
    const entry = this.#background.get(handle);
    if (!entry?.running) return false;
    entry.stoppedBy = by;
    let isStopped: boolean;
    try { isStopped = await this.#call({ do: "stop", handle: entry.remote }); } catch (error) { delete entry.stoppedBy; throw error; }
    if (!isStopped) delete entry.stoppedBy;
    entry.wake();
    // The connection can break before the last of it has come.
    await Promise.race([entry.over, pause(stopWithin)]);
    return isStopped;
  }
  background(): BackgroundState[] {
    return [...this.#background].map(([handle, { command, running, exitCode, outputPath, startedAt, endedAt, stoppedBy }]) => ({ handle, command, running, exitCode, outputPath, startedAt, endedAt, ...(stoppedBy ? { stoppedBy } : {}) }));
  }
  /** What runs there is told to stop, as far as the computer can be reached. */
  async close(): Promise<void> {
    await Promise.all([...this.#background.values()].filter(({ running }) => running).map(async (entry) => {
      entry.stoppedBy ??= "assistant";
      if (this.#state().state === "online") await Promise.race([this.#call({ do: "stop", handle: entry.remote }).catch(() => false), pause(closeWithin)]);
      entry.closed = true;
      entry.wake();
      await Promise.race([entry.over, pause(closeWithin)]);
    }));
  }
}

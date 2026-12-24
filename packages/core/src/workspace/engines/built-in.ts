import { mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { availableParallelism, tmpdir, totalmem } from "node:os";
import { join } from "node:path";
import type { CommandStatus } from "@newharness/protocol";
import type { EngineDone, EngineLimits } from "@newharness/protocol/engine";
import { UserError } from "../../errors.ts";
import { FileError } from "../files.ts";
import type { CommandResult } from "../workspace.ts";
import { answerFile } from "./answers.ts";
import { type CommandEngine, type CommandOptions, cannotRun, type EnginePlace, type EngineSource, switchedOff } from "./engine.ts";
import { type EngineConfig, EngineEnded, EngineProcess, type Machine } from "./engine-process.ts";

const longestMs = 300_000;
const longestWait = 60_000;
const megabyte = 1024 * 1024;
const limits: EngineLimits = { timeMs: longestMs, outputBytes: 8 * megabyte, fileBytes: 200 * megabyte, steps: 100_000 };

/** How much one command may use. A small machine gives half. */
function sizes(memory = Math.min(totalmem(), process.constrainedMemory() || Infinity)) {
  const part = memory <= 2048 * megabyte ? 2 : 1;
  return { megabytes: { wasm: 1024 / part, heap: 512 / part }, mostMemory: (1536 * megabyte) / part };
}

type Waiting = { userId: string; go: () => void };
/** Who may have a command interpreted now: few at once, and each person one. The others wait their turn. */
export class Turns {
  readonly #most: number;
  readonly #running = new Set<string>();
  #waiting: Waiting[] = [];
  constructor(most: number) { this.#most = most; }

  #next(): void {
    while (this.#running.size < this.#most) {
      const next = this.#waiting.find(({ userId }) => !this.#running.has(userId));
      if (!next) return;
      this.#waiting = this.#waiting.filter((each) => each !== next);
      this.#running.add(next.userId);
      next.go();
    }
  }
  /** Resolves with what gives the turn back. */
  take(userId: string, signal: AbortSignal): Promise<() => void> {
    return new Promise((resolve, reject) => {
      const end = () => { clearTimeout(timer); signal.removeEventListener("abort", stop); };
      const leave = (error: Error) => { end(); this.#waiting = this.#waiting.filter((each) => each !== entry); reject(error); };
      const stop = () => leave(new EngineEnded("stopped", "It was stopped while it waited."));
      const timer = setTimeout(() => leave(new UserError("unavailable", "Another command is running. Try again in a minute.")), longestWait);
      const entry: Waiting = { userId, go: () => { end(); resolve(() => { this.#running.delete(userId); this.#next(); }); } };
      if (signal.aborted) { stop(); return; }
      signal.addEventListener("abort", stop, { once: true });
      this.#waiting.push(entry);
      this.#next();
    });
  }
}

type Shell = { config: EngineConfig; machine?: Machine; turns: Turns; packages: ReadonlySet<string>; log: (line: string) => void };
const words: Record<Exclude<EngineEnded["why"], "stopped">, string> = {
  memory: "[Stopped: it needed more than 1 GB of memory. Work on a part of the data at a time.]",
  fault: "The built-in shell stopped because of an internal error.",
};

class BuiltInEngine implements CommandEngine {
  readonly longestMs = longestMs;
  readonly #shell: Shell;
  readonly #place: EnginePlace;
  readonly #status: () => CommandStatus;
  readonly #running = new Set<() => Promise<void>>();
  constructor(shell: Shell, place: EnginePlace, status: () => CommandStatus) { this.#shell = shell; this.#place = place; this.#status = status; }
  status(): CommandStatus { return this.#status(); }
  background(): never[] { return []; }

  async run(command: string, options: CommandOptions): Promise<CommandResult & { folder?: string; environment?: Record<string, string> }> {
    const status = this.status();
    if (status.engine === "none") throw cannotRun(status);
    const stopper = new AbortController();
    const signal = AbortSignal.any([options.signal, stopper.signal]);
    const over = Promise.withResolvers<void>();
    const end = () => { stopper.abort(); return over.promise; };
    this.#running.add(end);
    try {
      const giveBack = await this.#shell.turns.take(this.#place.userId, signal);
      try { return await this.#interpret(command, options, signal); } finally { giveBack(); }
    } catch (error) {
      if (error instanceof EngineEnded) return { exitCode: null, output: "", timedOut: false, stopped: true };
      throw error;
    } finally { this.#running.delete(end); over.resolve(); }
  }
  async #interpret(command: string, options: CommandOptions, signal: AbortSignal): Promise<CommandResult & { folder?: string; environment?: Record<string, string> }> {
    const { config, machine, packages, log } = this.#shell;
    const { megabytes, mostMemory } = sizes();
    const timeMs = Math.min(options.timeoutMs ?? longestMs, longestMs);
    const child = new EngineProcess(config, "shell", { ...(machine ? { machine } : {}), megabytes, packages });
    let shown = "";
    let timedOut = false;
    const stop = () => void child.kill();
    const timer = setTimeout(() => { timedOut = true; stop(); }, timeMs);
    signal.addEventListener("abort", stop, { once: true });
    if (signal.aborted) stop();
    try {
      await child.limit({ mostMemory });
      const done: EngineDone = await child.send({
        type: "start", role: "shell", command, folder: this.#place.folder, environment: { HOME: "/tmp", LANG: "C.UTF-8", ...options.environment }, limits: { ...limits, timeMs },
      }, {
        ask: async (ask, bytes) => {
          if (ask.what === "program") throw new FileError("EINVAL", `${ask.name} is not available here yet.`);
          if (ask.what === "package") throw new Error("The shell needs no package.");
          return answerFile(ask, bytes, this.#place, limits.fileBytes);
        },
        live: (text) => { if (shown.length < limits.outputBytes) { shown += text; options.onOutput?.(text); } },
      });
      return { exitCode: done.exitCode, output: done.output, timedOut: false, stopped: false, folder: done.folder, environment: done.environment };
    } catch (error) {
      if (!(error instanceof EngineEnded)) throw error;
      if (timedOut || error.why === "stopped") return { exitCode: null, output: shown, timedOut, stopped: !timedOut };
      if (error.why === "fault") log(`Built-in shell: a command ended early. ${error.message}`);
      return { exitCode: 1, output: [shown.trimEnd(), words[error.why]].filter(Boolean).join("\n"), timedOut: false, stopped: false };
    } finally {
      clearTimeout(timer);
      signal.removeEventListener("abort", stop);
      await child.kill();
    }
  }
  async close(): Promise<void> { await Promise.all([...this.#running].map((end) => end())); }
}

type Checked = { ok: true; filtered: boolean } | { ok: false; reason: string };
/** Starts it, sets its limits, has it interpret something and write a file, and has it try to get out in three ways, which must all fail. A program that is there is no evidence. */
export async function checkBuiltIn(config: EngineConfig, machine?: Machine): Promise<Checked> {
  if (process.platform !== "linux" && !machine) return { ok: false, reason: "The built-in shell runs only on Linux, inside the server container." };
  // The limit on processes does not hold for root.
  if (process.getuid?.() === 0) return { ok: false, reason: "The built-in shell does not run where the server runs as root." };
  const folder = mkdtempSync(join(tmpdir(), "nh-shell-"));
  const child = new EngineProcess(config, "check", machine ? { machine } : {});
  const timer = setTimeout(() => void child.kill(), 90_000);
  try {
    const host = join(folder, "workspace");
    mkdirSync(host);
    const place = { folder: "/workspace", files: null, roots: () => [{ inside: "/workspace", host, writable: true }] } as unknown as EnginePlace;
    await child.limit({ mostMemory: sizes().mostMemory });
    const done = await child.send({ type: "start", role: "check", command: "echo $((6 * 7)) > checked; cat checked", folder: "/workspace", environment: {}, limits: { ...limits, timeMs: 30_000 } }, { ask: async (ask, bytes) => {
      if (ask.what === "program" || ask.what === "package") throw new Error("The check needs only files.");
      return answerFile(ask, bytes, place, limits.fileBytes);
    } });
    if (done.errors) return { ok: false, reason: `The built-in shell could ${done.errors} by itself on this host.` };
    if (done.output !== "42\n" || readFileSync(join(host, "checked"), "utf8") !== "42\n") return { ok: false, reason: `The built-in shell does not work on this host: ${done.output.trim().slice(0, 200) || "no output"}` };
    return { ok: true, filtered: child.filtered };
  } catch (error) {
    return { ok: false, reason: `The built-in shell could not start on this host: ${(error as Error).message}` };
  } finally { clearTimeout(timer); await child.kill(); rmSync(folder, { recursive: true, force: true }); }
}

export type BuiltInSource = EngineSource & { check: () => Promise<void> };
/** The built-in shell of this server, for every conversation. `mayRun` is asked at each command, `whyNoSandbox` says why there is need of it. */
export function builtInSource(options: { config: EngineConfig; mayRun: () => boolean; whyNoSandbox: () => string; log: (line: string) => void; machine?: Machine; atOnce?: number }): BuiltInSource {
  const { config, mayRun, whyNoSandbox, log, machine } = options;
  let checked: Checked = { ok: false, reason: "The built-in shell has not been checked yet." };
  const shell: Shell = { config, turns: new Turns(options.atOnce ?? (availableParallelism() <= 4 ? 1 : 2)), packages: new Set(), log, ...(machine ? { machine } : {}) };
  const status = (): CommandStatus => {
    const nothing = { background: false, network: false, device: null };
    if (!mayRun()) return { engine: "none", reason: switchedOff, ...nothing };
    if (!checked.ok) return { engine: "none", reason: checked.reason, ...nothing };
    return { engine: "built-in", reason: [whyNoSandbox(), checked.filtered ? "" : "This kernel has no system call filter either, so the guard rail is weaker."].filter(Boolean).join(" "), ...nothing };
  };
  return {
    status, open: (place) => new BuiltInEngine(shell, place, status),
    check: async () => {
      checked = await checkBuiltIn(config, machine);
      log(checked.ok ? `Built-in shell: ready${checked.filtered ? "" : ", without a system call filter"}` : `Built-in shell: not available (${checked.reason})`);
    },
  };
}

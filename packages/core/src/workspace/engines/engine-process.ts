import { type ChildProcess, execFile, spawn } from "node:child_process";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { answers, encodeMessage, type EngineAsk, type EngineDone, type EngineResult, type EngineStart, FromEngine, type Heard, MessageStream } from "@newharness/protocol/engine";
import { FileError } from "../files.ts";
import { type Answer, codeOf } from "./answers.ts";

/** Where the parts of the built-in shell are: Deno, the folder it may read, and the program that starts it. */
export type EngineConfig = { deno: string; folder: string; start: string };

/** What is asked of the machine. Tests put another in its place. */
export type Machine = {
  spawn: (program: string, args: string[], options: { cwd: string; env: Record<string, string> }) => ChildProcess;
  /** Sets the hard limits of a running process. Rejects when that fails. */
  limit: (pid: number, limits: string[]) => Promise<void>;
  /** The limits as the kernel lists them. */
  limitsOf: (pid: number) => Promise<string>;
  /** How much memory it holds now, in bytes. */
  memoryOf: (pid: number) => Promise<number>;
};
export const thisMachine: Machine = {
  spawn: (program, args, options) => spawn(program, args, { ...options, stdio: ["pipe", "pipe", "pipe"] }),
  limit: (pid, limits) => new Promise((done, failed) => {
    execFile("prlimit", ["--pid", String(pid), ...limits], { timeout: 10_000 }, (error, _out, said) => { if (error) failed(new Error(said.trim() || error.message)); else done(); });
  }),
  limitsOf: (pid) => readFile(`/proc/${pid}/limits`, "utf8"),
  memoryOf: async (pid) => Number(/^VmRSS:\s+(\d+) kB/m.exec(await readFile(`/proc/${pid}/status`, "utf8"))?.[1] ?? 0) * 1024,
};

/** What a program may ask for besides files. */
const askable: Record<EngineStart["role"], readonly EngineAsk["what"][]> = { shell: ["program"], python: ["package"], check: [], git: [] };
export const programs = ["python3", "python", "sqlite3", "tar", "zip", "unzip"] as const;

const startsWithin = 60_000;
const looksEvery = 250;

/** Why a program did not get to its end. */
export class EngineEnded extends Error {
  readonly why: "memory" | "stopped" | "fault";
  constructor(why: EngineEnded["why"], message: string) { super(message); this.why = why; }
}

type Work = { ask: (ask: EngineAsk, bytes: Uint8Array) => Promise<Answer>; live?: ((text: string) => void) | undefined };

/**
 * One process that interprets one command, or the Python programs of one command. It holds nothing until it has said that it is ready and the kernel's limits are set and read back.
 * From then on it can only ask, and anything that is not on the list of its role ends it.
 */
export class EngineProcess {
  readonly #child: ChildProcess;
  readonly #machine: Machine;
  readonly #role: EngineStart["role"];
  readonly #packages: Pick<ReadonlySet<string>, "has">;
  readonly #stream = new MessageStream(FromEngine);
  readonly #closed: Promise<void>;
  readonly #ready = Promise.withResolvers<void>();
  #done = Promise.withResolvers<EngineDone | EngineResult>();
  #state: "starting" | "ready" | "working" | "answering" | "over" = "starting";
  #work: Work | undefined;
  #errors = "";
  #watch: NodeJS.Timeout | undefined;

  constructor(config: EngineConfig, role: EngineStart["role"], options: { machine?: Machine; megabytes?: { wasm: number; heap: number }; packages?: Pick<ReadonlySet<string>, "has"> } = {}) {
    const { machine = thisMachine, megabytes = { wasm: 1024, heap: 512 }, packages = new Set() } = options;
    this.#machine = machine;
    this.#role = role;
    this.#packages = packages;
    // Whoever waits is told; when nobody does, it is no fault of the server.
    this.#ready.promise.catch(() => undefined);
    this.#done.promise.catch(() => undefined);
    const flags = ["--no-prompt", "--no-config", "--no-lock", "--no-remote", "--no-npm", "--cached-only", "--no-code-cache", `--allow-read=${config.folder}`, `--v8-flags=--wasm_max_mem_pages=${megabytes.wasm * 16},--max-old-space-size=${megabytes.heap}`];
    this.#child = machine.spawn(config.start, [config.deno, "run", ...flags, join(config.folder, "engine.js"), role], { cwd: config.folder, env: { DENO_NO_UPDATE_CHECK: "1" } });
    this.#closed = new Promise((resolve) => {
      this.#child.once("error", (error) => { this.#end("fault", error.message); resolve(); });
      this.#child.once("close", (code, signal) => { this.#end("fault", `It ended with ${signal ?? code}. ${this.complaint}`); resolve(); });
    });
    this.#child.stdin?.on("error", () => undefined);
    this.#child.stdout?.on("data", (part: Buffer) => { this.#take(part); });
    this.#child.stderr?.on("data", (part: Buffer) => { this.#errors = (this.#errors + part.toString()).slice(0, 4000); });
  }
  /** Whether it can still be told something. */
  get usable(): boolean { return this.#state === "ready" && this.#watch !== undefined; }
  get pid(): number { return this.#child.pid ?? 0; }
  /** Whether the kernel took the filter for system calls. */
  get filtered(): boolean { return this.#errors.includes("engine-start: filter on"); }
  /** The first thing it complained of. */
  get complaint(): string { return (this.#errors.split("\n").find((line) => line.trim() && !line.startsWith("engine-start: filter")) ?? "It said nothing.").slice(0, 300); }

  #end(why: EngineEnded["why"], message: string): void {
    if (this.#state === "over") return;
    this.#state = "over";
    clearInterval(this.#watch);
    this.#child.kill("SIGKILL");
    const error = new EngineEnded(why, message);
    this.#ready.reject(error);
    this.#done.reject(error);
  }
  /** Ends it, whatever it does, and resolves when it is gone. */
  async kill(): Promise<void> { this.#end("stopped", "It was stopped."); await this.#closed; }

  #take(part: Buffer): void {
    try { for (const heard of this.#stream.push(part)) if (this.#state !== "over") this.#hear(heard); } catch (error) { this.#end("fault", (error as Error).message); }
  }
  #hear({ message, bytes }: Heard<FromEngine>): void {
    const { type } = message;
    if (type === "ready" && this.#state === "starting") { this.#state = "ready"; this.#ready.resolve(); return; }
    if (this.#state !== "working") throw new Error(`It said "${type}" when it was not its turn.`);
    if (type === "live") this.#work?.live?.(message.text);
    else if (type === (this.#role === "git" ? "result" : "done")) {
      this.#done.resolve(message as EngineDone | EngineResult);
      // Only Python may be told more than one thing.
      if (this.#role === "python") this.#state = "ready";
      else { this.#state = "over"; clearInterval(this.#watch); this.#child.kill("SIGKILL"); }
    }
    else if (type === "ask") {
      const { what } = message;
      if ((what === "program" || what === "package") && !askable[this.#role].includes(what)) throw new Error(`The part "${this.#role}" may not ask for a ${what}.`);
      if (what === "program" && !(programs as readonly string[]).includes(message.name)) throw new Error("It asked for a program that is not on the list.");
      if (what === "package" && !this.#packages.has(message.name)) throw new Error("It asked for a package that is not on the list.");
      this.#state = "answering";
      void this.#answer(message, bytes);
    } else throw new Error(`It said "${type}" twice.`);
  }
  async #answer(ask: EngineAsk, bytes: Uint8Array): Promise<void> {
    try {
      let whole: Uint8Array;
      try {
        const { value, bytes: given } = await (this.#work as Work).ask(ask, bytes);
        whole = encodeMessage({ type: "answer", ok: true, value: answers[ask.what].parse(value) }, given);
      } catch (error) {
        if (!(error instanceof FileError)) throw error;
        whole = encodeMessage({ type: "answer", ok: false, code: codeOf(error), message: error.message.slice(0, 500) });
      }
      if (this.#state !== "answering") return;
      this.#state = "working";
      this.#child.stdin?.write(whole);
    } catch (error) { this.#end("fault", `A request could not be answered: ${(error as NodeJS.ErrnoException).code ?? (error as Error).message}`); }
  }

  /** Waits until it is ready, takes away what the kernel can take, and makes sure that it is gone. `open`: how many files it may have open. */
  async limit({ open = 0, mostMemory }: { open?: number; mostMemory: number }): Promise<void> {
    const timer = setTimeout(() => this.#end("fault", "It did not start in time."), startsWithin);
    try { await this.#ready.promise; } finally { clearTimeout(timer); }
    try {
      await this.#machine.limit(this.pid, [`--nofile=${open}:${open}`, "--nproc=0:0", "--fsize=0:0", "--core=0:0"]);
      const lines = (await this.#machine.limitsOf(this.pid)).split("\n");
      for (const [name, wanted] of [["Max open files", open], ["Max processes", 0], ["Max file size", 0], ["Max core file size", 0]] as const) {
        const [soft, hard] = lines.find((line) => line.startsWith(name))?.slice(name.length).trim().split(/\s+/) ?? [];
        if (soft !== String(wanted) || hard !== String(wanted)) throw new Error(`${name} is ${soft} and ${hard}, not ${wanted}.`);
      }
    } catch (error) { this.#end("fault", `Its limits cannot be set: ${(error as Error).message}`); }
    if (this.#state !== "ready") return void await this.#done.promise;
    this.#watch = setInterval(() => {
      this.#machine.memoryOf(this.pid).then((bytes) => { if (bytes > mostMemory) this.#end("memory", "It took too much memory."); }, () => undefined);
    }, looksEvery);
  }
  /** Tells it what to do. Only after `limit`. */
  send(start: EngineStart & { role: "git" }, work: Work): Promise<EngineResult>;
  send(start: EngineStart & { role: Exclude<EngineStart["role"], "git"> }, work: Work): Promise<EngineDone>;
  send(start: EngineStart, work: Work): Promise<EngineDone | EngineResult> {
    if (this.#state === "ready" && this.#watch) {
      this.#done = Promise.withResolvers<EngineDone | EngineResult>();
      this.#done.promise.catch(() => undefined);
      this.#work = work;
      this.#state = "working";
      this.#child.stdin?.write(encodeMessage(start));
    } else this.#end("fault", "It was given work before its limits were set.");
    return this.#done.promise;
  }
}

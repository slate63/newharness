import { type ChildProcess, spawn } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, rmSync, statSync } from "node:fs";
import { dirname, join } from "node:path";
import { contextSize, type Fetch, fetchOverSocket, type ModelEndpoint } from "@newharness/runtime";
import { UserError } from "../errors.ts";

export type RuntimeRole = "main" | "utility" | "embedding";
type Running = { file: string; window: number; contextSize?: number | undefined; process: ChildProcess; fetch: Fetch; ready: Promise<void>; log: string[] };

/** Room kept for the server itself and for the system to hold recent prompt states in memory, out of what the container may use. */
export function bundledBudget(memoryBytes: number): { mainBytes: number; headroomBytes: number } {
  const cacheBytes = Math.min(4e9, memoryBytes * 0.1);
  return { mainBytes: Math.max(0, memoryBytes - 2e9 - cacheBytes), headroomBytes: 2e9 };
}

/** The llama.cpp server inside the image: one process and one private socket per loaded model. */
export class BundledRuntime {
  readonly #program: string | null;
  readonly #modelsDir: string;
  readonly #workDir: string;
  readonly #socketDir: string;
  /** Where the model program may write a conversation's state for the core to collect. Its own cache in memory is off: it would be shared. */
  readonly exchange: string;
  readonly #log: (line: string) => void;
  readonly #running = new Map<RuntimeRole, Running>();
  readonly #turns = new Map<RuntimeRole, Promise<unknown>>();
  /** What each file turned out to offer at each window asked for. */
  readonly #sizes = new Map<string, number>();
  /** Called before a running program makes way for another, while it can still be asked for its state. */
  onSwap: (role: RuntimeRole, endpoint: ModelEndpoint) => Promise<void> = async () => {};

  constructor(options: { program: string | null; modelsDir: string; dataDir: string; /** For the private sockets, if they should not be in the data folder. */ socketDir?: string; log: (line: string) => void }) {
    this.#program = options.program;
    this.#modelsDir = options.modelsDir;
    this.#workDir = join(options.dataDir, "run");
    this.#socketDir = options.socketDir ?? this.#workDir;
    this.#log = options.log;
    rmSync(this.#workDir, { recursive: true, force: true });
    this.exchange = join(this.#workDir, "states");
    mkdirSync(this.exchange, { recursive: true, mode: 0o700 });
  }
  /** The program now running in a role, for keeping its state on the way down. */
  endpoint(role: RuntimeRole): ModelEndpoint | undefined { const running = this.#running.get(role); return running && { kind: "bundled", baseUrl: "http://model", model: running.file, fetch: running.fetch }; }
  get available(): boolean { return this.#program !== null; }

  files(): { name: string; bytes: number }[] {
    if (!existsSync(this.#modelsDir)) return [];
    return readdirSync(this.#modelsDir).filter((name) => name.endsWith(".gguf") && !/^mmproj/i.test(name)).map((name) => ({ name, bytes: statSync(join(this.#modelsDir, name)).size }));
  }

  /** The window a file really gets, known once it has been loaded. */
  contextSize(file: string, window: number): number | undefined { return this.#sizes.get(`${file}:${window}`); }
  /**
   * Loads the model if it is not the one already running in that role. One call at a time per role.
   * For the main role, call it only with the model's place in the queue held: it may stop another model's program.
   */
  ensure(role: RuntimeRole, file: string, window: number): Promise<Fetch> {
    const turn = (this.#turns.get(role) ?? Promise.resolve()).catch(() => undefined).then(() => this.#ensure(role, file, window));
    this.#turns.set(role, turn);
    return turn;
  }
  async #ensure(role: RuntimeRole, file: string, window: number): Promise<Fetch> {
    const current = this.#running.get(role);
    if (current && current.file === file && current.window >= window && current.process.exitCode === null) {
      await current.ready;
      if (current.contextSize) this.#sizes.set(`${file}:${window}`, current.contextSize);
      return current.fetch;
    }
    if (!this.#program) throw new UserError("unavailable", "This server has no bundled model runtime. Add a connection to a model program instead.");
    if (!this.files().some((entry) => entry.name === file)) throw new UserError("not-found", `The model file ${file} is not in the models volume.`);
    if (current) { const endpoint = this.endpoint(role); if (endpoint && current.process.exitCode === null) await this.onSwap(role, endpoint).catch(() => undefined); await this.stop(role); }
    const socket = join(this.#socketDir, `${role}.sock`);
    rmSync(socket, { force: true });
    const args = ["-m", join(this.#modelsDir, file), "--host", socket, "--offline", "--no-ui", "--no-context-shift", "-np", "1", "--slots",
      "-c", String(window), "--cache-ram", "0", "--slot-save-path", this.exchange, "-t", String(Math.max(1, threads()))];
    if (role === "embedding") args.push("--embedding", "--pooling", "last");
    const child = spawn(this.#program, args, { stdio: ["ignore", "pipe", "pipe"], env: { PATH: process.env.PATH ?? "", HOME: this.#workDir, LLAMA_CACHE: this.#workDir, LD_LIBRARY_PATH: dirname(this.#program) } });
    const log: string[] = [];
    const keep = (chunk: Buffer) => { log.push(...chunk.toString("utf8").split("\n").filter(Boolean)); log.splice(0, Math.max(0, log.length - 60)); };
    child.stdout.on("data", keep);
    child.stderr.on("data", keep);
    const fetch = fetchOverSocket(socket);
    const running: Running = { file, window, process: child, fetch, log, ready: this.#untilReady(child, fetch, log, file) };
    this.#running.set(role, running);
    child.once("exit", (code) => {
      if (this.#running.get(role) === running) this.#running.delete(role);
      this.#log(`Model server for ${file} ended (${code ?? "stopped"})`);
    });
    this.#log(`Loading ${file} as ${role} with a window of ${window}`);
    await running.ready;
    running.contextSize = await contextSize({ kind: "bundled", baseUrl: "http://model", model: file, fetch });
    if (running.contextSize) this.#sizes.set(`${file}:${window}`, running.contextSize);
    return fetch;
  }

  async #untilReady(child: ChildProcess, fetch: Fetch, log: string[], file: string): Promise<void> {
    for (let i = 0; i < 1200; i++) {
      if (child.exitCode !== null || child.signalCode !== null) {
        const reason = log.findLast((line) => /error|fail|memory/i.test(line)) ?? "the runtime stopped";
        throw new UserError("unavailable", `${file} could not be loaded: ${reason.slice(0, 300)}. It may need more memory than this server has; try a smaller model.`);
      }
      try { if ((await fetch("http://model/health", { signal: AbortSignal.timeout(2000) })).ok) return; } catch { /* still loading */ }
      await new Promise((resolve) => setTimeout(resolve, 250));
    }
    child.kill("SIGKILL");
    throw new UserError("unavailable", `${file} took too long to load.`);
  }

  async stop(role: RuntimeRole): Promise<void> {
    const running = this.#running.get(role);
    if (!running) return;
    this.#running.delete(role);
    if (running.process.exitCode !== null) return;
    await new Promise<void>((resolve) => {
      const force = setTimeout(() => running.process.kill("SIGKILL"), 5000);
      running.process.once("exit", () => { clearTimeout(force); resolve(); });
      running.process.kill("SIGTERM");
    });
  }
  async close(): Promise<void> { await Promise.all([...this.#running.keys()].map((role) => this.stop(role))); }
}

function threads(): number { return Math.min(16, navigator.hardwareConcurrency); }

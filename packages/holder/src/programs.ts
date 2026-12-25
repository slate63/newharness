import type { ChildProcess } from "node:child_process";
import { existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { installCommand, type installPackage, npmProgram, packageHosts, type ProgramFolders, type startProgram } from "@newharness/core/workspace/programs";
import type { HolderCall, HolderResult } from "@newharness/protocol/holder";
import { endSandboxed } from "@newharness/sandbox";
import { keyOf, Problem, type WayOut } from "./commands.ts";
import type { Streams } from "./streams.ts";

/** What runs a program in the sandbox of this computer. */
export type ProgramEngine = { start: typeof startProgram; install: typeof installPackage };
/** Whose program it is, and where all that belongs to it lies. */
export type ProgramPlace = { folderId: string; folder: string };
type Call<Do extends HolderCall["do"]> = Extract<HolderCall, { do: Do }>;
type Options = { engine: ProgramEngine; wayOut?: WayOut | undefined; ended: (folderId: string, handle: string, exitCode: number | null) => void };
type Running = { child: ChildProcess; over: Promise<void> };
type Installed = { from: string; name: string; program: string; version: string };

/** How long a program has to end by itself once nothing more is written to it. */
const endWithin = 1500;
const longestName = 200;
const shownLines = 40, mostShown = 3000;

/**
 * MCP servers that are programs, one process for each folder id, which stands for one server of one person. A program speaks over the streams of the
 * connection that asked for it, so it ends with that connection. What it is given in its environment is kept nowhere: it comes with each start.
 */
export class Programs {
  readonly #options: Options;
  readonly #running = new Map<string, Running>();
  /** Of the last program of each folder, also when it has ended: on which connection it spoke, and the number of its first stream. */
  readonly #last = new Map<string, { streams: Streams; input: number }>();
  constructor(options: Options) { this.#options = options; }

  static folders({ folder }: Pick<ProgramPlace, "folder">): ProgramFolders {
    const bundle = join(folder, "bundle");
    return { home: join(folder, "home"), install: join(folder, "install"), bundle: existsSync(bundle) ? bundle : null, extra: [] };
  }

  /** Installs a package once, with nothing but the registry in reach. Asked before each start, because only this computer knows what is there. */
  async install(place: ProgramPlace, n: number, { from, name }: Call<"program.install">, signal: AbortSignal): Promise<HolderResult<"program.install">> {
    const { engine, wayOut } = this.#options;
    // It becomes an argument, and for npm the name of a folder.
    if (name.startsWith("-") || name.split("/").some((step) => step === "." || step === "..")) throw new Problem("invalid", "That is not the name of a package.");
    const marker = join(place.folder, "installed.json");
    const known = readMarker(marker);
    if (known?.from === from && known.name === name) return { program: known.program, version: known.version };
    if (!wayOut) throw new Problem("unavailable", "Packages cannot be installed on this computer.");
    // A program that still runs from that folder is of the package before.
    await this.stop(place.folderId);
    const folders = Programs.folders(place);
    rmSync(marker, { force: true });
    rmSync(folders.install, { recursive: true, force: true });
    const key = keyOf("install", place.folderId, String(n));
    try {
      const socket = await wayOut.open(key, place.folderId, packageHosts, { purpose: "package" });
      signal.throwIfAborted();
      const { exitCode, output } = await engine.install(folders, installCommand(from === "npm" ? "npm" : "python", name), socket, signal);
      signal.throwIfAborted();
      // The first line is for the person, and the others are for the log on the server.
      if (exitCode !== 0) throw new Problem("failed", [`${name} could not be installed. The log says why.`, output.split("\n").filter(Boolean).slice(-shownLines).join("\n").slice(-mostShown)].join("\n"));
    } finally { await wayOut.close(key); }
    const { program, version } = from === "npm" ? npmProgram(folders.install, name) : { program: "", version: "" };
    const found = { program: String(program).slice(0, longestName), version: String(version).slice(0, longestName) };
    writeFileSync(marker, JSON.stringify({ from, name, ...found } satisfies Installed), { mode: 0o600 });
    return found;
  }

  /** Starts the program, after the one before it has ended. `streams` are those of the connection that asks. */
  async start(place: ProgramPlace, n: number, { command, environment, hosts }: Call<"program.start">, { streams, signal }: { streams: Streams; signal: AbortSignal }): Promise<HolderResult<"program.start">> {
    const { engine, wayOut, ended } = this.#options;
    const { folderId } = place;
    await this.stop(folderId);
    const key = keyOf("program", folderId, String(n));
    let child: ChildProcess;
    try {
      // Also without a host, because a refusal tells the person what the program wanted.
      const socket = await wayOut?.open(key, folderId, hosts, { atOnce: true });
      signal.throwIfAborted();
      child = engine.start(Programs.folders(place), command, environment, socket);
    } catch (error) {
      await wayOut?.close(key);
      if (signal.aborted || error instanceof Problem) throw error;
      // Its words are not passed on, because they could repeat what the program was to be given.
      throw new Problem("failed", "The program could not be started on this computer.");
    }
    const numbers = { input: streams.open(), output: streams.open(), errors: streams.open() };
    const over = Promise.withResolvers<void>();
    const running: Running = { child, over: over.promise };
    this.#running.set(folderId, running);
    this.#last.set(folderId, { streams, input: numbers.input });
    let isOver = false;
    const end = () => {
      if (isOver) return;
      isOver = true;
      if (this.#running.get(folderId) === running) this.#running.delete(folderId);
      void wayOut?.close(key);
      over.resolve();
      ended(folderId, `p${n}`, child.exitCode);
    };
    child.once("close", end);
    child.once("error", end);
    // Read from now on, before the server knows its number.
    void this.#feed(running, streams.receive(numbers.input));
    if (child.stdout) void streams.send(numbers.output, child.stdout as AsyncIterable<Uint8Array>);
    if (child.stderr) void streams.send(numbers.errors, child.stderr as AsyncIterable<Uint8Array>);
    return numbers;
  }
  /** Gives the program what the server writes. It ends when the server has no more for it, and at once when the connection is lost or the server gives it up. */
  async #feed({ child, over }: Running, source: AsyncIterable<Uint8Array>): Promise<void> {
    const { stdin } = child;
    let isOver = false;
    void over.then(() => { isOver = true; });
    stdin?.on("error", () => { /* The program has ended, or reads no more. */ });
    try {
      for await (const chunk of source) {
        if (isOver || !stdin?.writable) break;
        if (!stdin.write(chunk)) await Promise.race([over, new Promise<void>((done) => { for (const event of ["drain", "close"]) stdin.once(event, () => done()); })]);
      }
      stdin?.end();
      const force = setTimeout(() => endSandboxed(child), endWithin);
      await over;
      clearTimeout(force);
    } catch { endSandboxed(child); }
  }

  /** Whether the numbers that this start gave still mean something on this connection. */
  speaksOn(folderId: string, streams: Streams, { input }: HolderResult<"program.start">): boolean { const last = this.#last.get(folderId); return last?.streams === streams && last.input === input; }

  /** Resolves when nothing of it runs any more. */
  async stop(folderId: string): Promise<void> {
    const running = this.#running.get(folderId);
    if (running) endSandboxed(running.child);
    await running?.over;
  }
  /** What belongs to the folder is about to be deleted. */
  async forget(folderId: string): Promise<void> { await this.stop(folderId); this.#last.delete(folderId); }
  async close(): Promise<void> { await Promise.all([...this.#running.keys()].map((folderId) => this.stop(folderId))); }
}

function readMarker(path: string): Installed | undefined { try { return JSON.parse(readFileSync(path, "utf8")) as Installed; } catch { return undefined; } }

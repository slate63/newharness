import { createHash } from "node:crypto";
import { closeSync, fstatSync, mkdirSync, openSync, readSync, rmSync } from "node:fs";
import { rm } from "node:fs/promises";
import { join } from "node:path";
import type { Duplex } from "node:stream";
import type { Doors } from "@newharness/core/workspace/door";
import type { sandboxSource } from "@newharness/core/workspace/engines/sandbox";
import type { HolderCall, HolderProblem, HolderResult } from "@newharness/protocol/holder";

/** The place for commands of this computer. */
export type Engine = Pick<ReturnType<typeof sandboxSource>, "open">;
type EnginePlace = Parameters<Engine["open"]>[0];
type CommandEngine = ReturnType<Engine["open"]>;
type Root = ReturnType<EnginePlace["roots"]>[number];

/** Opens hosts for one command at a time, by a key. */
export type WayOut = {
  /** The socket on which a command finds these hosts and no others. `purpose` is what the connections are for. With `atOnce` a refused host is told when it is refused, and not only at the end. */
  open(key: string, folderId: string, hosts: readonly string[], options?: { purpose?: "sandbox" | "package"; atOnce?: boolean }): Promise<string>;
  close(key: string): Promise<void>;
  /** While the server is offline nothing here reaches a host, also what runs already. */
  offline(on: boolean): Promise<void>;
};
/** Whose command it is, and the folders it sees. */
export type CommandPlace = {
  folderId: string; ownerId: string; conversationId: string | null; roots: () => Root[];
  /** Remembers which protected files the server brings, for what can run for hours. */
  guard?: NonNullable<EnginePlace["guard"]>;
};
type Call<Do extends HolderCall["do"]> = Extract<HolderCall, { do: Do }>;

/** Why a call did not end well, in words that the server may pass on. */
export class Problem extends Error {
  readonly problem: HolderProblem;
  constructor(problem: HolderProblem, message: string) { super(message); this.problem = problem; }
}

const mostOutput = 200_000;
/** Of a command in the list, which the server knows already. */
const mostCommand = 10_000;
const mostRunning = 5;
/** Ended commands whose output can still be asked for, for each folder. */
const mostEnded = 20;
/** How long commands in the background go on without a connection. */
const aloneFor = 10 * 60_000;

type Background = { engine: CommandEngine; inner: string; folder: string; ownerId: string; conversationId: string | null };
export type CommandsOptions = {
  engine: Engine;
  /** Absent: no command reaches anything. */
  wayOut?: WayOut | undefined;
  /** The way in to ports that commands open. Absent: no command has one, and no port is reached. */
  doors?: Doors | undefined;
  /** A folder of its own. What is in it from before is of commands that are gone, and is removed. */
  folder: string;
  ended: (folderId: string, handle: string, exitCode: number | null) => void;
};

export const keyOf = (...parts: string[]): string => createHash("sha256").update(JSON.stringify(parts)).digest("hex").slice(0, 32);

/** The last characters of a file that may be very large. */
function lastOf(path: string, most: number): string {
  let opened: number;
  try { opened = openSync(path, "r"); } catch { return ""; }
  try {
    const { size } = fstatSync(opened);
    // A character takes four bytes at most.
    const bytes = Buffer.alloc(Math.min(size, most * 4));
    const read = readSync(opened, bytes, 0, bytes.length, size - bytes.length);
    return bytes.toString("utf8", 0, read).slice(-most);
  } finally { closeSync(opened); }
}

/** Carries out commands in the sandbox of this computer. Each has a place of its own, because each says itself which hosts and files it may use. */
export class Commands {
  readonly #options: CommandsOptions;
  readonly #background = new Map<string, Map<string, Background>>();
  #alone: NodeJS.Timeout | undefined;
  constructor(options: CommandsOptions) {
    this.#options = options;
    rmSync(options.folder, { recursive: true, force: true });
    mkdirSync(options.folder, { recursive: true, mode: 0o700 });
  }

  /** A place for one command. Without `network` it is given no host and no socket, whatever else is allowed. */
  #open(place: CommandPlace, key: string, { hosts, network }: { hosts: string[]; network?: false | undefined }, files: string[] | null, ended?: () => void): CommandEngine {
    const { wayOut, engine, folder, doors } = this.#options;
    const own = network === false ? [] : hosts;
    return engine.open({
      userId: place.ownerId, conversationId: place.conversationId, workspaceId: place.folderId, folder: "/workspace", roots: place.roots, files,
      spillFolder: join(folder, key), hosts: () => own, refusedHosts: () => [],
      egressSocket: async () => (network === false ? undefined : await wayOut?.open(key, place.folderId, own)),
      ...(ended ? { ended } : {}), doors: () => doors, ...(place.guard ? { guard: place.guard } : {}),
    });
  }
  /** The same for what is no command, such as a terminal. `leavePlace` closes its way out. */
  placeFor(place: CommandPlace, key: string, hosts: string[]): CommandEngine { return this.#open(place, key, { hosts }, null); }
  async leavePlace(key: string): Promise<void> { await this.#options.wayOut?.close(key); }

  /** `whole` is all that it printed, when that is more than fits into the result. */
  async run(place: CommandPlace, n: number, call: Call<"run">, options: { signal: AbortSignal; onOutput: (text: string) => void }): Promise<{ value: HolderResult<"run">; whole?: string }> {
    const key = keyOf(place.folderId, String(n));
    const engine = this.#open(place, key, call, call.files);
    try {
      const { exitCode, timedOut, output } = await engine.run(call.command, { timeoutMs: call.timeoutMs, environment: call.environment, ...options, ...(call.network === false ? { network: false } : {}) });
      const isLong = output.length > mostOutput;
      return { value: { exitCode, timedOut, output: isLong ? output.slice(0, mostOutput) : output, stream: null }, ...(isLong ? { whole: output } : {}) };
    } finally { await this.#options.wayOut?.close(key); }
  }

  async start(place: CommandPlace, n: number, call: Call<"start">): Promise<HolderResult<"start">> {
    const own = this.#background.get(place.folderId) ?? new Map<string, Background>();
    const running = [...own.values()].filter((each) => stateOf(each)?.running);
    if (running.length >= mostRunning) throw new Problem("refused", "Five background commands are already running. Stop one first.");
    const key = keyOf(place.folderId, String(n)), handle = `bg${n}`;
    const engine = this.#open(place, key, call, null, () => {
      void this.#options.wayOut?.close(key);
      const entry = own.get(handle);
      this.#options.ended(place.folderId, handle, (entry && stateOf(entry)?.exitCode) ?? null);
    });
    if (!engine.runInBackground) throw new Problem("unavailable", "Commands cannot run in the background on this computer.");
    try {
      const { handle: inner } = await engine.runInBackground(call.command);
      own.set(handle, { engine, inner, folder: join(this.#options.folder, key), ownerId: place.ownerId, conversationId: place.conversationId });
    } catch (error) { await this.#options.wayOut?.close(key); throw error; }
    this.#background.set(place.folderId, own);
    const ended = [...own].filter(([, each]) => !stateOf(each)?.running);
    for (const [old, each] of ended.slice(0, -mostEnded)) { own.delete(old); rmSync(each.folder, { recursive: true, force: true }); }
    return { handle };
  }

  async stop(folderId: string, handle: string): Promise<boolean> {
    const entry = this.#background.get(folderId)?.get(handle);
    return (await entry?.engine.stopBackground?.(entry.inner)) ?? false;
  }

  /** A connection to a port that this command opened. Only the person and the conversation it was started for have it. */
  async openPort({ folderId, ownerId, conversationId }: CommandPlace, handle: string, port: number): Promise<Duplex | undefined> {
    const entry = this.#background.get(folderId)?.get(handle);
    if (!entry || entry.ownerId !== ownerId || entry.conversationId !== conversationId || !stateOf(entry)?.running) return undefined;
    return entry.engine.openPort?.(entry.inner, port);
  }

  /** All of a folder, or one with the last that it printed. */
  background(folderId: string, handle?: string): HolderResult<"background"> {
    const own = [...(this.#background.get(folderId) ?? [])].filter(([name]) => handle === undefined || name === handle);
    if (handle !== undefined && !own.length) throw new Problem("not-found", "There is no such background command.");
    return own.flatMap(([name, entry]) => {
      const state = stateOf(entry);
      if (!state) return [];
      const { command, running, exitCode, startedAt, endedAt } = state;
      return [{ handle: name, command: command.slice(0, mostCommand), running, exitCode, startedAt, endedAt, ...(handle === undefined ? {} : { output: lastOf(join(entry.folder, `${entry.inner}.txt`), mostOutput) }) }];
    });
  }

  /** Ends all that runs in the background for a folder, and forgets what it printed. */
  async forget(folderId: string): Promise<void> {
    const own = [...(this.#background.get(folderId)?.values() ?? [])];
    this.#background.delete(folderId);
    await Promise.all(own.map(async ({ engine, folder }) => { await engine.close(); await rm(folder, { recursive: true, force: true }); }));
  }

  /** The connection was lost. Without a new one, what runs in the background is ended after a while. */
  alone(): void { this.#alone ??= setTimeout(() => void this.close(), aloneFor); }
  notAlone(): void { clearTimeout(this.#alone); this.#alone = undefined; }
  async close(): Promise<void> {
    this.notAlone();
    await Promise.all([...this.#background.values()].flatMap((own) => [...own.values()].map(({ engine }) => engine.close())));
  }
}

const stateOf = ({ engine, inner }: Background) => engine.background().find(({ handle }) => handle === inner);

import { mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { availableParallelism, tmpdir, totalmem } from "node:os";
import { basename, join } from "node:path";
import type { CommandStatus } from "@newharness/protocol";
import { type EngineAnswer, type EngineAsk, type EngineDone, type EngineLimits, type EngineStart, type GitJob, gitResults, type GitResult, gitSays } from "@newharness/protocol/engine";
import { Turns as GitTurns } from "../../archive/turns.ts";
import { UserError } from "../../errors.ts";
import type { CommandResult, Root } from "../workspace.ts";
import { FileError, protectedNames } from "../files.ts";
import type { GitRunner } from "../git/built-in.ts";
import type { GitService } from "../git/git-http.ts";
import { type Answer, answerFile, type AnswerPlace } from "./answers.ts";
import { type CommandEngine, type CommandOptions, cannotRun, type EnginePlace, type EngineSource, switchedOff } from "./engine.ts";
import { type EngineConfig, EngineEnded, EngineProcess, type Machine } from "./engine-process.ts";

const longestMs = 300_000;
const longestWait = 60_000;
const megabyte = 1024 * 1024;
const limits: EngineLimits = { timeMs: longestMs, outputBytes: 8 * megabyte, fileBytes: 200 * megabyte, steps: 100_000 };

const memory = () => Math.min(totalmem(), process.constrainedMemory() || Infinity);
/** How much one command may use. A small machine gives half. */
function sizes() {
  const part = memory() <= 2048 * megabyte ? 2 : 1;
  return { megabytes: { wasm: 1024 / part, heap: 512 / part }, mostMemory: (1536 * megabyte) / part };
}

/** Python can read these to draw letters, whatever the conversation is. */
const fonts: Root = { inside: "/usr/share/fonts/truetype/dejavu", host: "/usr/share/fonts/truetype/dejavu", writable: false };

/** The Python packages of the image, by the names that Python may ask for. No path is ever made of what it says. */
class Packages {
  readonly #files = new Map<string, string>();
  constructor({ folder }: EngineConfig) {
    let list: Record<string, { url: string }> = {};
    // Without the list there is no Python either, which the check at the start finds out.
    try { list = JSON.parse(readFileSync(join(folder, "wheels.json"), "utf8")) as typeof list; } catch { /* See above. */ }
    for (const [name, { url }] of Object.entries(list)) this.#files.set(name, join(folder, "wheels", basename(url)));
  }
  has = (name: string): boolean => this.#files.has(name);
  async read(name: string): Promise<Answer> { return { value: null, bytes: await readFile(this.#files.get(name) as string) }; }
}

const keptFor = 600_000;
/** Python takes seconds to start. So one that has started and has seen nothing of anybody waits for whoever needs it next. */
class Pythons {
  readonly #make: () => EngineProcess;
  /** Whether the server has the memory for one that only waits. */
  readonly #keeps: boolean;
  #waiting: EngineProcess | undefined;
  #timer: NodeJS.Timeout | undefined;
  constructor(make: () => EngineProcess, keeps: boolean) { this.#make = make; this.#keeps = keeps; }

  async #started(): Promise<EngineProcess> {
    const python = this.#make();
    try { await python.limit({ mostMemory: sizes().mostMemory }); } catch (error) { await python.kill(); throw error; }
    return python;
  }
  /** One that is ready, and the caller's from now on. */
  async take(): Promise<EngineProcess> { return this.takeWaiting() ?? this.#started(); }
  takeWaiting(): EngineProcess | undefined {
    const python = this.#waiting;
    this.#waiting = undefined;
    return python?.usable ? python : undefined;
  }
  /** After a command: has one wait for the next, until ten minutes have gone by without any. */
  prepare(): void {
    if (!this.#keeps) return;
    clearTimeout(this.#timer);
    this.#timer = setTimeout(() => void this.close(), keptFor);
    this.#timer.unref();
    if (this.#waiting?.usable || this.#starting) return;
    this.#starting = true;
    this.#started().then((python) => { if (this.#closed) void python.kill(); else this.#waiting = python; }, () => undefined).finally(() => { this.#starting = false; });
  }
  #starting = false;
  #closed = false;
  async close(forGood = false): Promise<void> {
    this.#closed ||= forGood;
    clearTimeout(this.#timer);
    const python = this.#waiting;
    this.#waiting = undefined;
    await python?.kill();
  }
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
  /** A turn for something that is not worth waiting for. */
  takeNow(userId: string): (() => void) | undefined {
    if (this.#running.size >= this.#most || this.#running.has(userId)) return undefined;
    this.#running.add(userId);
    return () => { this.#running.delete(userId); this.#next(); };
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

type Shell = { config: EngineConfig; machine?: Machine; turns: Turns; packages: Packages; pythons: Pythons; log: (line: string) => void };
const wordsFor = (why: Exclude<EngineEnded["why"], "stopped">): string => (why === "memory"
  ? `[Stopped: it needed more than ${sizes().megabytes.wasm < 1024 ? "512 MB" : "1 GB"} of memory. Work on a part of the data at a time.]`
  : "The built-in shell stopped because of an internal error.");

/** A place without any folder. */
const nothing = { folder: "/workspace", files: null, roots: () => [] } as unknown as EnginePlace;
const check = `import ast, sys
try:
    ast.parse(sys.stdin.buffer.read(), sys.argv[1])
except SyntaxError as error:
    import traceback
    print(*traceback.format_exception_only(error), sep="", end="")
    sys.exit(1)`;

/** One job of git takes this long at most. In an offered folder, which can be a whole disk, nobody waits that long. */
const gitWithin = { own: 60_000, offered: 10_000, online: 600_000 };
/** What a job may want of the git host. Any other talks to none. */
const wantedBy = (job: GitJob): GitService | undefined => (job.do === "clone" || job.do === "fetchRef" ? "upload" : job.do === "remote" ? (job.action === "push" ? "receive" : "upload") : undefined);
/** Git's jobs have turns of their own, so that they wait for no command, and those that talk to a host hold up no others. */
function gitRunner(config: EngineConfig, isChecked: () => boolean, log: (line: string) => void, machine?: Machine): GitRunner {
  const [here, online] = [new GitTurns(1), new GitTurns(1)];
  return async <Job extends GitJob>(place: Parameters<GitRunner>[0], job: Job, signal?: AbortSignal): Promise<GitResult<Job["do"]>> => {
    if (!isChecked()) throw new UserError("unavailable", "Git cannot run on this server now.");
    const { host, from, mostWritten = Infinity } = place;
    const wanted = wantedBy(job);
    const patience = AbortSignal.timeout(host ? gitWithin.online : longestWait);
    // A short wait is not worth telling.
    let hasWaited = false;
    const telling = setTimeout(() => { hasWaited = true; host?.waits(true); }, 300);
    let giveBack: () => void;
    try { giveBack = await (host ? online : here).take(place.userId, signal ? AbortSignal.any([signal, patience]) : patience, () => new UserError("unavailable", signal?.aborted ? "This was stopped." : "Git is busy with other workspaces. Try again in a minute.")); }
    finally { clearTimeout(telling); if (hasWaited) host?.waits(false); }
    const { megabytes, mostMemory } = sizes();
    const child = new EngineProcess(config, "git", { ...(machine ? { machine } : {}), megabytes });
    let isLate = false;
    /** What the core itself refused. It is told as it is, and the program hears nothing of it. */
    let refused: UserError | undefined;
    let written = 0;
    const over = new AbortController();
    const stop = () => { over.abort(); void child.kill(); };
    const timer = setTimeout(() => { isLate = true; stop(); }, host ? gitWithin.online : place.root.commands === "read" ? gitWithin.offered : gitWithin.own);
    signal?.addEventListener("abort", stop, { once: true });
    if (signal?.aborted) stop();
    try {
      await child.limit({ mostMemory });
      const files: AnswerPlace = { folder: "/workspace", files: null, roots: () => (from ? [place.root, from] : [place.root]), caller: "git" };
      const { value, refusal } = await child.send({ type: "start", role: "git", git: job, folder: "/workspace", environment: {}, limits }, { ask: async (ask, bytes) => {
        try {
          if ("path" in ask) {
            if (ask.what === "write" && (written += bytes.length) > mostWritten) throw new UserError("unavailable", `That is larger than a workspace may be (${(mostWritten / 1e9).toFixed(1)} GB).`);
            return await answerFile(ask, bytes, files, limits.fileBytes);
          }
          if (ask.what !== "host" || !host || ask.service !== wanted) throw new Error(`It wanted something that "${job.do}" does not need.`);
          return { value: null, bytes: await host.request(ask.step, ask.service, bytes, over.signal) };
        } catch (error) { if (error instanceof UserError && !(error instanceof FileError)) refused = error; throw error; }
      } });
      if (refusal) throw new UserError(refusal.code, refusal.message);
      const result = gitResults[job.do].safeParse(value);
      if (!result.success) throw new EngineEnded("fault", `Its result for "${job.do}" does not fit.`);
      return result.data as GitResult<Job["do"]>;
    } catch (error) {
      if (!(error instanceof EngineEnded)) throw error;
      if (isLate) throw new UserError("unavailable", host ? gitSays.tooLarge : "Git took too long, so it was stopped.");
      if (refused) throw refused;
      if (error.why === "stopped") throw new UserError("unavailable", "This was stopped.");
      if (error.why === "memory") throw new UserError("unavailable", "Git needed too much memory for this repository, so it was stopped.");
      log(`Built-in git: "${job.do}" ended early. ${error.message}`);
      throw new UserError("unavailable", "Git stopped because of an internal error.");
    } finally { clearTimeout(timer); signal?.removeEventListener("abort", stop); over.abort(); await child.kill(); giveBack(); }
  };
}

const startOf = ({ name, args, stdin, folder, environment }: Extract<EngineAsk, { what: "program" }>, within: EngineLimits): EngineStart & { role: "python" } => ({ type: "start", role: "python", args: [name, ...args], stdin, folder, environment, limits: within });
/** Answers what Python asks for: the files of the place, the letters to draw with, and packages. */
const forPython = (place: EnginePlace, packages: Packages) => async (ask: EngineAsk, bytes: Uint8Array): Promise<Answer> => {
  if (ask.what === "program") throw new Error("Python starts no program.");
  if (ask.what === "package") return packages.read(ask.name);
  if (ask.what === "host") throw new Error("Python talks to no git host.");
  return answerFile(ask, bytes, { ...place, roots: (path) => [...place.roots(path), fonts] }, limits.fileBytes);
};

/** Names in the workspace that a command may not change, by their whole path. */
const closedTo = (folder: string) => protectedNames.filter((name) => !name.startsWith(".git/")).map((name) => `${folder}/${name}`);
/**
 * One "git" of a command, in a process of its own. It has the files of the command, and what git keeps in `.git` besides, but nothing there that
 * could run something later. It gets no git host: asking for one ends it.
 */
async function gitWords(child: EngineProcess, { args, folder }: Extract<EngineAsk, { what: "program" }>, place: EnginePlace, within: EngineLimits): Promise<EngineAnswer<"program">> {
  await child.limit({ mostMemory: sizes().mostMemory });
  const author = place.author?.();
  const { value, refusal } = await child.send({ type: "start", role: "git", git: { do: "words", args, closed: closedTo(place.folder), ...(author ? { author } : {}) }, folder, environment: {}, limits: within }, { ask: async (ask, bytes) => {
    if (!("path" in ask)) throw new Error("A command talks to no git host.");
    return answerFile(ask, bytes, { folder: place.folder, files: place.files, roots: (path) => place.roots(path), caller: "runner" }, within.fileBytes);
  } });
  if (refusal) return { exitCode: 1, output: "", errors: Buffer.from(`${refusal.message}\n`).toString("latin1") };
  const result = gitResults.words.safeParse(value);
  if (!result.success) throw new EngineEnded("fault", "Its result for a command does not fit.");
  const { exitCode, output } = result.data;
  return { exitCode, output, errors: "" };
}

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
      try { return await this.#interpret(command, options, signal); } finally { giveBack(); this.#shell.pythons.prepare(); }
    } catch (error) {
      if (error instanceof EngineEnded) return { exitCode: null, output: "", timedOut: false, stopped: true };
      throw error;
    } finally { this.#running.delete(end); over.resolve(); }
  }
  async #interpret(command: string, options: CommandOptions, signal: AbortSignal): Promise<CommandResult & { folder?: string; environment?: Record<string, string> }> {
    const { config, machine, packages, pythons, log } = this.#shell;
    const { megabytes, mostMemory } = sizes();
    const timeMs = Math.min(options.timeoutMs ?? longestMs, longestMs);
    const child = new EngineProcess(config, "shell", { ...(machine ? { machine } : {}), megabytes });
    // One serves every Python program of this command and no other.
    let python: EngineProcess | undefined;
    let git: EngineProcess | undefined;
    let ended: EngineEnded | undefined;
    let shown = "";
    let timedOut = false;
    const stop = () => { void child.kill(); void python?.kill(); void git?.kill(); };
    const live = (text: string) => { if (shown.length < limits.outputBytes) { shown += text; options.onOutput?.(text); } };
    const program = async (ask: Extract<EngineAsk, { what: "program" }>): Promise<Answer> => {
      try {
        if (ask.name === "git") {
          git = new EngineProcess(config, "git", { ...(machine ? { machine } : {}), megabytes });
          return { value: await gitWords(git, ask, this.#place, { ...limits, timeMs }) };
        }
        python ??= await pythons.take();
        if (signal.aborted || timedOut) throw new EngineEnded("stopped", "It was stopped.");
        const done = await python.send(startOf(ask, { ...limits, timeMs }), { ask: forPython(this.#place, packages), live });
        return { value: { exitCode: done.exitCode, output: done.output, errors: done.errors ?? "" } satisfies EngineAnswer<"program"> };
      } catch (error) { if (error instanceof EngineEnded) ended = error; throw error; } finally { if (ask.name === "git") await git?.kill(); }
    };
    const timer = setTimeout(() => { timedOut = true; stop(); }, timeMs);
    signal.addEventListener("abort", stop, { once: true });
    if (signal.aborted) stop();
    try {
      await child.limit({ mostMemory });
      const done: EngineDone = await child.send({
        type: "start", role: "shell", command, folder: options.folder ?? this.#place.folder, environment: { HOME: "/tmp", LANG: "C.UTF-8", ...options.environment }, limits: { ...limits, timeMs },
      }, {
        ask: async (ask, bytes) => {
          if (ask.what === "program") return program(ask);
          if (!("path" in ask)) throw new Error("The shell needs only files and programs.");
          return answerFile(ask, bytes, this.#place, limits.fileBytes);
        },
        live,
      });
      return { exitCode: done.exitCode, output: done.output, timedOut: false, stopped: false, folder: done.folder, environment: done.environment };
    } catch (caught) {
      // When Python ended, the shell did only because of it.
      const error = ended ?? caught;
      if (!(error instanceof EngineEnded)) throw error;
      if (timedOut || error.why === "stopped") return { exitCode: null, output: shown, timedOut, stopped: !timedOut };
      if (error.why === "fault") log(`Built-in shell: a command ended early. ${error.message}`);
      return { exitCode: 1, output: [shown.trimEnd(), wordsFor(error.why)].filter(Boolean).join("\n"), timedOut: false, stopped: false };
    } finally {
      clearTimeout(timer);
      signal.removeEventListener("abort", stop);
      await Promise.all([child.kill(), python?.kill(), git?.kill()]);
    }
  }
  /** Python files with the process that waits, if one does, and shell files with the shell itself. Never waits for its turn. */
  async parses(path: string, text: string, signal: AbortSignal): Promise<string | undefined> {
    const { config, machine, packages, pythons, turns } = this.#shell;
    const kind = /\.(py|sh|bash)$/i.exec(path)?.[1]?.toLowerCase();
    if (!kind || this.status().engine !== "built-in") return undefined;
    const giveBack = turns.takeNow(this.#place.userId);
    if (!giveBack) return undefined;
    const child = kind === "py" ? pythons.takeWaiting() : new EngineProcess(config, "shell", { ...(machine ? { machine } : {}), megabytes: sizes().megabytes });
    const stop = () => void child?.kill();
    const timer = setTimeout(stop, 15_000);
    signal.addEventListener("abort", stop, { once: true });
    if (signal.aborted) stop();
    try {
      if (!child) return undefined;
      const place = { folder: "/", environment: {}, limits: { ...limits, timeMs: 15_000 } };
      if (kind !== "py") await child.limit({ mostMemory: sizes().mostMemory });
      const done = await child.send(kind === "py" ? { type: "start", role: "python", args: ["python3", "-c", check, path], stdin: Buffer.from(text).toString("latin1"), ...place } : { type: "start", role: "shell", command: `set -n; ${text}`, ...place }, { ask: kind === "py" ? forPython(nothing, packages) : async (ask, bytes) => {
        if (!("path" in ask)) throw new Error("Nothing is run to see whether a file parses.");
        return answerFile(ask, bytes, nothing, 0);
      } });
      return done.exitCode === 0 ? undefined : (done.output + Buffer.from(done.errors ?? "", "latin1").toString()).trim().split("\n").slice(-6).join("\n").slice(0, 800) || undefined;
    } catch (error) {
      if (error instanceof EngineEnded) return undefined;
      throw error;
    } finally {
      clearTimeout(timer);
      signal.removeEventListener("abort", stop);
      await child?.kill();
      giveBack();
      if (kind === "py" && child) pythons.prepare();
    }
  }
  async close(): Promise<void> { await Promise.all([...this.#running].map((end) => end())); }
}

type Checked = { ok: true; filtered: boolean } | { ok: false; reason: string };
/** Starts it, sets its limits, has it interpret something and write a file, and has it try to get out in three ways, which must all fail. A program that is there is no evidence. */
async function checkBuiltIn(config: EngineConfig, packages: Packages, pythons: Pythons, machine?: Machine): Promise<Checked> {
  if (process.platform !== "linux" && !machine) return { ok: false, reason: "The built-in shell runs only on Linux, inside the server container." };
  // The limit on processes does not hold for root.
  if (process.getuid?.() === 0) return { ok: false, reason: "The built-in shell does not run where the server runs as root." };
  const folder = mkdtempSync(join(tmpdir(), "nh-shell-"));
  const child = new EngineProcess(config, "check", machine ? { machine } : {});
  let python: EngineProcess | undefined;
  const timer = setTimeout(() => { void child.kill(); void python?.kill(); }, 90_000);
  try {
    const host = join(folder, "workspace");
    mkdirSync(host);
    const place = { folder: "/workspace", files: null, roots: () => [{ inside: "/workspace", host, writable: true }] } as unknown as EnginePlace;
    await child.limit({ mostMemory: sizes().mostMemory });
    const done = await child.send({ type: "start", role: "check", command: "echo $((6 * 7)) > checked; cat checked", folder: "/workspace", environment: {}, limits: { ...limits, timeMs: 30_000 } }, { ask: async (ask, bytes) => {
      if (!("path" in ask)) throw new Error("The check needs only files.");
      return answerFile(ask, bytes, place, limits.fileBytes);
    } });
    if (done.errors) return { ok: false, reason: `The built-in shell could ${done.errors} by itself on this host.` };
    if (done.output !== "42\n" || readFileSync(join(host, "checked"), "utf8") !== "42\n") return { ok: false, reason: `The built-in shell does not work on this host: ${done.output.trim().slice(0, 200) || "no output"}` };
    python = await pythons.take();
    const calculated = await python.send(startOf({ type: "ask", what: "program", name: "python3", args: ["-c", "print(6*7)"], stdin: "", folder: "/workspace", environment: {} }, limits), { ask: forPython(place, packages) });
    if (calculated.output !== "42\n") return { ok: false, reason: `Python does not work in the built-in shell on this host: ${(calculated.errors ?? "").trim().split("\n").at(-1)?.slice(0, 200) || "no output"}` };
    return { ok: true, filtered: child.filtered && python.filtered };
  } catch (error) {
    return { ok: false, reason: `The built-in shell could not start on this host: ${(error as Error).message}` };
  } finally { clearTimeout(timer); await Promise.all([child.kill(), python?.kill()]); rmSync(folder, { recursive: true, force: true }); }
}

export type BuiltInSource = EngineSource & {
  check: () => Promise<void>; close: () => Promise<void>;
  /** The server's own git, whether or not commands may run. Undefined where the check failed. */
  git: () => GitRunner | undefined;
};
/** The built-in shell of this server, for every conversation. `mayRun` is asked at each command, `whyNoSandbox` says why there is need of it. */
export function builtInSource(options: { config: EngineConfig; mayRun: () => boolean; whyNoSandbox: () => string; log: (line: string) => void; machine?: Machine; atOnce?: number; keepsPython?: boolean }): BuiltInSource {
  const { config, mayRun, whyNoSandbox, log, machine } = options;
  let checked: Checked = { ok: false, reason: "The built-in shell has not been checked yet." };
  const packages = new Packages(config);
  const pythons = new Pythons(() => new EngineProcess(config, "python", { ...(machine ? { machine } : {}), megabytes: sizes().megabytes, packages }), options.keepsPython ?? memory() >= 4000 * megabyte);
  const shell: Shell = { config, turns: new Turns(options.atOnce ?? (availableParallelism() <= 4 ? 1 : 2)), packages, pythons, log, ...(machine ? { machine } : {}) };
  const status = (): CommandStatus => {
    const nothing = { background: false, network: false, device: null };
    if (!mayRun()) return { engine: "none", reason: switchedOff, ...nothing };
    if (!checked.ok) return { engine: "none", reason: checked.reason, ...nothing };
    return { engine: "built-in", reason: [whyNoSandbox(), checked.filtered ? "" : "This kernel has no system call filter either, so the guard rail is weaker."].filter(Boolean).join(" "), ...nothing };
  };
  const git = gitRunner(config, () => checked.ok, log, machine);
  return {
    git: () => (checked.ok ? git : undefined),
    status, open: (place) => new BuiltInEngine(shell, place, status),
    close: () => pythons.close(true),
    check: async () => {
      checked = await checkBuiltIn(config, packages, pythons, machine);
      log(checked.ok ? `Built-in shell: ready${checked.filtered ? "" : ", without a system call filter"}` : `Built-in shell: not available (${checked.reason})`);
    },
  };
}

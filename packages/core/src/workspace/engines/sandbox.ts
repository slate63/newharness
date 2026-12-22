import type { ChildProcess } from "node:child_process";
import { createWriteStream, lstatSync, mkdirSync, rmSync } from "node:fs";
import { join, posix } from "node:path";
import type { CommandStatus } from "@newharness/protocol";
import { runSandboxed, type SandboxPolicy, type SandboxStatus, spawnSandboxed } from "@newharness/sandbox";
import { UserError } from "../../errors.ts";
import { limitOf, mayWrite, mayWriteAll, mayWriteBelow } from "../../helpers/scope.ts";
import { now } from "../../storage/ids.ts";
import { isProtected, namesInside, protectedNames, quiet } from "../files.ts";
import type { CommandResult } from "../workspace.ts";
import { type BackgroundState, cannotRun, type CommandEngine, type CommandOptions, type CommandsOf, type EnginePlace } from "./engine.ts";

const largestBackgroundOutput = 200 * 1024 * 1024;

/** The most single files a helper's commands can be given; any beyond that stay read-only for commands. */
const mostOwnPaths = 200;

/** How many running commands hold each thing by its name. */
class Held {
  readonly #counts = new Map<string, number>();
  has(name: string): boolean { return this.#counts.has(name); }
  add(name: string): void { this.#counts.set(name, (this.#counts.get(name) ?? 0) + 1); }
  drop(name: string): void { const left = (this.#counts.get(name) ?? 1) - 1; if (left) this.#counts.set(name, left); else this.#counts.delete(name); }
}
/** Files and folders that commands which run now have mounted one by one, on this machine. Any conversation may write to them meanwhile. */
const mounted = new Held();
export const isMounted = (host: string): boolean => mounted.has(host);
/** Workspaces in which a command runs now, in the foreground or in the background, whichever conversation started it. */
const busy = new Held();
export const runsInSandbox = (workspaceId: string): boolean => busy.has(workspaceId);

const workspaceRoot = (place: EnginePlace) => place.roots().find((entry) => entry.inside === place.folder);

/** The files and folders a helper's commands may write, as they are now. Links are left out when they are opened. */
function ownPaths(place: EnginePlace, files: readonly string[]): string[] {
  const root = workspaceRoot(place);
  const found: string[] = [];
  // Looking holds up everyone on the server, so it ends; what was not reached stays read-only.
  const until = Date.now() + 500;
  const walk = (host: string, folder: string) => {
    for (const entry of namesInside(host, join(host, folder))) {
      const inner = posix.join(folder, entry).replace(/\/$/, "");
      if (isProtected(inner) || entry === "node_modules/" || found.length >= mostOwnPaths || Date.now() > until) continue;
      if (entry.endsWith("/") ? mayWriteAll(files, inner) : mayWrite(files, inner)) found.push(posix.join(place.folder, inner));
      else if (entry.endsWith("/") && mayWriteBelow(files, inner)) walk(host, inner);
    }
  };
  if (root && files.length) walk(root.host, "");
  return found;
}
async function policyFor(place: EnginePlace, environment?: Record<string, string>, changing = true): Promise<SandboxPolicy> {
  const egressSocket = await place.egressSocket();
  const own = place.files && (changing ? ownPaths(place, place.files) : []);
  return {
    mounts: place.roots().map((root) => (own && root.inside === place.folder ? { ...root, writable: false } : root)), ...(own ? { writablePaths: own } : {}), workingDirectory: place.folder, home: "/tmp",
    protectedPaths: protectedNames.map((name) => posix.join(place.folder, name)), ...(environment ? { environment } : {}), ...(egressSocket ? { egressSocket } : {}),
  };
}

/** A program of our own that only looks, such as a search. It is confined like any command: the files it reads are the user's, and may be hostile. */
export async function lookInSandbox(place: EnginePlace, command: string[], options: { timeoutMs: number; signal: AbortSignal; maxBytes: number }): Promise<string> {
  return (await runSandboxed(await policyFor(place, undefined, false), command, options)).output;
}

type Background = { command: string; child: ChildProcess; outputPath: string; exitCode: number | null; running: boolean; startedAt: string; endedAt: string | null };

class SandboxEngine implements CommandEngine {
  readonly longestMs = 120_000;
  readonly #place: EnginePlace;
  readonly #status: () => CommandStatus;
  readonly #background = new Map<string, Background>();
  #next = 1;
  constructor(place: EnginePlace, status: () => CommandStatus) { this.#place = place; this.#status = status; }
  status(): CommandStatus { return this.#status(); }

  #refuseWithoutSandbox(): void { const status = this.status(); if (status.engine === "none") throw cannotRun(status); }
  /**
   * Until `release` is called, the workspace counts as one in which a command runs, and the files the command has mounted by name are written
   * in place: a new file in their place would not be the one it sees. `before` are the protected files that were there already.
   */
  async #prepare(environment?: Record<string, string>): Promise<{ policy: SandboxPolicy; before: Set<string>; release: () => void }> {
    const root = workspaceRoot(this.#place);
    const held: (() => void)[] = [];
    const hold = (what: Held, name: string) => { what.add(name); held.push(() => what.drop(name)); };
    const release = () => { for (const drop of held.splice(0)) drop(); };
    try {
      if (this.#place.workspaceId !== null) hold(busy, this.#place.workspaceId);
      // What a person was still allowed to save is on the disk first. Otherwise it could take the place of a mounted file, or count as made by the command.
      if (root) await quiet(root.host);
      const before = this.#protectedNow();
      const policy = await policyFor(this.#place, environment);
      if (root) for (const path of policy.writablePaths ?? []) hold(mounted, join(root.host, posix.relative(this.#place.folder, path)));
      return { policy, before, release };
    } catch (error) { release(); throw error; }
  }
  /** Protected files that do not exist cannot be mounted over, so any a command makes are removed. */
  #protectedNow(): Set<string> {
    const root = workspaceRoot(this.#place);
    return new Set(protectedNames.filter((name) => root && lstatSync(join(root.host, name), { throwIfNoEntry: false })));
  }
  #removeNewProtected(before: Set<string>): string[] {
    const root = workspaceRoot(this.#place);
    if (!root) return [];
    // A repository the command itself created is ordinary; its hooks and config are never used by the server.
    const made = [...this.#protectedNow()].filter((name) => !before.has(name) && !name.startsWith(".git/"));
    for (const name of made) rmSync(join(root.host, name), { recursive: true, force: true });
    return made;
  }

  async run(command: string, options: CommandOptions): Promise<CommandResult> {
    this.#refuseWithoutSandbox();
    const { files } = this.#place;
    const { policy, before, release } = await this.#prepare(options.environment);
    try {
      const result = await runSandboxed(policy, ["/bin/bash", "-c", command], { timeoutMs: options.timeoutMs ?? this.longestMs, signal: options.signal, ...(options.onOutput ? { onOutput: options.onOutput } : {}) });
      // A limited helper cannot have made any, and must not remove what someone else just did.
      const removed = files ? [] : this.#removeNewProtected(before);
      const blocked = files && result.exitCode !== 0 && /Read-only file system|EROFS|Device or resource busy|EBUSY/i.test(result.output);
      const note = removed.length ? `\n[Removed because it is protected: ${removed.join(", ")}]` : blocked ? `\n[${limitOf(files)} Commands can also write in /tmp.${files.length ? " Use write to make a file or to replace one." : ""}]` : "";
      return { exitCode: result.exitCode, output: result.output + (result.truncated ? "\n[Output stopped being recorded after 8 MB]" : "") + note, timedOut: result.timedOut, stopped: options.signal.aborted };
    } finally { release(); }
  }

  async runInBackground(command: string): Promise<{ handle: string; outputPath: string }> {
    this.#refuseWithoutSandbox();
    if ([...this.#background.values()].filter((entry) => entry.running).length >= 5) throw new UserError("refused", "Five background commands are already running. Stop one first.");
    const handle = `bg${this.#next++}`;
    mkdirSync(this.#place.spillFolder, { recursive: true });
    const outputPath = `/spill/${handle}.txt`;
    const file = createWriteStream(join(this.#place.spillFolder, `${handle}.txt`));
    const { policy, release } = await this.#prepare();
    let child: ChildProcess;
    try { child = spawnSandboxed(policy, ["/bin/bash", "-c", command]); } catch (error) { release(); throw error; }
    const entry: Background = { command, child, outputPath, exitCode: null, running: true, startedAt: now(), endedAt: null };
    let written = 0;
    const collect = (chunk: Buffer) => { written += chunk.length; if (written < largestBackgroundOutput) file.write(chunk); };
    child.stdout?.on("data", collect);
    child.stderr?.on("data", collect);
    child.once("close", (code) => { release(); entry.running = false; entry.exitCode = code; entry.endedAt = now(); file.end(); });
    this.#background.set(handle, entry);
    return { handle, outputPath };
  }
  async stopBackground(handle: string): Promise<boolean> {
    const entry = this.#background.get(handle);
    if (!entry?.running) return false;
    await new Promise<void>((resolve) => { entry.child.once("close", () => resolve()); entry.child.kill("SIGKILL"); });
    return true;
  }
  background(): BackgroundState[] { return [...this.#background].map(([handle, { child: _child, ...entry }]) => ({ handle, ...entry })); }
  async close(): Promise<void> { await Promise.all([...this.#background.keys()].map((handle) => this.stopBackground(handle))); }
}

/** The command sandbox of this machine, for every conversation. `sandbox` is asked each time. */
export function sandboxSource(sandbox: () => SandboxStatus) {
  const status = (_space: unknown = null, of: CommandsOf = null): CommandStatus => {
    const found = sandbox();
    // A chat's commands never get a host.
    return found.available ? { engine: "sandbox", reason: "", background: true, network: of?.kind !== "chat", device: null } : { engine: "none", reason: found.reason, background: false, network: false, device: null };
  };
  return { status, open: (place: EnginePlace): CommandEngine => new SandboxEngine(place, () => status(null, { kind: place.workspaceId === null ? "chat" : "agent", workspaceId: place.workspaceId })) };
}

import type { ChildProcess } from "node:child_process";
import { createWriteStream, lstatSync, mkdirSync, rmSync } from "node:fs";
import { join, posix } from "node:path";
import type { Duplex } from "node:stream";
import { finished } from "node:stream/promises";
import type { CommandStatus } from "@newharness/protocol";
import { endSandboxed, type Mount, runSandboxed, type SandboxPolicy, type SandboxStatus, spawnSandboxed } from "@newharness/sandbox";
import { UserError } from "../../errors.ts";
import { limitOf, mayWrite, mayWriteAll, mayWriteBelow } from "../../helpers/scope.ts";
import { newId, now } from "../../storage/ids.ts";
import type { TerminalSource } from "../../terminals/terminals.ts";
import type { By } from "../../workfiles/kept.ts";
import type { Doors } from "../door.ts";
import { isProtected, namesInside, protectedNames, quiet } from "../files.ts";
import { noGuard, protectedNow, removeMade, setAside, type StandingNames, standingNames } from "../protected.ts";
import { type PortWatch, watchPorts } from "../ports.ts";
import { openSandboxed } from "../terminal-source.ts";
import type { CommandResult, Root } from "../workspace.ts";
import { type BackgroundState, cannotRun, type CommandEngine, type CommandOptions, type CommandsOf, type EnginePlace, type StoppedBy } from "./engine.ts";

/** So that programs draw as they do on any other terminal. Commands of the assistant keep a plain one. */
const screen = { TERM: "xterm-256color", COLORTERM: "truecolor" };
const removedLine = (paths: readonly string[]) => (paths.length ? `Removed because it is protected: ${paths.join(", ")}` : "");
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
/** Workspaces in which a person has a terminal open, also one where only the shell waits. */
const shells = new Held();
export const terminalInSandbox = (workspaceId: string): boolean => shells.has(workspaceId);

const rootIn = (place: EnginePlace, roots: readonly Root[]) => roots.find((entry) => entry.inside === place.folder);
/** What a command gets in place of the system's words, when it tried to write where commands only read. */
const onlyReads = "[Commands cannot write in this folder. Use edit or write.]";
const refusedWrite = /Read-only file system|EROFS/i;

/** The files and folders a helper's commands may write, as they are now. Links are left out when they are opened. */
function ownPaths(place: EnginePlace, root: Root | undefined, files: readonly string[]): string[] {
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
/** What tells git in the sandbox whose name a commit carries. Nothing: the sandbox's own, which is the assistant's. */
export function authorOf(place: EnginePlace): Record<string, string> {
  const author = place.author?.();
  return author ? { GIT_AUTHOR_NAME: author.name, GIT_AUTHOR_EMAIL: author.email, GIT_COMMITTER_NAME: author.name, GIT_COMMITTER_EMAIL: author.email } : {};
}
/** A folder that others can put a link in place of is opened once and mounted by what was opened. */
const mountOf = ({ host, inside, writable, commands, person }: Root, limited: boolean): Mount =>
  ({ host, inside, writable: commands !== "read" && writable && !limited, ...(commands === "read" || person ? { noLink: true as const } : {}) });
async function policyFor(place: EnginePlace, environment?: Record<string, string>, changing = true, network = true): Promise<SandboxPolicy> {
  const egressSocket = network ? await place.egressSocket() : undefined;
  const roots = place.roots();
  const root = rootIn(place, roots);
  const own = root?.commands === "read" || !place.files ? undefined : changing ? ownPaths(place, root, place.files) : [];
  return {
    mounts: roots.map((each) => mountOf(each, own !== undefined && each === root)), ...(own ? { writablePaths: own } : {}), workingDirectory: place.folder, home: "/tmp",
    protectedPaths: protectedNames.map((name) => posix.join(place.folder, name)), ...(environment ? { environment } : {}), ...(egressSocket ? { egressSocket } : {}),
  };
}

/** A program of our own that only looks, such as a search. It is confined like any command: the files it reads are the user's, and may be hostile. */
export async function lookInSandbox(place: EnginePlace, command: string[], options: { timeoutMs: number; signal: AbortSignal; maxBytes: number }): Promise<string> {
  return (await runSandboxed(await policyFor(place, undefined, false), command, options)).output;
}

/** `over`: it has ended, and what it printed is saved. */
type Background = Omit<BackgroundState, "handle"> & { child: ChildProcess; over: Promise<void>; door?: OwnDoor };
/** `key` is its name among all doors of the server. */
type OwnDoor = { key: string; doors: Doors; policy: NonNullable<SandboxPolicy["door"]> };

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
  async #prepare(environment?: Record<string, string>, network = true, as: Held = busy): Promise<{ policy: SandboxPolicy; root: Root | undefined; before: Set<string>; standing: StandingNames | undefined; release: () => void }> {
    const root = rootIn(this.#place, this.#place.roots());
    const held: (() => void)[] = [];
    const hold = (what: Held, name: string) => { what.add(name); held.push(() => what.drop(name)); };
    const release = () => { for (const drop of held.splice(0)) drop(); };
    try {
      if (this.#place.workspaceId !== null) hold(as, this.#place.workspaceId);
      // What a person was still allowed to save is on the disk first. Otherwise it could take the place of a mounted file, or count as made by the command.
      if (root) await quiet(root.host);
      const before = this.#protectedNow(root);
      const standing = root?.person ? await standingNames(root.host) : undefined;
      const given = { ...authorOf(this.#place), ...environment };
      const policy = await policyFor(this.#place, Object.keys(given).length ? given : undefined, true, network);
      if (root) for (const path of policy.writablePaths ?? []) hold(mounted, join(root.host, posix.relative(this.#place.folder, path)));
      return { policy, root, before, standing, release };
    } catch (error) { release(); throw error; }
  }
  /** Protected files that do not exist cannot be mounted over, so any a command makes are removed. */
  #protectedNow(root: Root | undefined): Set<string> {
    return new Set(protectedNames.filter((name) => root && lstatSync(join(root.host, name), { throwIfNoEntry: false })));
  }
  #removeNewProtected(root: Root | undefined, before: Set<string>): string[] {
    // Where commands only read, whatever is new was made by somebody else.
    if (!root || root.commands === "read") return [];
    // A repository the command itself created is ordinary; its hooks and config are never used by the server.
    const made = [...this.#protectedNow(root)].filter((name) => !before.has(name) && !name.startsWith(".git/"));
    for (const name of made) rmSync(join(root.host, name), { recursive: true, force: true });
    return made;
  }

  /**
   * The same for what can run for hours, while others put protected files there too. What this gives is asked once it has ended, and says what was
   * removed, or "". A limited helper removes nothing.
   */
  async #watch(root: Root | undefined, by: By): Promise<() => Promise<string>> {
    if (!root || root.commands === "read" || !root.writable || this.#place.files) return async () => "";
    if (root.person) {
      const standing = await standingNames(root.host);
      return () => setAside(root.host, standing);
    }
    const guard = (this.#place.guard ?? noGuard)();
    try {
      const before = await protectedNow(root.host);
      return async () => { try { return removedLine(await removeMade(root.host, before, guard, by)); } finally { guard.end(); } };
    } catch (error) { guard.end(); throw error; }
  }

  /**
   * A door for one command of agent work, where the server has doors at all. A command that others wait for gets one only when there is a port of
   * another command to offer it.
   */
  async #door(isBackground: boolean): Promise<OwnDoor | undefined> {
    const { userId, workspaceId, conversationId } = this.#place;
    const doors = this.#place.doors?.();
    if (!doors || workspaceId === null || conversationId === null) return undefined;
    const group = JSON.stringify([userId, workspaceId, conversationId]);
    if (!isBackground && !doors.portsOf(group).length) return undefined;
    const key = newId();
    return { key, doors, policy: await doors.make(key, group) };
  }

  /** The same for a terminal. It is a group of its own and shares no port, so no command of the assistant is ever offered what a person started there. */
  async #terminalDoor(id: string): Promise<OwnDoor | undefined> {
    const { userId, workspaceId } = this.#place;
    const doors = this.#place.doors?.();
    if (!doors || workspaceId === null) return undefined;
    const key = newId();
    return { key, doors, policy: await doors.make(key, JSON.stringify([userId, workspaceId, "terminal", id])) };
  }

  async run(command: string, options: CommandOptions): Promise<CommandResult> {
    this.#refuseWithoutSandbox();
    const { files } = this.#place;
    const { policy, root, before, standing, release } = await this.#prepare(options.environment, options.network !== false);
    let door: OwnDoor | undefined;
    try {
      // One that may reach nothing reaches no other command either.
      if (options.network !== false) door = await this.#door(false);
      const result = await runSandboxed(door ? { ...policy, door: door.policy } : policy, ["/bin/bash", "-c", command], { timeoutMs: options.timeoutMs ?? this.longestMs, signal: options.signal, ...(options.onOutput ? { onOutput: options.onOutput } : {}) });
      // A limited helper cannot have made any, and must not remove what someone else just did.
      const removed = files ? "" : root && standing ? await setAside(root.host, standing) : removedLine(this.#removeNewProtected(root, before));
      const isRead = root?.commands === "read" && refusedWrite.test(result.output);
      const blocked = root?.commands !== "read" && files && result.exitCode !== 0 && /Read-only file system|EROFS|Device or resource busy|EBUSY/i.test(result.output);
      const note = isRead ? `\n${onlyReads}` : removed ? `\n[${removed}]` : blocked ? `\n[${limitOf(files)} Commands can also write in /tmp.${files.length ? " Use write to make a file or to replace one." : ""}]` : "";
      return { exitCode: result.exitCode, output: result.output + (result.truncated ? "\n[Output stopped being recorded after 8 MB]" : "") + note, timedOut: result.timedOut, stopped: options.signal.aborted };
    } finally { door?.doors.close(door.key); release(); }
  }

  async runInBackground(command: string): Promise<{ handle: string; outputPath: string }> {
    this.#refuseWithoutSandbox();
    if ([...this.#background.values()].filter((entry) => entry.running).length >= 5) throw new UserError("refused", "Five background commands are already running. Stop one first.");
    const handle = `bg${this.#next++}`;
    mkdirSync(this.#place.spillFolder, { recursive: true });
    const outputPath = `/spill/${handle}.txt`;
    const file = createWriteStream(join(this.#place.spillFolder, `${handle}.txt`));
    // Listened to from the start: a full disk costs the output, not the server.
    const saved = finished(file).catch(() => undefined);
    const { policy, root, release } = await this.#prepare();
    let child: ChildProcess;
    let removeNew: () => Promise<string> = async () => "";
    let door: OwnDoor | undefined;
    let watch: PortWatch | undefined;
    const closeDoor = () => { watch?.end(); door?.doors.close(door.key); };
    try {
      door = await this.#door(true);
      removeNew = await this.#watch(root, { who: "assistant", conversationId: this.#place.conversationId });
      child = spawnSandboxed(door ? { ...policy, door: door.policy } : policy, ["/bin/bash", "-c", command]);
    } catch (error) { closeDoor(); await removeNew(); release(); file.end(); throw error; }
    const over = new Promise<void>((resolve) => {
      child.once("close", async (code) => {
        closeDoor();
        entry.exitCode = code;
        entry.endedAt = now();
        const removed = await removeNew().catch(() => "");
        release();
        file.end(removed ? `\n[${removed}]\n` : "");
        // Whoever learns that it has ended reads its output next.
        void saved.then(() => { entry.running = false; resolve(); this.#place.ended?.(); });
      });
    });
    const entry: Background = { command, child, over, outputPath, exitCode: null, running: true, startedAt: now(), endedAt: null, ...(door ? { door } : {}) };
    if (door) {
      const { key, doors } = door;
      watch = watchPorts(async (port) => { const socket = await doors.connect(key, port); socket?.destroy(); return socket !== undefined; }, (port) => { doors.share(key, port); this.#place.port?.(handle, port); });
    }
    let written = 0;
    const collect = (chunk: Buffer) => { watch?.heard(chunk.toString("latin1")); written += chunk.length; if (written < largestBackgroundOutput) file.write(chunk); };
    child.stdout?.on("data", collect);
    child.stderr?.on("data", collect);
    this.#background.set(handle, entry);
    return { handle, outputPath };
  }
  async stopBackground(handle: string, by: StoppedBy = "assistant"): Promise<boolean> {
    const entry = this.#background.get(handle);
    if (!entry?.running) return false;
    // Between its end and the last of its output nobody stops it any more.
    const stops = entry.endedAt === null;
    if (stops) { entry.stoppedBy = by; endSandboxed(entry.child); }
    await entry.over;
    return stops;
  }
  async openPort(handle: string, port: number): Promise<Duplex | undefined> {
    const door = this.#background.get(handle)?.door;
    return door?.doors.connect(door.key, port);
  }
  async openTerminal(id: string, cols: number, rows: number): Promise<TerminalSource> {
    this.#refuseWithoutSandbox();
    const { policy, root, release } = await this.#prepare(screen, true, shells);
    let removeNew: () => Promise<string> = async () => "";
    let door: OwnDoor | undefined;
    try {
      door = await this.#terminalDoor(id);
      removeNew = await this.#watch(root, { who: "person", conversationId: null });
    } catch (error) { door?.doors.close(door.key); release(); throw error; }
    if (!door) return openSandboxed(policy, { cols, rows }, async () => this.#afterTerminal(removeNew, release));
    const { key, doors } = door;
    // Only ports that were printed here are tried. A person can also name one.
    const watch = watchPorts(async (port) => { const socket = await doors.connect(key, port); socket?.destroy(); return socket !== undefined; }, (port) => this.#place.port?.(id, port), []);
    const source = await openSandboxed({ ...policy, door: door.policy }, { cols, rows }, async () => { watch.end(); doors.close(key); return this.#afterTerminal(removeNew, release); }, (bytes) => watch.heard(Buffer.from(bytes).toString("latin1")));
    return { ...source, openPort: (port) => doors.connect(key, port) };
  }
  async #afterTerminal(removeNew: () => Promise<string>, release: () => void): Promise<string> {
    try { return await removeNew(); } finally { release(); }
  }
  background(): BackgroundState[] { return [...this.#background].map(([handle, { child: _child, over: _over, door: _door, ...entry }]) => ({ handle, ...entry })); }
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

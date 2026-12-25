import { mkdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import type { Duplex } from "node:stream";
import type { CommandStatus, Terminal } from "@newharness/protocol";
import { notFound, UserError } from "../errors.ts";
import type { Services } from "../server/services.ts";
import { newId } from "../storage/ids.ts";
import type { UserSpace, UserSpaces } from "../users/space.ts";
import { enginesOf } from "../workspace/engines/engines.ts";
import type { GitAuthor } from "../workspace/git/git-work.ts";
import type { Root } from "../workspace/workspace.ts";
import { OutputBuffer } from "./buffer.ts";
import { openLines } from "./lines.ts";

/** What stands behind a terminal: a program in the sandbox, the built-in shell, or a test. A handler gets what came before it was set, too. */
export interface TerminalSource {
  onData(handler: (bytes: Uint8Array) => void): void;
  onBusy(handler: (busy: boolean) => void): void;
  /** `why` is empty when the shell ended by itself. */
  onEnd(handler: (code: number | null, why: string) => void): void;
  /** In a terminal of lines this is one whole line, or the character U+0003 alone. Throws a UserError when it cannot be taken now. */
  write(bytes: Uint8Array): void;
  resize(cols: number, rows: number): void;
  pause(): void;
  resume(): void;
  /** `onEnd` is told once everything is over. */
  end(): void;
  /** A paused connection to a port that a program in it opened. Undefined when nothing answers there. Without this there is no way to one. */
  openPort?(port: number): Promise<Duplex | undefined>;
}
export type OpenSource = (space: UserSpace, workspaceId: string, id: string, size: { cols: number; rows: number }) => Promise<TerminalSource>;

const mostEach = 4;
const mostOnServer = 12;
/** Ended ones a person can still look at. */
const endedKept = 4;
/** With more than this that no page has drawn, the output waits. */
const mostUndrawn = 500 * 1024;
const idleLife = 12 * 3600_000;
const lookEvery = 60_000;
const onlyRead = "This folder can only be read here.";
const pageKey = (id: string) => `terminal:${id}`;

type Held = {
  id: string; userId: string; workspaceId: string; name: string; kind: Terminal["kind"]; cols: number; rows: number; state: Terminal["state"]; busy: boolean; exitCode: number | null; endedWhy: string;
  buffer: OutputBuffer; source?: TerminalSource;
  /** Looks for a page while the output waits. */
  waiting?: NodeJS.Timeout;
  /** The last time it printed something or a page showed it. */
  usedAt: number;
  over: Promise<void>; isOver: () => void;
};
type Parts = Pick<Services, "accounts" | "bus" | "config" | "spaces" | "workspaceManager" | "workspaces">;

/** The terminals that people have open. They belong to a workspace and to no conversation, and no model hears of them. */
export class Terminals {
  readonly #s: Parts;
  readonly #open = new Map<string, Held>();
  #clock: NodeJS.Timeout | undefined;
  #isClosing = false;
  /** Where the shell runs. Tests set another. */
  openSource: OpenSource = (space, workspaceId, id, size) => this.#inEngine(space, workspaceId, id, size);
  /** Told when a terminal of this person has ended, for the previews of what ran in it. */
  programEnded: (userId: string) => void = () => {};
  readonly #author: (space: UserSpace) => GitAuthor | null;
  /** `author`: whose name the commits carry that a person makes in a terminal. Null: the sandbox's own, which is the assistant's. */
  constructor(services: Parts, author: (space: UserSpace) => GitAuthor | null) { this.#s = services; this.#author = author; }

  async open(space: UserSpace, workspaceId: string, cols: number, rows: number): Promise<Terminal> {
    const { workspaceManager, accounts } = this.#s;
    if (!workspaceManager.has(space, workspaceId)) throw notFound("workspace");
    // Throws with its own words when the folder is away or no longer offered to this person.
    workspaceManager.rootFor(space, workspaceId);
    const running = [...this.#open.values()].filter((held) => held.state !== "ended");
    const mine = running.filter((held) => held.userId === space.id);
    if (this.#isClosing) throw new UserError("unavailable", "The server is stopping.");
    if (mine.length >= mostEach) throw new UserError("refused", `You have ${mostEach} terminals open. Close one first.`);
    if (running.length >= mostOnServer) throw new UserError("unavailable", "All terminals of this server are in use.");
    const id = newId();
    const numbers = [...this.#open.values()].filter((held) => held.userId === space.id && held.workspaceId === workspaceId).map((held) => Number(held.name.split(" ").at(-1)));
    const { promise: over, resolve: isOver } = Promise.withResolvers<void>();
    const held: Held = {
      id, userId: space.id, workspaceId, name: `Terminal ${Math.max(0, ...numbers) + 1}`, kind: this.#engineOf(space, workspaceId) === "built-in" ? "lines" : "screen", cols, rows, state: "starting", busy: false, exitCode: null, endedWhy: "", usedAt: Date.now(), over, isOver,
      buffer: new OutputBuffer(({ seq, text }) => this.#s.bus.toOpen(space.id, pageKey(id), { type: "terminal.output", id, seq, text })),
    };
    // It counts from now on, so that several asked for at once stay within the limits.
    this.#open.set(id, held);
    this.#clock ??= setInterval(() => this.#look(), lookEvery).unref();
    let source: TerminalSource;
    try { source = await this.openSource(space, workspaceId, id, { cols, rows }); } catch (error) {
      this.#open.delete(id);
      workspaceManager.closeEgress(pageKey(id));
      isOver();
      throw error;
    }
    held.source = source;
    held.state = "running";
    // Read again, because the folder can have changed hands while the shell started.
    try {
      const { writable, commands } = workspaceManager.rootFor(space, workspaceId);
      if (!writable || commands === "read") held.buffer.addText(`${onlyRead}\r\n`);
    } catch (error) { this.#end(held, error instanceof Error ? error.message : String(error)); }
    source.onBusy((busy) => { held.busy = busy; this.#tell(held); });
    source.onEnd((code, why) => this.#ended(held, code, why));
    source.onData((bytes) => this.#printed(held, bytes));
    if (held.cols !== cols || held.rows !== rows) source.resize(held.cols, held.rows);
    accounts.audit(accounts.user(space.id)?.username ?? "", "opened a terminal", workspaceManager.name(space, workspaceId));
    this.#tell(held);
    // Closed, or its workspace deleted, while it started.
    if (this.#isClosing || !this.#open.has(id) || held.endedWhy) source.end();
    return this.#describe(held);
  }
  list(space: UserSpace, workspaceId: string): Terminal[] {
    if (!this.#s.workspaceManager.has(space, workspaceId)) throw notFound("workspace");
    return [...this.#open.values()].filter((held) => held.userId === space.id && held.workspaceId === workspaceId).map((held) => this.#describe(held));
  }
  /** `page` is the set of what this page has open, which is its own. */
  attach(space: UserSpace, page: Set<string>, id: string, afterSeq = 0): { text: string; seq: number; cut: boolean } {
    const held = this.#mine(space, id);
    const { bus } = this.#s;
    if (!bus.isOpen(space.id, pageKey(id))) held.buffer.nobodyDraws();
    const found = held.buffer.after(afterSeq);
    page.add(pageKey(id));
    held.usedAt = Date.now();
    return found;
  }
  detach(space: UserSpace, page: Set<string>, id: string): void { this.#mine(space, id); page.delete(pageKey(id)); }
  input(space: UserSpace, id: string, text: string): void { this.#running(space, id).source?.write(Buffer.from(text)); }
  resize(space: UserSpace, id: string, cols: number, rows: number): void {
    const held = this.#running(space, id);
    if (held.cols === cols && held.rows === rows) return;
    Object.assign(held, { cols, rows });
    held.source?.resize(cols, rows);
    this.#tell(held);
  }
  /** A connection to a port that a program in this terminal opened. */
  async openPort(space: UserSpace, id: string, port: number): Promise<Duplex | undefined> { return this.#running(space, id).source?.openPort?.(port); }
  /** What it printed, as far as that is kept. */
  printed(space: UserSpace, id: string): string { return this.#mine(space, id).buffer.after(0).text; }
  seen(space: UserSpace, id: string, seq: number): void {
    const held = this.#mine(space, id);
    held.buffer.drawn(seq);
    if (held.waiting && held.buffer.undrawn <= mostUndrawn) this.#goOn(held);
  }
  async close(space: UserSpace, id: string): Promise<void> {
    const held = this.#mine(space, id);
    if (held.state !== "ended") { this.#end(held, "Closed."); await held.over; }
    this.#forget(held);
  }

  /** Whether something other than the shell itself runs in a terminal of this workspace. */
  busyIn(workspaceId: string): boolean { return [...this.#open.values()].some((held) => held.workspaceId === workspaceId && held.busy && held.state !== "ended"); }
  async endWorkspace(space: UserSpace, workspaceId: string): Promise<void> {
    const ended = [...this.#open.values()].filter((held) => held.userId === space.id && held.workspaceId === workspaceId);
    for (const held of ended) this.#end(held, "The workspace was deleted.");
    await Promise.all(ended.map((held) => held.over));
    rmSync(join(space.folder, "terminals", workspaceId), { recursive: true, force: true });
  }
  /** Ends those of one person, or all of them when the server stops. */
  async closeAll(userId?: string): Promise<void> {
    if (userId === undefined) { this.#isClosing = true; clearInterval(this.#clock); }
    const ended = [...this.#open.values()].filter((held) => userId === undefined || held.userId === userId);
    for (const held of ended) this.#end(held, userId === undefined ? "The server was restarted. Open a new terminal." : "Closed.");
    await Promise.all(ended.map((held) => held.over));
    for (const held of ended) this.#forget(held);
  }
  /** Ends the terminals of everybody who is signed in nowhere any more. */
  endSignedOut(): void {
    for (const held of this.#open.values()) if (held.state !== "ended" && !this.#s.accounts.sessions(held.userId, "").length) this.#end(held, "You were signed out everywhere, so this terminal ended.");
  }

  /** Once a minute. */
  #look(): void {
    try { this.endSignedOut(); } catch (error) { this.#s.config.log(`Terminals: ${String(error)}`); }
    for (const held of this.#open.values()) {
      if (held.state === "ended") continue;
      if (this.#s.bus.isOpen(held.userId, pageKey(held.id))) held.usedAt = Date.now();
      else if (held.usedAt + idleLife <= Date.now()) { this.#end(held, "Nobody used this terminal for 12 hours, so it ended."); continue; }
      try { this.#s.workspaceManager.rootFor(this.#s.spaces.get(held.userId), held.workspaceId); } catch (error) {
        // What is no answer about the folder, such as a database that is away for a moment, ends nothing.
        if (error instanceof UserError) this.#end(held, error.message);
        else this.#s.config.log(`Terminals: ${String(error)}`);
      }
    }
  }
  async #inEngine(space: UserSpace, workspaceId: string, id: string, { cols, rows }: { cols: number; rows: number }): Promise<TerminalSource> {
    const { workspaceManager: manager, workspaces } = this.#s;
    if (manager.doing(workspaceId) === "deleting") throw notFound("workspace");
    const place = this.#engineOf(space, workspaceId);
    if (place === "none") throw new UserError("unavailable", "Commands cannot run on this server, so there is no terminal.");
    const folder = join(space.folder, "terminals", workspaceId);
    const temporary = join(folder, "tmp");
    mkdirSync(temporary, { recursive: true, mode: 0o700 });
    const rootNow = (): Root => {
      const root = manager.rootFor(space, workspaceId);
      // The built-in shell has words for the assistant where commands only read. To a person it is a folder that nothing can be written in.
      return place === "built-in" && root.commands === "read" ? { inside: root.inside, host: root.host, writable: false, refusal: "this folder can only be read here" } : root;
    };
    const engine = enginesOf(this.#s).open(space, null, {
      userId: space.id, conversationId: null, workspaceId, folder: "/workspace", files: null, spillFolder: folder,
      roots: () => [rootNow(), { inside: "/tmp", host: temporary, writable: true }, ...workspaces.alsoReads(space)],
      egressSocket: () => manager.egressFor(space, workspaceId, pageKey(id)), refusedHosts: () => [], hosts: () => manager.hosts(space, workspaceId),
      author: () => this.#author(space), guard: () => manager.guard(space, workspaceId), doors: () => workspaces.doors,
      port: (_handle, port) => this.#s.bus.toUser(space.id, { type: "preview.port", workspaceId, conversationId: null, handle: id, port }),
    });
    if (place === "built-in") {
      // Asked again before each line: the folder can have changed hands, and nothing starts between the files of two branches.
      const before = async (signal: AbortSignal) => { await manager.still(workspaceId, signal); manager.rootFor(space, workspaceId); };
      return openLines({ engine, folder: "/workspace", before, log: this.#s.config.log });
    }
    if (!engine.openTerminal) throw new UserError("unavailable", "The commands of this workspace run on another computer. There is no terminal for that yet.");
    // Nothing starts between the files of two branches.
    await manager.still(workspaceId);
    return engine.openTerminal(id, cols, rows);
  }

  #engineOf(space: UserSpace, workspaceId: string): CommandStatus["engine"] { return enginesOf(this.#s).status(space, { kind: "agent", workspaceId }).engine; }

  #printed(held: Held, bytes: Uint8Array): void {
    held.usedAt = Date.now();
    held.buffer.add(bytes);
    if (held.buffer.undrawn <= mostUndrawn || held.waiting || held.state === "ended") return;
    if (!this.#isShown(held)) { held.buffer.nobodyDraws(); return; }
    held.source?.pause();
    // The page may be gone without a word, and then the program must not wait for it.
    held.waiting = setInterval(() => { if (!this.#isShown(held)) { held.buffer.nobodyDraws(); this.#goOn(held); } }, 1000).unref();
  }
  #isShown(held: Held): boolean { return this.#s.bus.isOpen(held.userId, pageKey(held.id)); }
  #goOn(held: Held): void { clearInterval(held.waiting); delete held.waiting; held.source?.resume(); }

  /** The first reason stands. */
  #end(held: Held, why: string): void {
    if (held.state === "ended") return;
    held.endedWhy ||= why;
    held.source?.end();
  }
  #ended(held: Held, code: number | null, why: string): void {
    if (held.state === "ended") return;
    clearInterval(held.waiting);
    delete held.waiting;
    held.buffer.end();
    Object.assign(held, { state: "ended", busy: false, exitCode: held.endedWhy ? null : code, endedWhy: held.endedWhy || why });
    this.#s.workspaceManager.closeEgress(pageKey(held.id));
    this.#tell(held);
    this.programEnded(held.userId);
    const old = [...this.#open.values()].filter((each) => each.userId === held.userId && each.state === "ended").slice(0, -endedKept);
    for (const each of old) this.#forget(each);
    held.isOver();
  }
  #forget(held: Held): void { if (this.#open.delete(held.id)) this.#s.bus.forget(held.userId, pageKey(held.id)); }
  #mine(space: UserSpace, id: string): Held {
    const held = this.#open.get(id);
    if (!held || held.userId !== space.id) throw notFound("terminal");
    return held;
  }
  #running(space: UserSpace, id: string): Held {
    const held = this.#mine(space, id);
    if (held.state === "ended") throw new UserError("conflict", "This terminal has ended.");
    return held;
  }
  #tell(held: Held): void { this.#s.bus.toUser(held.userId, { type: "terminal.changed", terminal: this.#describe(held) }); }
  #describe({ id, workspaceId, name, kind, cols, rows, state, busy, exitCode, endedWhy }: Held): Terminal {
    return { id, workspaceId, name, kind, cols, rows, state, busy, exitCode, endedWhy: state === "ended" ? endedWhy : "" };
  }
}

const known = new WeakMap<UserSpaces, Terminals>();
export const setTerminals = ({ spaces }: Pick<Services, "spaces">, all: Terminals): void => { known.set(spaces, all); };
/** Those of this server, found by its `spaces`, because several servers can run in one process. */
export function terminals({ spaces }: Pick<Services, "spaces">): Terminals {
  const all = known.get(spaces);
  if (!all) throw new Error("The feature for terminals is not there.");
  return all;
}
/** For what works without the feature too. */
export const isTerminalBusy = ({ spaces }: Pick<Services, "spaces">, workspaceId: string): boolean => known.get(spaces)?.busyIn(workspaceId) ?? false;

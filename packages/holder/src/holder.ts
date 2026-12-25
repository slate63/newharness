import { createHash, randomUUID } from "node:crypto";
import { createReadStream } from "node:fs";
import { join } from "node:path";
import type { ConnectionRecord, FrameWire } from "@newharness/nethelper";
import type { Doors } from "@newharness/core/workspace/door";
import { type Ability, type DeviceKind, type FolderMode, type FromHolder, type HolderCall, type HolderProblem, type HolderResult, holderResults, ToHolder } from "@newharness/protocol/holder";
import { type Channel, greetAsHolder, type KeyPair, WrongServer } from "@newharness/protocol/holder-channel";
import { z } from "zod";
import { type CommandPlace, Commands, type Engine, keyOf, Problem, type WayOut } from "./commands.ts";
import { type CarryContext, carryOut, fileCalls, needThere, putBackHere, questionFor } from "./file-calls.ts";
import { mountedIds } from "./folders.ts";
import { judge, type OwnFolder, stricter, told, type Why } from "./folder-rules.ts";
import { type MirrorOf, Mirrors } from "./mirror.ts";
import { type Kept, type Ledger, Ledgers, type Outcome } from "./ledger.ts";
import { CallLog, type LoggedCall, type LoggedResult } from "./log.ts";
import { seen } from "./names.ts";
import { FolderPlaces } from "./places.ts";
import { Ports } from "./ports.ts";
import { type ProgramEngine, Programs } from "./programs.ts";
import { Streams } from "./streams.ts";
import { Terminals } from "./terminals.ts";
import { type By, canPutBack, FolderUndo, type PutBackDone, type PutBackPlan, refuseLeft, type What } from "./undo.ts";
import { folderOf } from "./way-out.ts";

export type HolderOptions = {
  /** A wire for one connection. It resolves once the server can hear it, and is asked for again when that connection has ended. */
  wire: () => Promise<FrameWire>;
  kind: DeviceKind;
  identity: KeyPair;
  /** The key that the server has to prove, and its address for the log. */
  server: { key: string; address: string };
  /** For a computer that is not added yet: the code from the join text, and who is told when it worked. */
  joining?: { code: string; name: string; joined: (by: { deviceId: string; server: string; account: string }) => void } | undefined;
  folders: () => readonly OwnFolder[];
  /** Asks at this computer. `signal` ends when the question is settled elsewhere or falls away. Without it only the server is asked. */
  ask?: ((question: Question, settled: { signal: AbortSignal }) => Promise<{ allow: boolean; feedback: string }>) | undefined;
  /**
   * Carries out a call for a folder of this computer that may be done, as `carryOut` does, in a process of that folder. Without it that happens here.
   * `by`, `agreed` and `onlyPlan` go to `carryOut` as they are. That process has the folder's `FolderUndo`, whose `folder` is `undoIn(dataDir)`.
   */
  carry?: ((folderId: string, call: HolderCall, context: Omit<CarryContext, "undo"> & { mode: FolderMode; onOutput: (text: string) => void }) => Promise<unknown>) | undefined;
  /** The same for `putBackHere`. It has to be there where `carry` is, or the person can put nothing back. */
  carryBack?: ((folderId: string, what: What, options: { call: string; force: readonly string[]; signal: AbortSignal }) => Promise<PutBackDone>) | undefined;
  engine: Engine;
  /** Absent: no MCP server runs here. */
  programs?: ProgramEngine | undefined;
  wayOut?: WayOut | undefined;
  /** Absent: no port of a command or a terminal is reached. */
  doors?: Doors | undefined;
  /** For the calls it has seen, the copies of folders, and what commands print. */
  dataDir: string;
  abilities: readonly Ability[];
  platform: string;
  appVersion: string;
  log?: (line: string) => void;
};
type Call = Extract<ToHolder, { type: "call" }>;
export type Question = Extract<FromHolder, { type: "asking" }>;
/** One connection. */
type Link = { say: (message: FromHolder) => void; streams: Streams; close: () => void; welcomed: boolean; refused: boolean };
/** `link` is the connection on which the server last asked for this call: only there its result is awaited. */
type Running = {
  /** Its id in the log, for a folder of this computer. */
  logged: string;
  folderId: string; ownerId: string; n: number; stop: AbortController; link: Link | undefined; alone?: NodeJS.Timeout | undefined;
  question?: { asked: Question; answer: (given: { allow: boolean; feedback: string }) => void } | undefined;
};

const greetingWithin = 10_000;
const welcomeWithin = 30_000;
/** How long a command in the foreground goes on without a connection. */
const aloneFor = 60_000;
const outputEvery = 250;
const mostShown = 16_384;
const mostEntries = 200;

/** Calls that change nothing in the folder. */
const reads: ReadonlySet<string> = new Set(["readText", "readBytes", "exists", "list", "hash", "search", "changes", "background", "mirror.result"] satisfies HolderCall["do"][]);
/** How the ids of folders begin that belong to MCP servers. The server makes them. */
const programFolders = "mcp-";
/** What this version carries out. */
const known: ReadonlySet<string> = new Set([...["run", "start", "stop", "background", "mirror.offer", "mirror.objects", "mirror.result", "mirror.clear", "program.install", "program.start", "program.stop", "port.open", "terminal.open"] satisfies HolderCall["do"][], ...fileCalls]);

/** What every version says of a call, also of one that this version does not know. */
const AnyCall = z.object({ type: z.literal("call"), n: z.number().int().positive(), folderId: z.string().min(1).max(64), call: z.object({ do: z.string(), path: z.string().optional().catch(undefined), force: z.unknown().optional() }) });
/** The codes of the core's errors, as this protocol names them. */
const problems: Record<string, HolderProblem> = { "not-found": "not-found", refused: "refused", conflict: "changed", invalid: "invalid", unavailable: "unavailable" };
const words = {
  lost: "The connection was lost for too long, so this was ended.", cancelled: "This was stopped.", unlinked: "This folder is no longer linked.", paused: "This folder is paused on the computer.", gone: "This number is older than the last one this computer has seen, so it was not carried out.",
  forced: "Only the person at this computer can say that a file somebody else changed is put back all the same.",
  unjoined: "This was open on a connection that is gone.",
  unwritten: "This computer could not write the call down, so it was not begun.", unkept: "This was carried out, but its result could not be kept.",
};
const refusals = {
  code: "This join text is used up or older than 60 minutes. Make a new one in Settings, Computers.",
  removed: "This computer was removed from the server. To add it again, make a new join text in Settings, Computers.",
  "not-allowed": "This account may not add computers on this server.",
  newer: "The server is older than this runner. Update the server first.",
  older: "This runner is older than the server. Get the new version of its image and start it again.",
};

async function within<T>(ms: number, work: Promise<T>, late: string): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  try { return await Promise.race([work, new Promise<never>((_, fail) => { timer = setTimeout(() => fail(new Error(late)), ms); })]); } finally { clearTimeout(timer); }
}

/**
 * The part of a runner that carries out the server's calls. It opens no connection itself: it is given wires, proves its key on each, and accepts a call
 * only from the server that proves the key it was added with. Each call is carried out once, whatever happens to the connection or to this process.
 */
export class Holder {
  readonly #options: HolderOptions;
  readonly #ledgers: Ledgers;
  readonly #commands: Commands;
  readonly #mirrors: Mirrors;
  readonly #terminals: Terminals;
  readonly #ports = new Ports();
  /** Results that are no contents but something that goes on here, until the server has them. Each time such a result is sent, a new stream is joined to it. */
  readonly #live = new Map<string, (streams: Streams, stream: number) => boolean>();
  readonly #programs: Programs | undefined;
  /** The calls that deleted a whole copy. Once the server has such a result, the numbers of that folder are forgotten too. */
  readonly #cleared = new Map<string, number>();
  /** Whose folder a result about a copy is for, until the server has that result. */
  readonly #owners = new Map<string, string>();
  readonly #places = new Map<string, FolderPlaces>();
  readonly #running = new Map<string, Running>();
  readonly #calls: CallLog;
  readonly #undos = new Map<string, { host: string; undo: FolderUndo }>();
  #joining: HolderOptions["joining"];
  #link: Link | undefined;
  #closed = false;
  #said = "";
  /** The folders of this computer that were there last. */
  #folderIds: ReadonlySet<string>;
  #entries: ConnectionRecord[] = [];
  #entriesSoon: NodeJS.Timeout | undefined;

  constructor(options: HolderOptions) {
    this.#options = options;
    this.#joining = options.joining;
    this.#folderIds = this.#idsNow();
    this.#ledgers = new Ledgers(join(options.dataDir, "calls"));
    this.#calls = new CallLog(options.dataDir);
    this.#mirrors = new Mirrors(join(options.dataDir, "copies"));
    const ended = (folderId: string, handle: string, exitCode: number | null) => this.#say({ type: "ended", folderId, handle, exitCode });
    this.#commands = new Commands({ engine: options.engine, wayOut: options.wayOut, doors: options.doors, folder: join(options.dataDir, "background"), ended });
    this.#programs = options.programs && new Programs({ engine: options.programs, wayOut: options.wayOut, ended });
    this.#terminals = new Terminals(this.#commands);
  }

  /** Whether the server has welcomed this computer on the connection there is now. */
  get connected(): boolean { return this.#link?.welcomed === true; }

  /** The calls for one folder, or for all, as the person sees them: the oldest first. */
  calls(folderId?: string): LoggedCall[] { return this.#calls.entries(folderId); }
  /** Which of these calls can be put back, by their ids. */
  canPutBack(folderId: string): ReturnType<typeof canPutBack> { return canPutBack(undoIn(this.#options.dataDir), folderId); }
  /** Puts something back for the person at this computer, connected or not, also in a folder that is paused. Waits until no call changes the folder. */
  async putBack(folderId: string, what: What, { force = [] }: { force?: readonly string[] } = {}): Promise<PutBackDone> {
    const own = this.#own(folderId);
    if (!own) throw new Problem("not-found", words.unlinked);
    // The folder's process alone uses what is kept for it.
    if (this.#options.carry && !this.#options.carryBack) throw new Problem("unavailable", "Nothing can be put back here.");
    const { signal } = new AbortController();
    const leave = await this.#placesOf(folderId).changing.take(signal);
    const call = this.#noted(() => this.#calls.begin(folderId, "putBack", typeof what === "object" && "path" in what ? what.path : ""));
    try {
      const done = await (this.#options.carryBack ? this.#options.carryBack(folderId, what, { call, force, signal }) : putBackHere(own, this.#undoOf(own), what, { call, force, signal }));
      this.#ended(call, done.restored.length || !(done.changed.length + done.failed.length) ? "done" : done.changed.length ? "changed" : "failed");
      return done;
    } catch (error) { this.#ended(call, problemOf(error) ?? "failed"); throw error; } finally { leave(); }
  }

  /** Holds a connection and makes a new one whenever it ends. Resolves when it is closed, or when the server will not have this computer: trying again would not help. */
  async run(): Promise<"closed" | "refused"> {
    while (!this.#closed) {
      const wire = await this.#options.wire();
      if (this.#closed) { wire.close(); break; }
      if (await this.#connection(wire) === "refused") return "refused";
    }
    return "closed";
  }

  /** Tells the server, ends every command and connects no more. */
  async close(why: "quit" | "sleep" | "paused" = "quit"): Promise<void> {
    this.#closed = true;
    this.#say({ type: "bye", why });
    this.#link?.close();
    clearTimeout(this.#entriesSoon);
    for (const { stop } of this.#running.values()) stop.abort(new Problem("cancelled", words.cancelled));
    await Promise.all([this.#commands.close(), this.#terminals.end(), this.#programs?.close()]);
  }

  #idsNow(): ReadonlySet<string> { return new Set(this.#options.folders().map(({ held }) => held.id)); }
  /** The folders of this computer are others, or something about one is. The server is told, and whatever still runs in one that is gone is ended. */
  foldersChanged(): void {
    const now = this.#idsNow(), gone = [...this.#folderIds].filter((id) => !now.has(id));
    this.#folderIds = now;
    this.#say({ type: "folders", folders: this.#told() });
    for (const { folderId, stop } of this.#running.values()) if (gone.includes(folderId)) stop.abort(new Problem("not-found", words.unlinked));
    for (const id of gone) this.#commands.forget(id).catch((error: unknown) => this.#log(`A command in a folder that is gone: ${String(error)}`));
  }
  #told() { return this.#options.folders().map(({ held }) => told(held)); }

  /** A connection that this computer's network helper made or refused, for the server's log. */
  logConnection(entry: ConnectionRecord): void {
    if (this.#entries.push(entry) > 1000) this.#entries.shift();
    this.#entriesSoon ??= setTimeout(() => this.#sendEntries(), 1000);
  }
  #sendEntries(): void {
    this.#entriesSoon = undefined;
    if (!this.connected || !this.#entries.length) return;
    const entries = this.#entries.splice(0, mostEntries).map((entry) => ({
      at: entry.at.slice(0, 40), purpose: entry.purpose.slice(0, 40), host: entry.host.slice(0, 300), port: entry.port, allowed: entry.allowed, reason: entry.reason.slice(0, 400),
      bytesUp: entry.bytesUp, bytesDown: entry.bytesDown, folderId: folderOf(entry),
    }));
    this.#say({ type: "connections", entries });
    if (this.#entries.length) this.#entriesSoon = setTimeout(() => this.#sendEntries(), 1000);
  }

  /** A list that cannot be written keeps nobody from working: it goes on in memory. */
  #noted(write: () => string): string { try { return write(); } catch (error) { this.#log(`The list of calls cannot be written: ${(error as Error).message}`); return randomUUID(); } }
  #ended(id: string, result: LoggedResult): void { try { this.#calls.end(id, result); } catch (error) { this.#log(`The list of calls cannot be written: ${(error as Error).message}`); } }
  /** Whether a folder's calls are for the person to see. A runner's other folders are the server's own. */
  #isListed(folderId: string): boolean { return this.#options.kind === "desktop" || this.#own(folderId) !== undefined; }

  /** The same line is written once, however often it comes in a row. */
  #log(line: string): void { if (line !== this.#said) this.#options.log?.(line); this.#said = line; }
  #say(message: FromHolder): void { if (this.connected) this.#link?.say(message); }

  async #connection(wire: FrameWire): Promise<"over" | "refused"> {
    const { identity, kind, server } = this.#options;
    let channel: Channel;
    try { channel = await within(greetingWithin, greetAsHolder(wire, { identity, kind, joining: this.#joining !== undefined }, server.key), "The server did not greet in time."); } catch (error) {
      this.#log(error instanceof WrongServer ? `The server at ${server.address} has another key than the one this runner was added to. Nothing was sent.` : `No connection to ${server.address}: ${(error as Error).message}`);
      wire.close();
      return "over";
    }
    const link: Link = { say: (message) => channel.send(message), streams: new Streams(channel), close: () => wire.close(), welcomed: false, refused: false };
    this.#link = link;
    const late = setTimeout(() => { if (!link.welcomed) wire.close(); }, welcomeWithin);
    try {
      if (this.#joining) link.say({ type: "join", code: this.#joining.code, name: this.#joining.name, platform: this.#options.platform });
      else this.#sayHere(link);
      for (;;) {
        const frame = await wire.next();
        if (typeof frame === "string") throw new Error("The server sent something that is not encrypted.");
        const received = channel.receive(frame);
        if (!received) continue;
        if ("bytes" in received) link.streams.data(received.stream, received.bytes);
        else if (this.#take(received.message, link) === "refused") return "refused";
      }
    } catch (error) {
      if (!this.#closed && !link.refused) this.#log(`The connection to ${server.address} has ended: ${(error as Error).message}`);
      return "over";
    } finally {
      clearTimeout(late);
      this.#link = undefined;
      link.streams.close();
      channel.close();
      wire.close();
      this.#lost(link);
    }
  }
  #sayHere(link: Link): void {
    const { abilities, appVersion, platform } = this.#options;
    link.say({ type: "here", appVersion, platform, abilities: [...abilities], folders: this.#told(), last: this.#ledgers.last() });
  }

  /** What runs for this connection goes on for a while. The server asks for it again when it is back. */
  #lost(link: Link): void {
    if (this.#closed) return;
    for (const running of this.#running.values()) {
      if (running.link !== link) continue;
      running.link = undefined;
      running.alone = setTimeout(() => running.stop.abort(new Problem("cancelled", words.lost)), aloneFor);
    }
    this.#commands.alone();
  }

  #take(raw: unknown, link: Link): "refused" | undefined {
    const { data: message } = ToHolder.safeParse(raw);
    if (!message) {
      const { data: other } = AnyCall.safeParse(raw);
      if (other && link.welcomed) this.#call(other, undefined, link);
      // Anything else is from a newer version, which cannot count on an answer.
      return undefined;
    }
    switch (message.type) {
      case "joined":
        if (!this.#joining) return undefined;
        this.#joining.joined(message);
        this.#joining = undefined;
        this.#log(`Added to ${message.server} for ${message.account}.`);
        this.#sayHere(link);
        return undefined;
      case "welcome":
        if (this.#joining) return undefined;
        link.welcomed = true;
        this.#commands.notAlone();
        this.#log(`Connected to ${this.#options.server.address}.`);
        this.#sendEntries();
        return undefined;
      case "offline":
        this.#options.wayOut?.offline(message.on).catch((error: unknown) => this.#log(`Offline mode: ${String(error)}`));
        return undefined;
      case "refused":
        this.#log(refusals[message.why]);
        link.refused = true;
        if (message.why !== "older" && message.why !== "newer") return "refused";
        // Another version may be there after an update, so it is tried again.
        link.close();
        return undefined;
      // With what the reading of a call leaves out.
      case "call": if (link.welcomed) this.#call(AnyCall.parse(raw), message, link); return undefined;
      case "cancel": this.#running.get(keyOf(message.folderId, String(message.n)))?.stop.abort(new Problem("cancelled", words.cancelled)); return undefined;
      case "ack": this.#acked(message.folderId, message.n); return undefined;
      case "answer": {
        const question = this.#running.get(keyOf(message.folderId, String(message.n)))?.question;
        if (question?.asked.answerable && question.asked.hash === message.hash) question.answer(message);
        return undefined;
      }
      case "credit": link.streams.credit(message.stream, message.bytes); return undefined;
      case "end": link.streams.end(message.stream, message.problem); return undefined;
      // For the desktop app.
      case "notice": return undefined;
    }
  }
  /** The server has a result, and has done with it what it wanted. */
  #acked(folderId: string, n: number): void {
    this.#live.delete(keyOf(folderId, String(n)));
    const owner = this.#owners.get(keyOf(folderId, String(n)));
    this.#owners.delete(keyOf(folderId, String(n)));
    if (owner !== undefined) this.#mirrors.acked({ ownerId: owner, folderId }, n);
    if (this.#cleared.get(folderId) === n) {
      this.#cleared.delete(folderId);
      if (this.#ledgers.known(folderId)?.last === n) { this.#ledgers.forget(folderId); this.#places.delete(folderId); return; }
    }
    this.#ledgers.known(folderId)?.ack(n);
  }
  /** `call` is absent when this version cannot read it. */
  #call({ folderId, n, call: { do: name, path, force } }: z.infer<typeof AnyCall>, call: Call | undefined, link: Link): void {
    const isListed = this.#isListed(folderId), at = path?.replace(/^\/workspace(\/|$)/, "") ?? "";
    const refused = (result: HolderProblem) => { if (isListed) this.#noted(() => this.#calls.begin(folderId, name, at, result)); };
    const id = keyOf(folderId, String(n));
    const answer = (outcome: Kept) => this.#answer(link, folderId, n, outcome);
    const already = this.#running.get(id);
    if (already) {
      // Asked again after a new connection: it goes on, and the answer comes here.
      clearTimeout(already.alone);
      already.link = link;
      if (already.question) link.say(already.question.asked);
      return;
    }
    let ledger: Ledger;
    try {
      ledger = this.#ledgers.of(folderId);
      const found = ledger.find(n);
      if (found === "gone") refused("refused");
      if (found === "gone") return answer({ ok: false, value: null, problem: "refused", message: words.gone });
      if (found === "begun") return answer({ ok: false, value: null, problem: "interrupted", message: words.unkept });
      if (found !== "new") return answer(found);
      // A connection to a port is not asked for twice, and a page can want hundreds of them.
      if (name === "port.open") ledger.pass(n); else ledger.begin(n);
    } catch (error) {
      this.#log(`A call could not be written down: ${(error as Error).message}`);
      refused("unavailable");
      return answer({ ok: false, value: null, problem: "unavailable", message: words.unwritten });
    }
    const running: Running = { logged: isListed ? this.#noted(() => this.#calls.begin(folderId, name, at)) : "", folderId, ownerId: call?.ownerId ?? "", n, stop: new AbortController(), link };
    this.#running.set(id, running);
    void this.#carry(running, name, call, force !== undefined).then(({ outcome, whole }) => {
      if (running.logged) this.#ended(running.logged, outcome.ok ? "done" : outcome.problem ?? "failed");
      let kept: Kept = outcome;
      try {
        ledger.finish(n, outcome, whole);
        const found = ledger.find(n);
        if (typeof found === "object") kept = found;
      } catch (error) { this.#log(`A result could not be kept: ${(error as Error).message}`); }
      clearTimeout(running.alone);
      this.#running.delete(id);
      if (!outcome.ok) this.#live.delete(id);
      if (running.link) this.#answer(running.link, folderId, n, kept);
    });
  }

  async #carry(running: Running, name: string, message: Call | undefined, forced: boolean): Promise<{ outcome: Outcome; whole?: string | Uint8Array | undefined }> {
    const { signal } = running.stop;
    try {
      if (!known.has(name)) throw new Problem("unknown", "This version does not know that kind of call.");
      if (!message) throw new Problem("invalid", "This call cannot be read.");
      // No version of the server has a word for this, so whoever sends it wants what only the person here can say.
      if (forced) throw new Problem("refused", words.forced);
      const { value, whole } = await this.#do(message, running);
      if (signal.aborted) throw signal.reason;
      return { outcome: { ok: true, value: holderResults[message.call.do].parse(value) }, whole };
    } catch (error) {
      const reason = signal.aborted ? signal.reason as unknown : error;
      const problem = problemOf(reason);
      // A runner's other folders are the server's own.
      if ((problem === "refused" || problem === "unknown" || problem === "paused") && (this.#own(running.folderId) || this.#options.kind === "desktop")) this.#log(`Refused ${seen(name.slice(0, 40))} in ${seen(running.folderId)}: ${seen((reason as Error).message)}`);
      if (problem) return { outcome: { ok: false, value: null, problem, message: (reason as Error).message.slice(0, 4000) } };
      // The words of an error that nobody foresaw can name places on this computer.
      this.#log(`A call of the kind ${name} failed: ${String(reason)}`);
      return { outcome: { ok: false, value: null, problem: "failed", message: "This failed on the computer. Its log says why." } };
    }
  }

  async #do(message: Call, running: Running): Promise<{ value: unknown; whole?: string | Uint8Array | undefined }> {
    const { folderId, ownerId, conversationId, n, call } = message;
    const { signal } = running.stop;
    let own = this.#own(folderId);
    // A runner also gets copies of folders that live on the server. The app has nothing but its own.
    if (!own && this.#options.kind !== "runner") throw new Problem("not-found", "There is no such folder on this computer.");
    if (!own && folderId.startsWith(mountedIds)) throw new Problem("not-found", words.unlinked);
    if (own?.held.paused) throw new Problem("paused", words.paused);
    // A folder of this computer is a workspace and never an MCP server.
    if (own && call.do.startsWith("program.")) throw new Problem("unknown", "MCP servers do not run in a linked folder.");
    const agreed = own && await this.#ask(message, own, running);
    const of: MirrorOf = { ownerId, folderId, conversationId };
    const place: CommandPlace = { folderId, ownerId, conversationId, roots: () => (own ? [{ inside: "/workspace", host: own.host, writable: true, person: true }] : this.#mirrors.roots(of)), ...(own ? {} : { guard: () => this.#mirrors.guard(of) }) };
    if (call.do === "mirror.clear" && conversationId === null) {
      // What still runs there works on files that are about to go.
      for (const other of this.#running.values()) if (other !== running && other.folderId === folderId) other.stop.abort(new Problem("cancelled", words.cancelled));
      await Promise.all([this.#commands.forget(folderId), this.#terminals.end(folderId), this.#programs?.forget(folderId)]);
    }
    // The folder of an MCP server is no workspace: there is no terminal in it, and nobody gets at what it opens.
    if ((call.do === "port.open" || call.do === "terminal.open") && folderId.startsWith(programFolders)) throw new Problem("not-found", "There is no such folder on this computer.");
    const id = keyOf(folderId, String(n));
    if (call.do === "port.open") {
      const { handle, port } = call;
      const socket = await this.#ports.open(ownerId, port, signal, () => (conversationId === null ? this.#terminals : this.#commands).openPort(place, handle, port));
      this.#live.set(id, (streams, stream) => { this.#live.delete(id); this.#ports.join(socket, streams, stream); return true; });
      socket.once("close", () => this.#live.delete(id));
      return { value: { stream: 0 } };
    }
    const joinTerminal = (terminal: string) => { this.#live.set(id, (streams, stream) => this.#terminals.attach(place, terminal, streams, stream)); return { value: { stream: 0 } }; };
    // The server lost the stream, but not the terminal. That waits for no command.
    if (call.do === "terminal.open" && this.#terminals.has(place, call.id)) return joinTerminal(call.id);

    if (!own && fileCalls.has(call.do)) throw new Problem("unknown", "There is no such folder on this computer.");
    if (own && call.do === "stop" && this.#options.carry) return { value: await this.#carried(message, own, running) };
    if (call.do === "stop") return { value: await this.#commands.stop(folderId, call.handle) };
    if (call.do === "program.stop") { await this.#programs?.stop(folderId); return { value: null }; }
    // The calls above wait for nobody, or a command could not be stopped while another one runs.
    const places = this.#placesOf(folderId);
    const leave = await (reads.has(call.do) ? places.reading : places.changing).take(signal);
    try {
      if (agreed) {
        // The person can have paused the folder, removed it or made it stricter while the question or another call was waited for.
        own = this.#own(folderId);
        if (!own) throw new Problem("not-found", words.unlinked);
        const judged = this.#judge(message, own);
        if (judged.verdict === "refuse") throw new Problem(own.held.paused ? "paused" : "refused", judged.message);
        if (judged.verdict === "ask" && (agreed.mark === undefined ? agreed.asked !== judged.why : agreed.asked === undefined)) throw new Problem("refused", "This folder asks first now. Do it again.");
        const linked = own;
        // A command would otherwise fail in words that tell nobody what is wrong.
        if (call.do === "run" || call.do === "start") await needThere(own.host);
        if (this.#options.carry || fileCalls.has(call.do)) return await this.#showing(running, async (onOutput) => {
          const value = await this.#carried(message, linked, running, { onOutput, agreed: agreed.mark });
          return value instanceof Uint8Array ? { value: { bytes: value.length, stream: 0 }, whole: value } : { value };
        });
      }
      switch (call.do) {
        case "run": return await this.#showing(running, (onOutput) => this.#commands.run(place, n, call, { signal, onOutput }));
        case "start": return { value: await this.#commands.start(place, n, call) };
        case "terminal.open": await this.#terminals.open(place, call, signal); return joinTerminal(call.id);
        case "mirror.offer": return { value: await this.#mirrors.offer(of, call) };
        case "mirror.objects": {
          if (!running.link) throw new Problem("interrupted", "The connection was lost before the contents came.");
          await this.#mirrors.objects(of, call.count, running.link.streams.receive(call.stream));
          return { value: null };
        }
        case "mirror.result": this.#owners.set(keyOf(folderId, String(n)), ownerId); return { value: await this.#mirrors.result(of, n, call.from) };
        case "mirror.clear":
          await this.#mirrors.clear(of);
          if (conversationId === null) this.#cleared.set(folderId, n);
          return { value: null };
        case "program.install": case "program.start": {
          if (!this.#programs || own) throw new Problem("unknown", "MCP servers do not run on this computer.");
          const program = { folderId, folder: this.#mirrors.programFolder(of) };
          if (call.do === "program.install") return { value: await this.#programs.install(program, n, call, signal) };
          if (!running.link) throw new Problem("interrupted", words.lost);
          return { value: await this.#programs.start(program, n, call, { streams: running.link.streams, signal }) };
        }
        case "background": return { value: this.#commands.background(folderId, call.handle) };
        default: throw new Problem("unknown", "This version does not know that kind of call.");
      }
    } finally { leave(); }
  }

  #own(folderId: string): OwnFolder | undefined { return this.#options.folders().find(({ held }) => held.id === folderId); }
  /** The computer's rules for a call. One without a conversation comes from a person who looks at files in a browser: it only reads, and no secrets. */
  #judge({ call, conversationId, mode }: Call, { held }: OwnFolder): ReturnType<typeof judge> {
    const judged = judge(call, held, mode);
    if (conversationId !== null || judged.verdict === "refuse" || (judged.verdict === "allow" && (reads.has(call.do) || call.do === "stop"))) return judged;
    return { verdict: "refuse", message: "Files of this folder can only be looked at here, and none that often holds secrets." };
  }
  #placesOf(folderId: string): FolderPlaces {
    let places = this.#places.get(folderId);
    if (!places) this.#places.set(folderId, (places = new FolderPlaces()));
    return places;
  }
  /** Used only where no process of the folder has it. */
  #undoOf({ held: { id }, host }: OwnFolder): FolderUndo {
    let known = this.#undos.get(id);
    if (known?.host !== host) this.#undos.set(id, (known = { host, undo: new FolderUndo({ folder: undoIn(this.#options.dataDir), folderId: id, host }) }));
    return known.undo;
  }
  #carried({ folderId, ownerId, conversationId, call, mode }: Call, own: OwnFolder, { stop: { signal }, logged }: Running, { onOutput = () => {}, agreed, onlyPlan }: { onOutput?: (text: string) => void; agreed?: string | undefined; onlyPlan?: boolean } = {}): Promise<unknown> {
    const by: By = { call: logged, ownerId, conversationId };
    return this.#options.carry?.(folderId, call, { signal, by, agreed, onlyPlan, mode: stricter(mode, own.held.mode), onOutput }) ?? carryOut(call, own, { signal, by, agreed, onlyPlan, undo: this.#undoOf(own) });
  }

  /**
   * Asks where the rules say so, and gives what was asked for. The answer of a person counts only for exactly what was shown. `mark` stands for all that is
   * put back, and nothing else goes back, whether or not somebody was asked.
   */
  async #ask(message: Call, own: OwnFolder, running: Running): Promise<{ asked: Why | undefined; mark?: string }> {
    const { call, folderId, n } = message, { held } = own, { signal } = running.stop;
    const judged = this.#judge(message, own);
    if (judged.verdict === "refuse") throw new Problem("refused", judged.message);
    let why = judged.verdict === "ask" ? judged.why : undefined, plan: PutBackPlan | undefined;
    if (call.do === "revert" || call.do === "rewind") {
      plan = await this.#carried(message, own, running, { onlyPlan: true }) as PutBackPlan;
      // Nobody is asked about something that would be refused after it.
      refuseLeft(plan);
      // The call does not say which files these are, so the rules for them count only now.
      if (plan.secret) why = "secret"; else if (plan.deletes) why = "delete";
      if (!plan.files.length) why = undefined;
    }
    const mark = plan && { mark: plan.mark };
    if (why === undefined) return { asked: undefined, ...mark };
    const { title, subject, subjectKind } = await questionFor(call, held.name, why, (each) => this.#carried({ ...message, call: each }, own, running), plan);
    const hash = createHash("sha256").update(`${title}\n${subject}`).digest("hex");
    // Whoever has the browser's session could answer there. A runner has no window, so there it is the only place.
    const answerable = held.answersFromWeb && (this.#options.kind === "runner" || (why !== "secret" && why !== "delete"));
    const asked: Question = { type: "asking", folderId, n, why, title, subject, subjectKind, hash, answerable };
    const settled = new AbortController();
    const { allow, feedback, by } = await new Promise<{ allow: boolean; feedback: string; by: "computer" | "web" }>((answer, fail) => {
      if (signal.aborted) return void fail(signal.reason as Error);
      signal.addEventListener("abort", () => fail(signal.reason as Error), { once: true });
      running.question = { asked, answer: ({ allow, feedback }) => answer({ allow, feedback, by: "web" }) };
      running.link?.say(asked);
      this.#options.ask?.(asked, { signal: settled.signal }).then(({ allow, feedback }) => answer({ allow, feedback: feedback.slice(0, 2000), by: "computer" }), fail);
    }).finally(() => { running.question = undefined; settled.abort(); });
    running.link?.say({ type: "asked", folderId, n, allow, feedback, by });
    if (!allow) throw new Problem("refused", feedback || (why === "command" ? "The person did not allow this command." : "The person did not allow this."));
    return { asked: why, ...mark };
  }

  /** What a command prints is shown while it runs, in few messages. When there is more than fits, the last of it counts. */
  async #showing<T>(running: Running, work: (onOutput: (text: string) => void) => Promise<T>): Promise<T> {
    let waiting = "";
    const show = () => {
      if (!waiting) return;
      running.link?.say({ type: "output", folderId: running.folderId, n: running.n, text: waiting });
      waiting = "";
    };
    const timer = setInterval(show, outputEvery);
    try { return await work((text) => { waiting = (waiting + text).slice(-mostShown); }); } finally { clearInterval(timer); }
  }

  /** The stream of a long output or of the contents of files is a new one each time, because it does not outlive a connection. */
  #answer(link: Link, folderId: string, n: number, { whole, ...outcome }: Kept): void {
    if (this.#link !== link) return;
    if (isLive(outcome)) return this.#answerLive(link, folderId, n);
    if (startsProgram(outcome) && !this.#programs?.speaksOn(folderId, link.streams, outcome.value)) return this.#answer(link, folderId, n, { ok: false, value: null, problem: "interrupted", message: words.lost });
    const source = whole !== undefined ? createReadStream(whole) : bringsContents(outcome) ? this.#contentsOf(folderId, n) : undefined;
    const stream = source && link.streams.open();
    try { link.say({ type: "result", folderId, n, ...outcome, ...(stream === undefined ? {} : { value: { ...(outcome.value as object), stream } }) }); } catch (error) {
      this.#log(`A result could not be sent: ${(error as Error).message}`);
      link.close();
      return;
    }
    if (source && stream !== undefined) void link.streams.send(stream, source);
  }
  #answerLive(link: Link, folderId: string, n: number): void {
    const stream = link.streams.open();
    // Joined first, because the server can write to the stream as soon as it was named.
    const isJoined = this.#live.get(keyOf(folderId, String(n)))?.(link.streams, stream) ?? false;
    link.say({ type: "result", folderId, n, ...(isJoined ? { ok: true, value: { stream } } : { ok: false, value: null, problem: "interrupted", message: words.unjoined }) });
  }
  #contentsOf(folderId: string, n: number): AsyncIterable<Uint8Array> {
    const ownerId = this.#owners.get(keyOf(folderId, String(n)));
    const contents = ownerId === undefined ? undefined : this.#mirrors.contentsOf({ ownerId, folderId }, n);
    // The server asks from the start then.
    return contents ?? (async function* (): AsyncGenerator<Uint8Array> { yield new Uint8Array(0); throw new Error("These contents are not known here any more."); })();
  }
}
/** The folder for the undo of all linked folders, below the holder's `dataDir`. */
export const undoIn = (dataDir: string): string => join(dataDir, "undo");
/** Undefined for an error that nobody foresaw. */
function problemOf(error: unknown): HolderProblem | undefined {
  const { code } = error as { code?: unknown };
  return error instanceof Problem ? error.problem : typeof code === "string" ? problems[code] : undefined;
}
/** Whether this is what a `mirror.result` gives. Nothing else says what was changed. */
const bringsContents = ({ value }: Outcome): boolean => typeof value === "object" && value !== null && "changed" in value && "stream" in value;
/** What a `port.open` or a `terminal.open` gives, and nothing else: a stream alone. */
const isLive = ({ ok, value }: Outcome): boolean => ok && typeof value === "object" && value !== null && Object.keys(value).join() === "stream";
/** Whether this is what a `program.start` gives. */
const startsProgram = (outcome: Outcome): outcome is Outcome & { value: HolderResult<"program.start"> } => typeof outcome.value === "object" && outcome.value !== null && "input" in outcome.value && "errors" in outcome.value;

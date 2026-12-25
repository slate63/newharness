import { join } from "node:path";
import { copyTooLarge, folderHash, type HolderCall, type HolderResult, largestContent, readContents, writeContent } from "@newharness/protocol/holder";
import { HolderError } from "../../devices/calls.ts";
import { type Devices, devicesOf, type LinkedDevice } from "../../devices/devices.ts";
import { UserError } from "../../errors.ts";
import { modelName } from "../../files/made.ts";
import type { Services } from "../../server/services.ts";
import { snapshotsOf } from "../../snapshots/service.ts";
import { contentsIn, type Snapshots } from "../../snapshots/snapshots.ts";
import type { UserSpace, UserSpaces } from "../../users/space.ts";
import { isSame, stateAt } from "../../workfiles/kept.ts";
import { FileError, openFiles, refusalFor, type WorkspaceFiles } from "../files.ts";

type Changed = HolderResult<"mirror.result">["changed"][number];
/** Why something that a command changed was not taken. */
type NotTaken = "changed" | "protected" | "unsent";

const places = ["attachments", "skills", "spill"] as const;
/** How the states of what a conversation holds are told apart in the store. */
const stateOf = (conversationId: string, place: string): string => `${conversationId}-${place}`;
const mode = "auto-run";
const roomAtOnce = 8 * 1024 * 1024;
/** What one result may bring, over all its parts. No honest copy is larger. */
const most = { bytes: 2 * 1024 ** 3, entries: 500_000, tries: 5, rounds: 2000 };
const mostNamed = 20;
/** After a change here, so that a change of many files is brought at once. Then how long until it is tried again, and how often. */
const bringing = { after: 500, again: 5000, tries: 12 };
/** Half a second each, so longer than a computer needs to count as away. */
const mostWaits = 90;

export const words = {
  /** For the model, which cannot start a computer. */
  away: (name: string) => `${name} is not connected, so this command did not run. Tell the user.`,
  tooLarge: (name: string) => `The workspace is larger than 2 GB or 200,000 files, so commands cannot run on ${name}.`,
  copyTooLarge: (name: string) => `[The copy on ${name} grew larger than 2 GB or 200,000 files, so what was changed there was not taken. That copy was deleted. The next command begins with a new one.]`,
};
const named = (paths: readonly string[]): string => paths.slice(0, mostNamed).map(modelName).join(", ") + (paths.length > mostNamed ? ` and ${paths.length - mostNamed} more` : "");

/** A terminal that is open there. `end` with `takes` first takes what it changed last. */
export type Screen = { told(notes: readonly string[]): void; end(why: string, takes: boolean): Promise<void> };

/**
 * The copy of one workspace on one computer, as the server sees it. Before a command the copy is brought to the state of the workspace, and afterwards
 * what changed there is taken over. The computer is not trusted: what it names is written only as the caller `runner`, only over what this server
 * knows it was made from, and only with contents that it sent itself or that it was given for this same workspace.
 */
export class RunnerCopy {
  readonly #s: Services;
  readonly #space: UserSpace;
  readonly #workspaceId: string;
  readonly #deviceId: string;
  #inTurn: Promise<unknown> = Promise.resolve();
  /** Commands of which nobody knows yet how they ended. No new state is offered before that is known. */
  readonly #unknown = new Set<Promise<void>>();
  /** Something may lie there that was not taken yet. So it is after a start of the server too. */
  #mustTake = true;
  /** What is still to be told of what was taken. It waits here when what came after it went wrong. */
  readonly #untold: string[] = [];
  /** What each conversation was given, so that nothing is looked through twice. */
  readonly #given = new Map<string, string>();
  /** Commands in the background that were stopped here while the computer was away. It is told before anything else happens in the copy. */
  readonly stopLater = new Set<string>();
  /** How many commands run in the background there, terminals among them. They change files at any time. */
  background = 0;
  /** The terminals that are open there. Each says what was not taken, whoever took it. */
  readonly screens = new Set<Screen>();
  /** The commands of the workspace run elsewhere now, or it is gone. */
  isLeft = false;
  /** Something changed here since the last round began. */
  #isStale = false;
  #bringing: { stop: AbortController; work: Promise<void> } | undefined;

  constructor(s: Services, space: UserSpace, workspaceId: string, deviceId: string) { this.#s = s; this.#space = space; this.#workspaceId = workspaceId; this.#deviceId = deviceId; }

  get #devices(): Devices { return devicesOf(this.#s); }
  get #store(): Snapshots { return snapshotsOf(this.#s).of(this.#space); }
  /** The computer, or why there is no command there now. Asked again at each step, because the right to it can end. */
  device(): LinkedDevice {
    // A round that comes late would make the copy there once more, right after it was deleted.
    if (this.isLeft) throw new UserError("conflict", movedAway);
    const device = this.#devices.usable(this.#space.id, this.#deviceId);
    if (!device) throw new UserError("unavailable", "The computer that commands ran on cannot be used any more, so this command did not run.");
    if (!device.online) throw new UserError("unavailable", words.away(device.name));
    return device;
  }
  #turn<T>(work: () => Promise<T>): Promise<T> {
    const next = this.#inTurn.then(work);
    this.#inTurn = next.catch(() => undefined);
    return next;
  }
  /** From now on a command is on its way there. What this gives is called once all that it changed was taken, or when it never ran. */
  expect(): () => void {
    const { promise, resolve } = Promise.withResolvers<void>();
    this.#unknown.add(promise);
    return () => { this.#unknown.delete(promise); resolve(); };
  }
  mustTake(): void { this.#mustTake = true; }
  /** Whether no command in the foreground is under way there, now or before this time is over. */
  async quiet(ms: number): Promise<boolean> {
    for (const until = Date.now() + ms; this.#unknown.size && Date.now() < until;) await wait(200);
    return !this.#unknown.size;
  }
  /** One round for an open terminal: what changed there is taken, and then what changed here is brought. */
  async round(of: number, signal: AbortSignal): Promise<void> {
    // Beneath a command that runs nothing new is offered.
    if (this.#unknown.size) this.#keep(await this.take(of)); else await this.#readyOnce(null, signal, this.device().name, true);
  }
  /** Something changed here. What runs in the background there, such as a development server, gets it soon, and not only with the next command. */
  changing(): void {
    if (this.background === 0) return;
    this.#isStale = true;
    if (this.#bringing) return;
    const stop = new AbortController();
    const work = this.#bringSoon(stop.signal).catch((error: unknown) => { this.#s.config.log(`A change for another computer: ${String(error)}`); }).finally(() => { if (this.#bringing?.stop === stop) this.#bringing = undefined; });
    this.#bringing = { stop, work };
  }
  async #bringSoon(signal: AbortSignal): Promise<void> {
    const stopped = new Promise<void>((done) => { signal.addEventListener("abort", () => done(), { once: true }); });
    for (let tries = 0; this.#isStale && tries < bringing.tries;) {
      await Promise.race([wait(tries ? bringing.again : bringing.after), stopped]);
      // Nothing new comes beneath a command that runs, so its end is waited for.
      if (!(await this.quiet(bringing.after)) && !signal.aborted && this.background > 0) continue;
      if (signal.aborted || this.background === 0) return;
      this.#isStale = false;
      try { await this.round(0, signal); tries = 0; } catch (error) {
        if (signal.aborted) return;
        if (!(error instanceof HolderError || error instanceof UserError)) throw error;
        this.#isStale = true;
        tries++;
      }
    }
  }
  /** Before the copy is given up: nothing is brought to it any more. */
  async stopBringing(): Promise<void> { const now = this.#bringing; now?.stop.abort(new HolderError("cancelled", "This copy is not used any more.")); await now?.work; }
  /** What a round found is told by the terminals. A command that runs too can have been the one that changed the file, so then the assistant hears of it as well. */
  #keep(notes: readonly string[]): void { if (this.#unknown.size || this.background > this.screens.size) this.#untold.push(...notes); }

  /** Brings the copy to the state of the workspace. Gives what there is to tell of what was still to be taken before. */
  async ready(conversationId: string | null, signal: AbortSignal): Promise<string[]> {
    const { name } = this.device();
    for (let tries = 1; ; tries++) {
      try {
        await this.#readyOnce(conversationId, signal, name);
        return this.#untold.splice(0);
      } catch (error) {
        if (signal.aborted) throw signal.reason;
        if (!(error instanceof HolderError)) throw error;
        if (!["interrupted", "unavailable"].includes(error.problem) || tries > mostWaits) throw new UserError("unavailable", `The copy on ${name} could not be brought up to date, so this command did not run: ${modelName(error.message)}`);
        // Nothing has run yet, so after a short break it begins again. Once the computer counts as away, this says so.
        this.device();
        await wait(500);
        signal.throwIfAborted();
      }
    }
  }
  async #readyOnce(conversationId: string | null, signal: AbortSignal, name: string, isRound = false): Promise<void> {
    if (!(await this.#devices.settleClear(this.#deviceId, this.#workspaceId))) throw new HolderError("unavailable", "the old copy could not be deleted");
    while (this.#unknown.size) {
      // It can still be running there, or its answer is asked for again after a lost connection.
      await Promise.race([Promise.all(this.#unknown), wait(500)]);
      signal.throwIfAborted();
      this.device();
    }
    await this.#s.workspaceManager.still(this.#workspaceId, signal);
    await this.#turn(async () => {
      signal.throwIfAborted();
      for (const handle of this.stopLater) { await this.#stop(handle); this.stopLater.delete(handle); }
      const left = await this.#leftOver();
      if (isRound) this.#keep(left); else this.#untold.push(...left);
      try { await this.#bring(conversationId, signal); } catch (error) {
        if (!isTooLarge(error)) throw error;
        this.#untold.push(await this.#startAgain(name));
        await this.#bring(conversationId, signal);
      }
    });
  }
  async #stop(handle: string): Promise<void> { await this.device().call(this.#workspaceId, this.#space.id, { do: "stop", handle }, { mode }); }
  async #leftOver(): Promise<string[]> {
    const state = this.#devices.copyState(this.#deviceId, this.#workspaceId);
    if (!state?.roots.length || !(this.#mustTake || this.background > 0 || state.roots.length > 1)) return [];
    return this.#take(0);
  }

  async #bring(conversationId: string | null, signal: AbortSignal): Promise<void> {
    const { workspaceManager: manager, disk } = this.#s;
    const [devices, space, id, device] = [this.#devices, this.#space, this.#workspaceId, this.device()];
    const { host } = manager.rootFor(space, id);
    const held: (() => void)[] = [];
    try {
      const taken = await this.#store.of(stateOf(id, "runner"), host).take({ git: true, signal, room: async (bytes) => { held.push(await disk.ensureRoom(space.id, bytes, 60_000)); } });
      if ("missed" in taken) throw new UserError("unavailable", taken.missed === "too-large" ? words.tooLarge(device.name) : taken.reason);
      const root = taken.snapshot;
      const before = devices.copyState(this.#deviceId, id);
      const known = before?.conversations ?? [];
      const conversations = conversationId === null || known.includes(conversationId) ? known : [...known, conversationId];
      // A lost connection can leave it unknown whether the computer took the new state, so both count until it has said so.
      const roots = [...new Set([...(before?.roots ?? []), root])];
      this.#remember({ roots, conversations });
      await giveState(device, { folderId: id, ownerId: space.id, conversationId: null }, this.#store, "workspace", root, signal);
      this.#remember({ roots: [root], conversations });
      if (conversationId !== null) await this.#givePlaces(device, conversationId, !known.includes(conversationId), signal);
    } finally { for (const release of held) release(); }
  }
  /** The states are kept as long as the computer can name a content of them. */
  #remember({ roots, conversations }: { roots: string[]; conversations: string[] }): void {
    const snapshots = snapshotsOf(this.#s);
    const why = `mirror:${this.#deviceId}`;
    this.#devices.rememberCopy(this.#deviceId, this.#workspaceId, this.#space.id, { roots, conversations });
    this.#space.db.transaction(() => { snapshots.unpin(this.#space, this.#workspaceId, why); for (const root of roots) snapshots.pin(this.#space, this.#workspaceId, why, root); });
  }
  /** What a conversation holds beside the workspace. Commands only read it. */
  async #givePlaces(device: LinkedDevice, conversationId: string, isNew: boolean, signal: AbortSignal): Promise<void> {
    if (!this.#space.has(conversationId)) return;
    const folder = this.#space.conversationFolder(conversationId);
    // Nothing lies there for a conversation that is new to the copy, whatever was given before that was deleted.
    if (isNew) for (const place of places) this.#given.set(stateOf(conversationId, place), "");
    for (const place of places) {
      const key = stateOf(conversationId, place), host = join(folder, place);
      const stamp = await stampOf(host);
      if (stamp === undefined || this.#given.get(key) === stamp) continue;
      const store = snapshotsOf(this.#s).of(this.#space, conversationId);
      const taken = await store.of(key, host).take({ signal });
      if ("missed" in taken) throw new UserError("unavailable", taken.reason);
      await giveState(device, { folderId: this.#workspaceId, ownerId: this.#space.id, conversationId }, store, place, taken.snapshot, signal);
      this.#given.set(key, stamp);
    }
  }
  /** Takes over what changed there, and gives what there is to tell of it. `of` is the number of the command, or 0. Fails with a `HolderError` "interrupted" when the connection is lost. */
  take(of: number): Promise<string[]> { return this.#turn(() => this.#take(of)); }
  async #take(of: number): Promise<string[]> {
    const notes = await this.#takeAll(of);
    if (notes.length) for (const screen of this.screens) screen.told(notes);
    return notes;
  }
  async #takeAll(of: number): Promise<string[]> {
    this.#mustTake = true;
    const { name } = this.device();
    for (let tries = 1; ; tries++) {
      try {
        const notes = await this.#takeOnce(of);
        this.#mustTake = false;
        return notes;
      } catch (error) {
        if (!(error instanceof HolderError)) throw error;
        if (isTooLarge(error)) return [await this.#startAgain(name)];
        const { online = false } = this.#devices.usable(this.#space.id, this.#deviceId) ?? {};
        if (!online) throw new HolderError("interrupted", error.message);
        if (tries < most.tries) continue;
        throw new UserError("unavailable", `What was changed on ${name} could not be taken: ${modelName(error.message)}`);
      }
    }
  }
  /** Nothing in a copy that is too large can be compared any more. */
  async #startAgain(name: string): Promise<string> {
    await this.#devices.clearCopies(this.#deviceId, this.#workspaceId, "all");
    this.#mustTake = false;
    return words.copyTooLarge(name);
  }
  async #takeOnce(of: number): Promise<string[]> {
    const { disk, workspaceManager: manager } = this.#s;
    const space = this.#space, store = this.#store;
    const files = manager.filesFor(space, this.#workspaceId, "runner");
    const left: Record<NotTaken, string[]> = { changed: [], protected: [], unsent: [] };
    /** What came from the computer in this result. */
    const arrived = new Set<string>();
    let offered: Set<string> | undefined;
    const contentOf = async (hash: string): Promise<Buffer | undefined> => {
      if (!arrived.has(hash)) {
        offered ??= await this.#offered(store);
        // That the store has it says nothing: it can be of another workspace.
        if (!offered.has(hash)) return undefined;
      }
      return store.read(hash);
    };
    const held: (() => void)[] = [];
    let [bytes, granted, entries] = [0, 0, 0];
    const receive = async (stream: number): Promise<void> => {
      let writing: Promise<unknown>[] = [];
      let together = 0;
      const written = async () => { await Promise.all(writing); writing = []; together = 0; };
      for await (const content of readContents(this.device().streamAt(stream).read(), largestContent)) {
        bytes += content.length;
        if (bytes > most.bytes) throw new HolderError("failed", "it sent more than 2 GB");
        // Once in the store and once in the workspace.
        if (bytes * 2 > granted) { const more = Math.max(bytes * 2 - granted, roomAtOnce); held.push(await disk.ensureRoom(space.id, more, 60_000)); granted += more; }
        const put = store.put(content).then((hash) => { arrived.add(hash); });
        put.catch(() => undefined);
        writing.push(put);
        together += content.length;
        if (writing.length >= 8 || together >= 2 * roomAtOnce) await written();
      }
      await written();
    };
    try {
      for (let from: number | undefined = 0; from !== undefined;) {
        const start: number = from;
        let failed: unknown;
        const { changed, more } = await this.device().call(this.#workspaceId, space.id, { do: "mirror.result", of, from: start }, {
          mode,
          // Told only once everything is taken that this part names. Before that the computer keeps it.
          onAnswer: async (answer, { late }) => {
            if (!answer || "error" in answer) return "done";
            // Nobody waits for it any more. It is asked for again from the start.
            if (late) return "again";
            const { changed: some, stream } = answer.value as HolderResult<"mirror.result">;
            try {
              await receive(stream);
              for (const entry of some) {
                const why = await takeEntry(files, entry, contentOf);
                if (why) left[why].push(entry.path.startsWith("/workspace/") ? entry.path.slice("/workspace/".length) : entry.path);
              }
              return "done";
            } catch (error) { failed = error; return "again"; }
          },
        }).catch((error: unknown) => { throw failed instanceof UserError || failed instanceof HolderError ? failed : error; });
        entries += changed.length;
        if (entries > most.entries || (more && !changed.length)) throw new HolderError("failed", "it named more than a workspace can hold");
        from = more ? start + changed.length : undefined;
      }
    } finally { for (const release of held) release(); }
    const { name } = this.device();
    return [
      ...(left.changed.length ? [`[Changed here while the command ran, so the command's version was not taken: ${named(left.changed)}]`] : []),
      ...(left.protected.length ? [`[Not taken back, because it is protected: ${named(left.protected)}]`] : []),
      ...(left.unsent.length ? [`[Not taken back, because ${name} did not send its content: ${named(left.unsent)}]`] : []),
    ];
  }
  /** The contents that the computer was given for this workspace. */
  async #offered(store: Snapshots): Promise<Set<string>> {
    const all = new Set<string>();
    for (const root of this.#devices.copyState(this.#deviceId, this.#workspaceId)?.roots ?? []) {
      // One that is gone gives nothing, and the files that need it are named.
      try { for (const hash of (await contentsIn(store, root)).files) all.add(hash); } catch { /* It is damaged or was cleaned away. */ }
    }
    return all;
  }
}

type Offer = Extract<HolderCall, { do: "mirror.offer" }>;
/** Offers a state until nothing of it is missing. Only contents of that state are ever given, whatever the computer asks for. */
export async function giveState(device: LinkedDevice, { folderId, ownerId, conversationId }: { folderId: string; ownerId: string; conversationId: string | null }, store: Snapshots, place: Offer["place"], root: string, signal: AbortSignal): Promise<void> {
  const options = { mode, conversationId, signal } as const;
  let own: Set<string> | undefined;
  for (let round = 0; round < most.rounds; round++) {
    const { missing } = await device.call(folderId, ownerId, { do: "mirror.offer", place, root }, options);
    if (!missing.length) return;
    if (!own) { const { files, lists } = await contentsIn(store, root); own = new Set([...files, ...lists]); }
    const wanted = [...new Set(missing)].filter((hash) => own?.has(hash));
    if (!wanted.length) break;
    const stream = device.openStream();
    const given = device.call(folderId, ownerId, { do: "mirror.objects", stream: stream.number, count: wanted.length }, options);
    // Looked at below. A stream that breaks off tells less than the answer to the call.
    given.catch(() => undefined);
    try {
      for (const hash of wanted) {
        const bytes = await store.read(hash);
        if (!bytes) throw new UserError("unavailable", "A file could not be read from its saved state. Try again.");
        for (const part of writeContent(bytes)) await stream.write(part);
      }
      stream.end();
    } catch (error) { stream.end("This was broken off."); await given; throw error; }
    await given;
  }
  throw new HolderError("failed", "it kept asking for more");
}

const wait = (ms: number) => new Promise<void>((done) => { setTimeout(done, ms); });
const isTooLarge = (error: unknown): boolean => error instanceof HolderError && error.problem === "refused" && error.message === copyTooLarge;

/** Tells one content of a folder from another without reading it. "" for an empty folder, and undefined for none. */
async function stampOf(host: string): Promise<string | undefined> {
  const found: string[] = [];
  try { await openFiles(host, { caller: "unpack" }).below("", ({ path, kind, bytes, modifiedMs, inode }) => { found.push(`${path}\0${kind}:${bytes}:${modifiedMs}:${inode}`); }); }
  catch (error) { if (error instanceof FileError && error.fileCode === "ENOENT") return undefined; throw error; }
  return found.sort().join("\n");
}

/** Takes over one change, if it was made from what stands here now. Nothing in the entry is believed: neither its path nor what it says was there. */
export async function takeEntry(files: WorkspaceFiles, { path: full, kind, before, after }: Changed, contentOf: (hash: string) => Promise<Buffer | undefined>): Promise<NotTaken | undefined> {
  const path = full.startsWith("/workspace/") ? full.slice("/workspace/".length) : "";
  if (path === "" || refusalFor(path, "runner") !== undefined) return "protected";
  try {
    const now = await stateAt(files, path);
    const kindNow = now?.stat.kind === "file" && now.stat.executable ? "run" : now?.stat.kind;
    const hashNow = now ? (kindNow === "folder" ? folderHash : now.hash) : null;
    // It is so already, for example because this was taken before the connection broke.
    if (hashNow === after && (after === null || kindNow === kind)) return undefined;
    if (hashNow !== before) return "changed";
    const unchanged = { expected: (_: string, stat: Parameters<typeof isSame>[1]) => now !== null && isSame(now.stat, stat) };
    const isFile = now?.stat.kind === "file";
    if (after === null) {
      try { await files.remove(path, kindNow === "folder" ? {} : unchanged); } catch (error) {
        // Something is in it here that the copy never had, such as what git ignores.
        if (!(error instanceof FileError && error.fileCode === "ENOTEMPTY")) throw error;
      }
      return undefined;
    }
    if (isFile && hashNow === after && (kind === "file" || kind === "run")) { await files.setExecutable(path, kind === "run"); return undefined; }
    const bytes = kind === "folder" ? Buffer.alloc(0) : await contentOf(after);
    if (!bytes) return "unsent";
    if (now && !(isFile && (kind === "file" || kind === "run"))) await files.remove(path, kindNow === "folder" ? {} : unchanged);
    if (kind === "folder") await files.makeFolder(path);
    else if (kind === "link") await files.link(path, bytes.toString());
    else await files.writeBytes(path, bytes, { base: isFile ? before : null, executable: kind === "run" });
    return undefined;
  } catch (error) {
    if (!(error instanceof FileError)) throw error;
    if (["ECHANGED", "EEXIST", "ENOENT", "ENOTDIR", "EISDIR", "ENOTEMPTY"].includes(error.fileCode)) return "changed";
    if (["EACCES", "EINVAL"].includes(error.fileCode)) return "protected";
    throw error;
  }
}

export const movedAway = "The commands of this workspace do not run on that computer any more, so this terminal ended.";

/** The copies of one server's workspaces. */
export class RunnerCopies {
  readonly #s: Services;
  readonly #copies = new Map<string, RunnerCopy>();
  constructor(s: Services) {
    this.#s = s;
    s.workspaceManager.onChanging.push((id) => { for (const copy of this.#in(id)) copy.changing(); });
  }
  #in(workspaceId: string): RunnerCopy[] { return [...this.#copies].flatMap(([key, copy]) => (key.endsWith(` ${workspaceId}`) ? [copy] : [])); }
  of(space: UserSpace, workspaceId: string, deviceId: string): RunnerCopy {
    const key = `${deviceId} ${workspaceId}`;
    let copy = this.#copies.get(key);
    if (!copy) this.#copies.set(key, (copy = new RunnerCopy(this.#s, space, workspaceId, deviceId)));
    return copy;
  }
  /** Ends the terminals of a workspace on other computers, and takes what they changed last. */
  async endTerminals(workspaceId: string): Promise<void> {
    const copies = this.#in(workspaceId);
    await Promise.all(copies.flatMap(({ screens }) => [...screens]).map((screen) => screen.end(movedAway, true)));
    await Promise.all(copies.map((copy) => copy.stopBringing()));
  }
  /** The workspace is gone, or its commands run elsewhere. */
  forget(space: UserSpace, workspaceId: string): void {
    for (const key of [...this.#copies.keys()]) {
      if (!key.endsWith(` ${workspaceId}`)) continue;
      const copy = this.#copies.get(key);
      this.#copies.delete(key);
      if (copy) copy.isLeft = true;
      for (const screen of copy?.screens ?? []) void screen.end(movedAway, false);
      void copy?.stopBringing();
      snapshotsOf(this.#s).unpin(space, workspaceId, `mirror:${key.split(" ")[0]}`);
    }
  }
  /** What the states of a deleted conversation left in the store. */
  forgetConversation(space: UserSpace, conversationId: string): void {
    for (const place of places) void snapshotsOf(this.#s).of(space).of(stateOf(conversationId, place), space.folder).forget().catch(() => undefined);
  }
}
const known = new WeakMap<UserSpaces, RunnerCopies>();
export function copiesOf(s: Services): RunnerCopies {
  let copies = known.get(s.spaces);
  if (!copies) known.set(s.spaces, (copies = new RunnerCopies(s)));
  return copies;
}

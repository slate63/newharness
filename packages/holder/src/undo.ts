import { createHash, randomUUID } from "node:crypto";
import { existsSync, mkdirSync, realpathSync, rmSync } from "node:fs";
import { dirname, isAbsolute, join, posix, relative, resolve, sep } from "node:path";
import { DamagedContent, describer, Snapshots } from "@newharness/core/snapshots";
import { changedSince, FileError, type FileStat, type MadeFolder, missing, type WorkspaceFiles } from "@newharness/core/workspace/files";
import type { HolderResult } from "@newharness/protocol/holder";
import { Problem } from "./commands.ts";
import { LineFile, readLines } from "./lines.ts";
import { isSecret } from "./names.ts";
import { type Change, type Entry, type FileState, type Group, isFile, type Line, type Net, same, type Selection, type State, UndoBook } from "./undo-book.ts";

/** Whose work a call is. `call`: its id in the log. */
export type By = { call: string; ownerId: string; conversationId: string | null };
/** What a person at this computer can put back: a file, what one call and everything after it did to its files, the last turn, or everything since the folder was linked. */
export type What = { path: string } | { call: string } | "turn" | "all";
/** What the server can ask for: a file as it was before a conversation, or all of the folder as it was at one of its messages. Paths begin at the linked folder. */
type Asked = { path: string } | { eventId: string };
export type Planned = { path: string; does: "restore" | "make" | "delete" | "move" | "make-folder" | "delete-folder"; /** Where it lies now. */ from?: string };
/**
 * What putting something back would do. `mark` stands for exactly this, with the files as they are now. `changed` was changed by somebody else since, and
 * `failed` cannot be put back.
 */
export type PutBackPlan = { mark: string; files: Planned[]; changed: string[]; failed: { path: string; why: string }[]; secret: boolean; deletes: boolean };
/**
 * `yes`: what `force` has to hold so that this one goes back all the same. It counts only for the file as it is now,
 * and for all that goes back with it. `why`: only for one that nobody changed, and that stays because it goes back with a changed one. `stay`: folders that the assistant made
 * and that somebody else uses by now, or of which it is not certain that they are the same ones.
 */
export type PutBackDone = { restored: string[]; changed: { path: string; yes: string; why?: string }[]; failed: { path: string; why: string }[]; stay: string[] };

export type UndoLimits = { /** Of all contents kept for one folder. */ bytes: number; days: number; entries: number; /** Of one file. */ file: number };
export const undoLimits: UndoLimits = { bytes: 2 * 1024 ** 3, days: 30, entries: 20_000, file: 64 * 1024 * 1024 };
const mostChanges = 5000;
/** Leaves room for what stands around the differences in a message. */
const mostDifferences = 3 * 1024 * 1024;
/** Lines that count no more, before the file is written anew. */
const mostWaste = 2000;

const words = {
  noRoom: "There is no room on this computer to keep the old text, so nothing was changed.",
  place: "What is kept for an undo cannot lie in the linked folder, nor around it. Nothing was changed.",
  together: (path: string) => `It goes back only together with ${path}, which was changed since.`,
  notKept: "This computer could not keep the old text, so nothing was changed.",
  tooLarge: (path: string, most: number) => `${path} is larger than ${Math.floor(most / 1048576)} MB, so what it holds cannot be kept for an undo. Nothing was changed.`,
  unreadable: (path: string) => `${path} cannot be read by this computer's app, so what it holds cannot be kept for an undo. Nothing was changed.`,
  gone: "What this was before is not kept any more.", damaged: "What was kept of this is damaged.", failed: "This failed on the computer.", other: "Something else stands there now, such as a folder or a link.", holds: "The folder holds other files now.",
  away: "The folder it was in is not there now, or something else has its name. Once the folder is back, this can be put back.",
  unknown: (path: string) => `The folder of ${path} was away when it was last changed, and what became of it is not known yet. Nothing was changed. Try it again.`,
};

const sha = (text: string | Uint8Array) => createHash("sha256").update(text).digest("hex");
const whoOf = ({ ownerId, conversationId }: By) => JSON.stringify([ownerId, conversationId]);
/** The folder in which all that belongs to one linked folder lies. `folder` is the app's own for all of them. */
const placeOf = (folder: string, folderId: string) => join(folder, sha(folderId));
const linesIn = (place: string) => join(place, "changes.jsonl");
const sameStat = (a: FileStat, b: FileStat) => a.kind === b.kind && a.inode === b.inode && a.bytes === b.bytes && a.modifiedMs === b.modifiedMs && a.changedMs === b.changedMs;
const above = (path: string): string[] => path.split("/").slice(0, -1).map((_, index, steps) => steps.slice(0, index + 1).join("/"));

type Now = State | "other";
/**
 * `away`: the name of a folder above it that is not there now, or is no folder. Then nobody knows what became of the file. Empty when that is all that is
 * known, because the looks at it contradicted each other. `within`: the number of the folder that was looked in.
 */
type Seen = { now: Now; stat?: FileStat; away?: string; within?: number | undefined };
/** The number of the folder that something lies in. Undefined at the top, and when there is no such folder. */
async function numberAround(files: WorkspaceFiles, path: string): Promise<number | undefined> {
  if (!path.includes("/")) return undefined;
  const stat = await files.stat(posix.dirname(path)).catch(() => undefined);
  return stat?.kind === "folder" ? stat.inode : undefined;
}
/** One look. Undefined when it contradicts itself. */
async function lookAt(files: WorkspaceFiles, path: string): Promise<Seen | undefined> {
  try {
    const within = await numberAround(files, path), stat = await files.stat(path);
    if (stat && stat.kind !== "file") return { now: stat.kind === "folder" ? "folder" : "other", stat, within };
    if (stat) {
      const hash = await files.hash(path), after = await files.stat(path);
      return hash !== null && after && sameStat(stat, after) && within === await numberAround(files, path) ? { now: { hash, mode: stat.mode, bytes: stat.bytes }, stat, within } : undefined;
    }
    const folder = posix.dirname(path), name = posix.basename(path);
    // Fails when the folder cannot be opened, and then nobody knows what is in it.
    const names = await files.list(folder === "." ? "" : folder);
    return names.some((each) => each.name === name) ? undefined : { now: null, within };
  } catch (error) {
    if (!(error instanceof FileError)) throw error;
    if (error.fileCode === "EACCES") return { now: "other" };
  }
  for (const step of above(path)) {
    const kind = (await files.stat(step).catch(() => undefined))?.kind;
    if (kind !== "folder") return { now: kind === undefined || kind === "file" ? null : "other", away: step };
  }
  return undefined;
}
/**
 * What stands under a name now. "other": a link, or something that cannot be looked at. While folders are renamed one look can contradict the next, so
 * only what two looks in a row agree on is taken for true, the folder it lies in included. A file was looked at twice already, around the reading.
 */
async function nowAt(files: WorkspaceFiles, path: string): Promise<Seen> {
  let last: Seen | undefined;
  for (let tries = 0; tries < 8; tries++) {
    const seen = await lookAt(files, path);
    if (seen && (isFile(seen.now) || (last && same(last.now, seen.now) && last.away === seen.away && last.within === seen.within && last.stat?.inode === seen.stat?.inode && last.stat?.bornMs === seen.stat?.bornMs))) return seen;
    last = seen;
  }
  return { now: "other", away: "" };
}
/** Whether this is the folder that was made. A disk that does not know when a folder was made cannot tell it from the next one with its number, so there it never is. */
const isMade = ({ inode, born }: { inode?: number | undefined; born?: number | undefined }, stat: FileStat | undefined): boolean =>
  inode !== undefined && born !== undefined && born > 0 && inode === stat?.inode && born === stat.bornMs;
const isSameFolder = (net: Net, seen: Seen | undefined): boolean => seen?.now !== "folder" || isMade(net, seen.stat);
/** Nothing is there, but in another folder than the one it was in. That one can still have it, wherever it is now. Its number alone is
 * enough, unlike for a folder that was made: the disk gives it to another folder only when this one is gone, and what was in it too. */
const isElsewhere = (change: { within?: number | undefined }, { now, away, within }: Seen): boolean => now === null && away === undefined && change.within !== undefined && change.within !== within;
/** The same change, with the numbers of the folders that were made for it. */
const numbered = (entry: Entry, made: readonly MadeFolder[]): Entry => ({ ...entry, changes: entry.changes.map((change) => { const own = made.findLast(({ path }) => path === change.path); return own && change.after === "folder" ? { ...change, inode: own.inode, born: own.bornMs } : change; }) });
/** Only the folder that is meant is removed, and only when it is empty. A link or a file that has its name by now belongs to somebody else. */
const removeFolder = (files: WorkspaceFiles, path: string, folder: { inode: number; bornMs: number } | undefined): Promise<void> =>
  files.remove(path, { expected: (below, now) => below !== path || (now.kind === "folder" && now.inode === folder?.inode && now.bornMs === folder.bornMs) });

/** The sentences of the core speak of the server, which has no part in this. */
export const asApp = (message: string): string => message.replace(/^The server (has|may)/, "This computer's app $1");
const whyOf = (error: unknown): string => (error instanceof DamagedContent ? words.damaged : error instanceof Problem || error instanceof FileError ? asApp(error.message) : words.failed);
/** Keeping something failed: in words that say that nothing was changed. */
function unkept(error: unknown): unknown {
  if (error instanceof Problem || error instanceof FileError) return error;
  const { code } = error as { code?: unknown };
  return new Problem("unavailable", code === "ENOSPC" || code === "EDQUOT" || (code === "unavailable" && /no room/.test((error as Error).message)) ? words.noRoom : words.notKept);
}

/** What is to be done for one group of names. */
type Step =
  | { do: "remove"; net: Net; stat: FileStat } | { do: "remove-folder"; net: Net; stat: FileStat } | { do: "make-folder"; net: Net }
  | { do: "move"; net: Net; from: Net; now: FileState } | { do: "write"; net: Net; to: FileState; now: FileState | null };
type Work = {
  group: Group; /** What stood under each name when it was looked at. */ there: ReadonlyMap<string, Seen>; token: string; steps: Step[]; foreign: boolean;
  /** What stands there now and goes: it is kept first. */
  keep: { path: string; state: FileState }[];
  state: "nothing" | "ready" | "changed" | "failed"; paths: string[]; /** Not changed by anybody, but it goes back only with one that is. */ others: string[]; why: string;
};

type Planning = { works: Work[]; folders: { group: Group; net: Net; now: Now; seen: Seen }[]; plan: PutBackPlan };

/**
 * The undo for one linked folder. What a change replaces lies in a store of this folder alone, and a line about it is written, both on the disk, before the
 * change is made. One process may use it for one folder at a time. `files` are always those of the linked folder, opened for the length of a call.
 */
export class FolderUndo {
  readonly #where: { folder: string; folderId: string; host: string };
  readonly #limits: UndoLimits;
  #opened: { lines: LineFile; store: Snapshots } | undefined;
  #book: UndoBook | undefined;
  #written = 0;
  #last: Promise<unknown> = Promise.resolve();

  /** `folder` is the app's own for the undo of all folders, and `host` the linked folder. Nothing is opened before something is to be kept or put back. */
  constructor({ limits = {}, ...where }: { folder: string; folderId: string; host: string; limits?: Partial<UndoLimits> }) {
    this.#where = where;
    this.#limits = { ...undoLimits, ...limits };
  }
  #open(): { lines: LineFile; store: Snapshots } {
    const { folder, folderId, host } = this.#where;
    // Looked at before anything is made there.
    let there = resolve(folder);
    while (!existsSync(there)) there = dirname(there);
    const real = join(realpathSync.native(there), relative(there, resolve(folder)));
    const isIn = (path: string, other: string) => { const way = relative(other, path); return !(way === ".." || way.startsWith(`..${sep}`) || isAbsolute(way)); };
    // The assistant could read there what was kept, and change it.
    if (isIn(real, host) || isIn(host, real)) throw new Problem("unavailable", words.place);
    const place = placeOf(real, folderId);
    mkdirSync(place, { recursive: true, mode: 0o700 });
    return { lines: new LineFile(linesIn(place)), store: new Snapshots(join(place, "kept")) };
  }
  get #lines(): LineFile { return (this.#opened ??= this.#open()).lines; }
  get #store(): Snapshots { return (this.#opened ??= this.#open()).store; }
  /** One after the other: whoever looks sees no change half done. */
  #inTurn<T>(work: () => Promise<T>): Promise<T> {
    const next = this.#last.then(work);
    this.#last = next.catch(() => undefined);
    return next;
  }

  /** The book, with everything settled that was cut short when the process ended. */
  async #ready(files: WorkspaceFiles): Promise<UndoBook> {
    if (this.#book) { await this.#settleAll(files, this.#book); return this.#book; }
    let lines: unknown[];
    try { lines = this.#lines.read(); } catch (error) { throw unkept(error); }
    this.#written = lines.length;
    const book = UndoBook.from(lines);
    await this.#settleAll(files, book);
    this.#book = book;
    await this.#shrink(book);
    // What was kept for a change that was never written down.
    await this.#store.keepOnly(new Set(book.contents().keys()));
    return book;
  }
  /** `must`: nothing goes on without this line. Otherwise what it says is found out again at the next start. */
  #note(book: UndoBook, line: Line, must = false): void {
    try {
      this.#lines.add(line, { lasting: must });
      this.#written++;
    } catch (error) { if (must) throw error; }
    book.apply(line);
  }
  /** What became of a file can be known only once it is known what became of its folder, so it goes on as long as something is settled. */
  async #settleAll(files: WorkspaceFiles, book: UndoBook): Promise<void> {
    for (let before = Infinity; book.pending.length < before && book.pending.length > 0;) {
      before = book.pending.length;
      for (const entry of book.pending) await this.#settle(files, book, entry);
    }
  }
  /**
   * After a change that failed, or that nobody saw the end of: what of it was done is seen by the files. While one of their folders is away it stays open,
   * and is looked at again the next time. A folder of which it was not written down that it was made here could be anybody's: it gets no number, so it stays, and is
   * named when it is to be put back.
   */
  async #settle(files: WorkspaceFiles, book: UndoBook, entry: Entry): Promise<void> {
    const done: Change[] = [];
    let whole = true;
    for (const change of entry.changes) {
      const seen = await nowAt(files, change.path), { now, away, stat } = seen;
      if (away !== undefined && !entry.changes.some(({ path }) => path === away) && !book.isGone(away)) return;
      // A link stands there for the time being, and the folder is somewhere.
      if (now === "other" && (change.before === "folder" || change.after === "folder")) return;
      if (isElsewhere(change, seen)) {
        if (change.before !== null || entry.who === null) return;
        // It may have been made. That does not keep anybody from working on, so it is written down, and named when it is to be put back.
        whole = false; done.push(change);
        continue;
      }
      const within = change.after !== null && change.path.includes("/") ? { within: seen.within ?? 0 } : {};
      // The rights of a new file are only known now, but where nothing else was to change they are what counts.
      const onlyRights = isFile(change.before) && isFile(change.after) && change.before.hash === change.after.hash;
      const isAfter = isFile(now) && isFile(change.after) && !onlyRights ? now.hash === change.after.hash : same(now, change.after);
      if (!isAfter) whole = false;
      // Another folder by now. The one that was made can be anywhere, so it is named when it is to be put back.
      if (now === "folder" && change.after === "folder" && change.inode !== undefined && !isMade(change, stat)) { done.push(change); continue; }
      if (isAfter) done.push({ ...change, after: isFile(now) ? now : change.after, ...within });
      // A file takes the place of a folder in two steps, and the other way round. It ended between them.
      else if (now === null && change.before !== null && change.after !== null && isFile(change.before) !== isFile(change.after)) done.push({ ...change, after: null });
      // Neither what it was nor what it should be: somebody else was there. What was kept stays, and it is named when it is put back.
      else if (!same(now, change.before)) done.push({ ...change, ...within });
    }
    this.#note(book, done.length ? { done: entry.id, changes: done, undo: whole } : { failed: entry.id });
  }
  /** The oldest go first, and never the entry `spared` nor one after it. */
  async #shrink(book: UndoBook, spared?: string): Promise<void> {
    const now = Date.now();
    const gone = book.tooMany(this.#limits, now, spared);
    if (gone.length) {
      this.#note(book, { dropped: gone, at: now });
      await this.#store.keepOnly(new Set(book.contents().keys()));
    }
    book.forgetOld(this.#limits.days, now);
    if (this.#written <= 2 * book.size + mostWaste) return;
    try { const lines = book.lines(); this.#lines.replace(lines); this.#written = lines.length; } catch { /* The longer file says the same. */ }
  }
  /** Reads what a file holds, makes sure that it is what is meant, and keeps it. */
  async #keep(files: WorkspaceFiles, path: string, hash: string): Promise<void> {
    const most = Math.min(this.#limits.file, this.#limits.bytes);
    let bytes: Buffer;
    try { bytes = await files.readBytes(path, most); } catch (error) {
      if (error instanceof FileError && error.fileCode === "EFBIG") throw new Problem("refused", words.tooLarge(path, most));
      if (error instanceof FileError && error.fileCode === "EACCES") throw new Problem("refused", words.unreadable(path));
      throw error;
    }
    if (sha(bytes) !== hash) throw changedSince(path);
    try { await this.#store.put(bytes, { lasting: true }); } catch (error) { throw unkept(error); }
  }

  /** Before the first call of a turn. Where nothing can be kept, looking goes on, and each change says why it is not made. */
  turn(files: WorkspaceFiles, by: By, eventId: string): Promise<void> {
    return this.#inTurn(async () => {
      const book = await this.#ready(files);
      if (by.conversationId !== null && book.currentTurn(whoOf(by)) !== eventId) this.#note(book, { turn: eventId, who: whoOf(by), at: Date.now() });
    }).catch(() => undefined);
  }

  /**
   * Makes a change of the assistant with `work`, once what it replaces is kept. `base`: the hash of the file as it must be, or null where there may be none.
   * `after`: what `path` is to be; left out when it is moved to `to`. `work` adds the folders that it makes to what it is given. When the old content cannot be kept, or this cannot be written down, nothing is changed.
   */
  change<T>(files: WorkspaceFiles, by: By, { path, base, after, to, signal }: { path: string; base?: string | null; after?: { hash: string; bytes: number } | "folder" | null; to?: string; signal: AbortSignal }, work: (made: MadeFolder[]) => Promise<T>): Promise<T> {
    return this.#inTurn(async () => {
      const book = await this.#ready(files);
      const changes: Change[] = [];
      let old: FileState | null = null;
      const within = new Map<string, number | undefined>();
      if (after !== "folder") {
        const around = await numberAround(files, path), stat = await files.stat(path);
        if (base === null) { if (stat) throw changedSince(path); } else {
          if (!stat) throw after === undefined || after === null ? missing(path) : changedSince(path);
          if (stat.kind === "folder") throw new FileError("EISDIR", `${path} is a folder.`);
          if (stat.kind !== "file") throw new FileError("EINVAL", `${path} is not a regular file.`);
          const hash = await files.hash(path);
          if (hash === null || hash !== base || around !== await numberAround(files, path)) throw changedSince(path);
          within.set(path, around);
          old = { hash, mode: stat.mode, bytes: stat.bytes };
        }
      }
      if (to !== undefined && await files.stat(to)) throw new FileError("EEXIST", `${to} exists already.`);
      const open = book.unsettled();
      for (const each of [path, to]) if (each !== undefined && open.has(each)) throw new Problem("unavailable", words.unknown(each));
      const made = to ?? (after === null ? undefined : path);
      for (const step of made === undefined ? [] : [...above(made), ...(after === "folder" ? [made] : [])]) {
        const { now } = await nowAt(files, step);
        // It could be made below without being written down.
        if (now === "other") throw new FileError("ENOTDIR", `${made} goes through something that is not a folder.`);
        if (now === null) changes.push({ path: step, before: null, after: "folder" });
      }
      // A move loses nothing, so it goes on without this. It helps when the file is changed under its new name.
      if (to !== undefined && old && await this.#keep(files, path, old.hash).then(() => true, (error: unknown) => { if (error instanceof Problem) return false; throw error; })) old = { ...old, kept: true };
      if (to !== undefined) changes.push({ path, before: old, after: null }, { path: to, before: null, after: old && { hash: old.hash, mode: old.mode, bytes: old.bytes } });
      else if (after !== "folder") changes.push({ path, before: old && { ...old, kept: true }, after: after ? { ...after, mode: old?.mode ?? 0o644 } : null });
      if (to === undefined && old) await this.#keep(files, path, old.hash);
      const real = changes.filter((change) => !same(change.before, change.after));
      for (const { path: each } of real) if (!within.has(each)) within.set(each, await numberAround(files, each));
      const placed = (change: Change): Change => { const number = within.get(change.path); return number === undefined ? change : { ...change, within: number }; };
      signal.throwIfAborted();
      if (!real.length) return work([]);
      const entry: Entry = { id: randomUUID(), at: Date.now(), call: by.call, who: whoOf(by), turn: book.currentTurn(whoOf(by)), changes: real.map(placed) };
      try { this.#note(book, { entry }, true); } catch (error) { throw unkept(error); }
      await this.#shrink(book, entry.id);
      // Only a folder that was really made here goes again when this is put back. Each says so itself, also where one that was there went away meanwhile.
      const ownFolders: MadeFolder[] = [];
      const aroundOf = async (each: string) => (each.includes("/") ? await numberAround(files, each) ?? 0 : undefined);
      const come = async (): Promise<Change[]> => {
        const folders = [...new Map(ownFolders.map((folder) => [folder.path, folder])).values()].map(({ path: each, inode, bornMs }): Change => ({ path: each, before: null, after: "folder", inode, born: bornMs }));
        for (const { path: each } of folders) within.set(each, await aroundOf(each));
        return [...folders, ...real.filter((change) => change.after !== "folder")];
      };
      let own = real, result: T;
      try {
        const folder = made === undefined ? "." : after === "folder" ? made : posix.dirname(made);
        // Also where all of them were there, because one can be gone by now.
        if (folder !== ".") await files.makeFolder(folder, ownFolders);
        own = await come();
        for (const { path: each } of own) if (within.get(each) === undefined) within.set(each, await aroundOf(each));
        if (ownFolders.length) this.#note(book, { made: entry.id, changes: own.map(placed) });
        result = await work(ownFolders);
      } catch (error) {
        if (ownFolders.length || real.some((change) => change.after === "folder")) this.#note(book, { made: entry.id, changes: (await come()).map(placed) });
        for (const folder of ownFolders.toReversed()) await removeFolder(files, folder.path, folder).catch(() => undefined);
        for (const still of book.pending) if (still.id === entry.id) await this.#settle(files, book, still);
        throw error;
      }
      const mode = after && after !== "folder" ? (await files.stat(path).catch(() => undefined))?.mode : undefined;
      // Whether they still lie where they were made. If not, nobody knows which folder has them.
      own = await come();
      for (const { path: each, after: left, inode } of own) if (left !== null && each.includes("/")) {
        const number = await numberAround(files, each), there = await files.stat(each).catch(() => undefined);
        const isKnown = number !== undefined && (number === within.get(each) || ownFolders.some((folder) => folder.inode === number));
        within.set(each, isKnown && there && (inode === undefined || inode === there.inode) && number === await numberAround(files, each) ? number : 0);
      }
      this.#note(book, { done: entry.id, undo: false, changes: own.map(placed).map((change) => (mode !== undefined && change.path === path && isFile(change.after) ? { ...change, after: { ...change.after, mode } } : change)) });
      return result;
    });
  }

  /** Not when the folder is gone because it was put back that way. */
  #isAway(book: UndoBook, seen: Seen | undefined): boolean { return seen?.away !== undefined && !book.isGone(seen.away); }
  /**
   * What the assistant made, and what is not there only because its folder is another one. A folder that was removed here was empty, so what is still
   * written down below it was in another one of its name too.
   */
  #isLost(book: UndoBook, net: Net, seen: Seen | undefined): boolean {
    return seen !== undefined && net.to === null && net.from !== null && (isElsewhere(net, seen) || (seen.now === null && seen.away !== undefined && book.isGone(seen.away)));
  }
  /** What is to be done for a group, with the files as they are. `force`: groups that go back although somebody else changed them. */
  async #workOf(files: WorkspaceFiles, book: UndoBook, group: Group, cut: ReadonlySet<string>, force: ReadonlySet<string>): Promise<Work> {
    const { nets } = group;
    const there = new Map<string, Seen>();
    for (const { path } of nets) there.set(path, await nowAt(files, path));
    const nowOf = (path: string) => there.get(path)?.now ?? null;
    const open = nets.filter(({ path, to }) => !same(nowOf(path), to));
    const lost = nets.filter((net) => this.#isLost(book, net, there.get(net.path)));
    const token = sha(JSON.stringify(nets.map((net) => [net.path, nowOf(net.path), net.to, lost.includes(net)]).sort((a, b) => (String(a[0]) < String(b[0]) ? -1 : 1))));
    const work: Work = { group, there, token, steps: [], foreign: false, keep: [], state: "nothing", paths: open.map(({ path }) => path), others: [], why: "" };
    const fails = (path: string, why: string): Work => ({ ...work, steps: [], keep: [], state: "failed", paths: [path], why });
    const unsettled = book.unsettled();
    // Nothing is taken for done, and no folder is made anew, while the folder is only somewhere else.
    for (const { path } of nets) if (unsettled.has(path) || this.#isAway(book, there.get(path))) return fails(path, words.away);
    if (!open.length) return lost.length ? fails((lost[0] as Net).path, words.away) : work;

    for (const net of open) {
      const { path, to, from } = net;
      const now = nowOf(path);
      if (now === "other" || (now === "folder" && (from !== "folder" || !isSameFolder(net, there.get(path)))) || (isFile(now) && to === "folder" && !isFile(from))) return fails(path, words.other);
      if (cut.has(path)) return fails(path, words.gone);
    }
    // A folder in the place of a file goes only when nothing is in it but what goes too.
    for (const { path, to } of open) {
      if (nowOf(path) !== "folder" || !isFile(to)) continue;
      let others = false;
      await files.below(path, ({ path: below, named }) => { if (!named || nets.find((each) => each.path === below)?.to !== null) others = true; });
      if (others) return fails(path, words.holds);
    }
    const lying = open.flatMap((net) => { const now = nowOf(net.path); return isFile(now) ? [{ net, now }] : []; });
    const moved = new Set<string>();
    const most = Math.min(this.#limits.file, this.#limits.bytes);
    for (const net of open) {
      const { path, to } = net, now = nowOf(path);
      if (!isFile(to)) continue;
      const source = now === null ? lying.find((each) => each.net.to === null && !moved.has(each.net.path) && same(each.now, to)) : undefined;
      if (source) { moved.add(source.net.path); work.steps.push({ do: "move", net, from: source.net, now: source.now }); continue; }
      // It is in the store, or lies under one of these names and is put there first.
      if (!lying.some((each) => each.now.hash === to.hash && each.now.bytes <= most) && (await this.#store.missing([to.hash])).length) return fails(path, words.gone);
      work.steps.push({ do: "write", net, to, now: isFile(now) ? now : null });
    }
    for (const { net, now } of lying) {
      if (moved.has(net.path)) continue;
      if (now.bytes > most) return fails(net.path, words.tooLarge(net.path, most));
      work.keep.push({ path: net.path, state: now });
      if (!isFile(net.to)) work.steps.push({ do: "remove", net, stat: there.get(net.path)?.stat as FileStat });
    }
    for (const net of open) {
      if (nowOf(net.path) === "folder") work.steps.push({ do: "remove-folder", net, stat: there.get(net.path)?.stat as FileStat });
      if (net.to === "folder") work.steps.push({ do: "make-folder", net });
    }
    // Names are made free first. Of two folders the inner one goes first and is made last.
    const order = ["remove", "remove-folder", "make-folder", "move", "write"];
    work.steps.sort((a, b) => order.indexOf(a.do) - order.indexOf(b.do) || (a.do === "remove-folder" ? -1 : 1) * (a.net.path.length - b.net.path.length));
    // Last, so that nobody is asked for a yes that could not be followed. The names that go with a changed one are named too: they stay as well.
    const foreign = [...open.filter(({ path, from, broken }) => broken || !same(nowOf(path), from)), ...lost];
    return foreign.length && !force.has(token) ? { ...work, steps: [], keep: [], state: "changed", paths: foreign.map(({ path }) => path), others: open.filter((net) => !foreign.includes(net)).map(({ path }) => path) } : { ...work, foreign: foreign.length > 0, state: "ready" };
  }
  async #plan(files: WorkspaceFiles, book: UndoBook, { groups, folders, cut }: Selection, force: ReadonlySet<string>): Promise<Planning> {
    const works: Work[] = [];
    for (const group of groups) works.push(await this.#workOf(files, book, group, cut, force));
    const made: Planning["folders"] = [];
    for (const group of folders) for (const net of group.nets) { const seen = await nowAt(files, net.path); made.push({ group, net, seen, now: seen.now }); }
    // The inner one goes before the one around it.
    made.sort((a, b) => b.net.path.length - a.net.path.length);
    const does: Record<Step["do"], (step: Step) => Planned[]> = {
      remove: ({ net }) => [{ path: net.path, does: "delete" }], "remove-folder": ({ net }) => [{ path: net.path, does: "delete-folder" }], "make-folder": ({ net }) => [{ path: net.path, does: "make-folder" }],
      move: (step) => (step.do === "move" ? [{ path: step.net.path, does: "move", from: step.from.path }] : []), write: (step) => [{ path: step.net.path, does: step.do === "write" && step.now ? "restore" : "make" }],
    };
    const ready = works.filter(({ state }) => state === "ready");
    const list = [...ready.flatMap(({ steps }) => steps.flatMap((step) => does[step.do](step))), ...made.flatMap(({ net, now, seen }): Planned[] => (net.to === null && now === "folder" && isSameFolder(net, seen) ? [{ path: net.path, does: "delete-folder" }] : net.to === "folder" && now === null ? [{ path: net.path, does: "make-folder" }] : []))];
    return {
      works, folders: made,
      plan: {
        mark: sha(JSON.stringify([works.map(({ token, state }) => [token, state]).sort((a, b) => ((a[0] as string) < (b[0] as string) ? -1 : 1)), made.map(({ net, now }) => [net.path, net.to, now])])),
        files: list, changed: works.flatMap(({ state, paths, others }) => (state === "changed" ? [...paths, ...others] : [])), failed: works.flatMap(({ state, paths, why }) => (state === "failed" ? paths.map((path) => ({ path, why })) : [])),
        secret: works.some(({ state, group }) => state !== "nothing" && group.nets.some(({ path }) => isSecret(path))), deletes: list.some((each) => each.does === "delete"),
      },
    };
  }

  /** What one group needs is kept and written down first, and then done. Gives what went back. */
  async #carryOut(files: WorkspaceFiles, book: UndoBook, call: string, { group, steps, keep, foreign, there }: Work): Promise<string[]> {
    for (const { path, state } of keep) await this.#keep(files, path, state.hash);
    const kept = new Map(keep.map(({ path, state }) => [path, state]));
    // As it was when the files were looked at: what is in the way since then is another folder.
    const change = (net: Net, before: State, after: State): Change => ({ path: net.path, before, after, within: there.get(net.path)?.within });
    const changes = steps.flatMap((step): Change[] => {
      const before = kept.get(step.net.path);
      switch (step.do) {
        case "move": return [change(step.net, null, step.now), change(step.from, step.now, null)];
        case "write": return [change(step.net, before ? { ...before, kept: true } : steps.some((each) => each.do === "remove-folder" && each.net === step.net) ? "folder" : null, { hash: step.to.hash, mode: step.to.mode, bytes: step.to.bytes })];
        case "remove": return [change(step.net, before ? { ...before, kept: true } : null, step.net.to)];
        case "remove-folder": return isFile(step.net.to) ? [] : [change(step.net, "folder", step.net.to)];
        case "make-folder": return steps.some((each) => each.do === "remove" && each.net === step.net) ? [] : [change(step.net, null, "folder")];
      }
    });
    const undone = book.marks(group.undone);
    const entry: Entry = { id: randomUUID(), at: Date.now(), call, who: null, turn: null, changes, undoes: group.undone, ...((foreign || undone.theirs) && { forced: true as const }), ...(undone.forced && { theirs: true as const }) };
    try { this.#note(book, { entry }, true); } catch (error) { throw unkept(error); }
    const made: MadeFolder[] = [];
    try {
      for (const step of steps) {
        const { path } = step.net;
        switch (step.do) {
          case "remove": await files.remove(path, { expected: (_, now) => sameStat(step.stat, now) }); break;
          case "remove-folder": await removeFolder(files, path, step.stat); break;
          case "make-folder": await files.makeFolder(path, made); break;
          case "move": {
            if (await files.hash(step.from.path) !== step.now.hash) throw changedSince(step.from.path);
            if (path.includes("/")) await files.makeFolder(posix.dirname(path));
            await files.move(step.from.path, path);
            break;
          }
          case "write": {
            const bytes = await this.#store.read(step.to.hash);
            if (!bytes) throw new Problem("unavailable", words.gone);
            await files.writeBytes(path, bytes, { base: step.now?.hash ?? null, mode: step.to.mode });
          }
        }
      }
    } finally { await this.#settle(files, book, numbered(entry, made)); }
    return changes.map(({ path }) => path);
  }
  async #putBack(files: WorkspaceFiles, book: UndoBook, call: string, { works, folders }: Planning, signal: AbortSignal): Promise<PutBackDone> {
    const done: PutBackDone = { restored: [], changed: [], failed: [], stay: [] };
    const nothing: Work[] = [];
    for (const work of works) {
      signal.throwIfAborted();
      if (work.state === "nothing") nothing.push(work);
      else if (work.state === "changed") done.changed.push(...work.paths.map((path) => ({ path, yes: work.token })), ...work.others.map((path) => ({ path, yes: work.token, why: words.together(work.paths[0] as string) })));
      else if (work.state === "failed") done.failed.push(...work.paths.map((path) => ({ path, why: work.why })));
      else try { done.restored.push(...await this.#carryOut(files, book, call, work)); } catch (error) {
        const why = whyOf(error);
        done.failed.push(...work.paths.map((path) => ({ path, why })));
      }
    }
    if (nothing.length) this.#note(book, { undone: nothing.flatMap(({ group }) => group.undone) });
    for (const { group, net } of folders) {
      const { path, to } = net;
      const seen = await nowAt(files, path), { now } = seen;
      if (this.#isAway(book, seen) || this.#isLost(book, net, seen) || book.unsettled().has(path)) { done.failed.push({ path, why: words.away }); continue; }
      // Another folder of the same name, such as one's own that was away for a while, is none that was made here.
      if (to === null && !isSameFolder(net, seen)) done.stay.push(path);
      if (same(now, to) || !isSameFolder(net, seen)) { this.#note(book, { undone: group.undone }); continue; }
      if (!same(now, to === null ? "folder" : null)) { done.failed.push({ path, why: words.other }); continue; }
      const entry: Entry = { id: randomUUID(), at: Date.now(), call, who: null, turn: null, changes: [{ path, before: now as State, after: to, within: seen.within }], undoes: group.undone };
      try {
        this.#note(book, { entry }, true);
        const own: MadeFolder[] = [];
        try { if (to === null) await removeFolder(files, path, seen.stat); else await files.makeFolder(path, own); } finally { await this.#settle(files, book, numbered(entry, own)); }
        done.restored.push(path);
      } catch (error) {
        if (error instanceof FileError && error.fileCode === "ENOTEMPTY") done.stay.push(path); else done.failed.push({ path, why: whyOf(error) });
      }
    }
    await this.#shrink(book);
    return done;
  }

  /** For the person at this computer. What somebody else changed since is named and left as it is, but for those that `force` names. */
  putBack(files: WorkspaceFiles, what: What, { call, force = [], signal }: { call: string; force?: readonly string[]; signal: AbortSignal }): Promise<PutBackDone> {
    return this.#inTurn(async () => {
      const book = await this.#ready(files);
      await this.#shrink(book);
      const selection = what === "all" ? book.all() : what === "turn" ? book.lastTurn() : "path" in what ? book.file(what.path) : book.call(what.call);
      return this.#putBack(files, book, call, await this.#plan(files, book, selection, new Set(force)), signal);
    });
  }
  /** For the server: only what one conversation did. Nothing goes back over somebody else's changes. */
  #asked(book: UndoBook, by: By, what: Asked): Selection {
    if (by.conversationId === null) throw new Problem("refused", "Only what a conversation changed can be put back.");
    if ("path" in what) {
      const its = book.file(what.path, whoOf(by));
      if (!its.groups.length && !its.folders.length) throw new Problem("not-found", "That file has not changed.");
      return its;
    }
    const its = book.since(whoOf(by), what.eventId);
    if (!its) throw new Problem("not-found", "This computer kept nothing for that message, so the folder cannot go back to it. Choose another message, or put single files back.");
    return its;
  }
  plan(files: WorkspaceFiles, by: By, what: Asked): Promise<PutBackPlan> {
    return this.#inTurn(async () => {
      const book = await this.#ready(files);
      await this.#shrink(book);
      return (await this.#plan(files, book, this.#asked(book, by, what), new Set())).plan;
    });
  }
  /** Does what a plan said, when it is still the same. All of it, or nothing where somebody else changed a file. */
  putBackAsked(files: WorkspaceFiles, by: By, what: Asked, { agreed, signal }: { agreed: string | undefined; signal: AbortSignal }): Promise<PutBackDone> {
    return this.#inTurn(async () => {
      const book = await this.#ready(files);
      const all = await this.#plan(files, book, this.#asked(book, by, what), new Set());
      refuseLeft(all.plan);
      if (all.plan.mark !== agreed) throw new Problem("changed", "The files have changed since. Nothing was put back. Look at the changes again.");
      return this.#putBack(files, book, by.call, all, signal);
    });
  }

  /** What a conversation changed and what is left of it, each file against what it was before. Nothing is shown of what a file with secrets held or holds. */
  changes(files: WorkspaceFiles, by: By): Promise<HolderResult<"changes">> {
    return this.#inTurn(async () => {
      if (by.conversationId === null) throw new Problem("refused", "Only a conversation has changes.");
      const book = await this.#ready(files);
      await this.#shrink(book);
      const describe = describer(200);
      const changes: HolderResult<"changes"> = [];
      let left = mostDifferences;
      for (const { nets } of book.all(whoOf(by)).groups) {
        const secret = nets.some(({ path }) => isSecret(path));
        const there = new Map<string, Now>();
        for (const { path } of nets) there.set(path, (await nowAt(files, path)).now);
        const read = async ({ hash }: FileState, path: string): Promise<Buffer | undefined> => {
          try {
            const at = [path, ...there.keys()].find((each) => { const now = there.get(each); return now !== undefined && isFile(now) && now.hash === hash; });
            const bytes = at === undefined ? await this.#store.read(hash) : await files.readBytes(at, this.#limits.file);
            return bytes && sha(bytes) === hash ? bytes : undefined;
          } catch { return undefined; }
        };
        for (const { path, to } of nets) {
          const now = there.get(path) ?? null;
          if (same(now, to) || (!isFile(to) && !isFile(now)) || changes.length === mostChanges) continue;
          const plain = { path, status: !isFile(to) ? "added" as const : isFile(now) ? "modified" as const : "deleted" as const, added: 0, removed: 0, binary: false, diff: "" };
          const side = (state: Now) => (isFile(state) ? { kind: state.mode & 0o100 ? "run" as const : "file" as const, size: state.bytes, read: () => read(state, path) } : undefined);
          const change = secret ? plain : await describe(path, side(to), side(now));
          left -= Buffer.byteLength(JSON.stringify(change.diff));
          changes.push(left < 0 ? { ...change, diff: "" } : change);
        }
      }
      return changes.sort((a, b) => (a.path < b.path ? -1 : 1));
    });
  }
}

/** The server gets all or nothing, because it can only tell the person that it went well or not. */
export function refuseLeft({ changed, failed }: PutBackPlan): void {
  const named = (paths: readonly string[]) => (paths.length > 10 ? `${paths.slice(0, 10).join(", ")} and ${paths.length - 10} more` : paths.join(", "));
  if (changed.length) throw new Problem("changed", `Somebody else changed this since: ${named(changed)}. Nothing was put back. It can be put back on the computer itself.`);
  if (failed.length) throw new Problem("refused", `This cannot be put back: ${named(failed.map(({ path }) => path))}. ${failed[0]?.why ?? ""} Nothing was put back.`);
}

/** What can be put back in a folder, for the list of its calls. Only reads, so that any process of the app can ask, also while another one makes changes. */
export function canPutBack(folder: string, folderId: string): { calls: string[]; turn: boolean; all: boolean } {
  if (process.platform === "win32") return { calls: [], turn: false, all: false };
  const { lines } = readLines(linesIn(placeOf(folder, folderId)));
  const book = UndoBook.from(lines);
  const old = book.tooMany(undoLimits, Date.now());
  if (old.length) book.apply({ dropped: old, at: Date.now() });
  return book.can();
}
/** Removes everything that was kept for a folder, when it is not linked any more. No process may use it then. */
export function forgetUndo(folder: string, folderId: string): void { rmSync(placeOf(folder, folderId), { recursive: true, force: true }); }

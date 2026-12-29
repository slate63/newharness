import { createHash, randomBytes } from "node:crypto";
import { mkdirSync, readFileSync, renameSync, rmSync, statfsSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { setTimeout as wait } from "node:timers/promises";
import type { FileChange } from "@newharness/protocol";
import { UserError } from "../errors.ts";
import { FileError, openFiles, refusalFor, removeOldTemporaries, type WorkspaceFiles } from "../workspace/files.ts";
import { describer, type Leaf, type Side } from "./differences.ts";
import { IgnoreRules } from "./ignored.ts";
import { DamagedContent, type FolderEntry, Objects, readFolder, writeFolder } from "./objects.ts";
import type { Names, Taken } from "./snapshots.ts";

/** Of which workspace: the folder of the store, the workspace's id, and the folder with its files. */
export type Place = { store: string; workspaceId: string; folder: string };
export type Around = {
  /** Called again and again while the work gets on. */
  alive: () => void;
  /** Asked before contents are written. Refuses by throwing. */
  room: (bytes: number) => Promise<void>;
};

const most = { bytes: 2 * 1024 ** 3, files: 200_000 };
const largestRules = 1024 * 1024;
/** A target that is longer cannot be put back. */
const longestTarget = 1000;
const calmMs = 2000;
const roomAtOnce = 8 * 1024 * 1024;

type Found = { path: string; kind: FolderEntry["kind"] | "other"; size: number; inode: number; stamp: string; /** The last time anything about it changed. */ at: number; /** Of a link. */ target?: string };
/** What is in the workspace now, each folder before what is in it, without what is left out. */
type Seen = {
  found: Map<string, Found>;
  leftOut: number;
  /** What the server has no right to read. Nothing is known of what is in such a folder. */
  closed: string[];
  /** Listed, but gone or something else a moment later. */
  gone: string[];
  tooLarge: boolean;
  /** What the ignore rules leave out, when it was asked for. */
  ignored: string[];
};
/** `damaged`: folders whose list cannot be read, so that nobody knows what was in them. */
type Tree = { entries: Map<string, FolderEntry>; damaged: Set<string> };
type Difference = { path: string; before: FolderEntry; now: Found | undefined; hash: string | undefined };
type Index = { at: number; files: Map<string, { stamp: string; hash: string }>; folders: string[] };

const sha256 = (bytes: Uint8Array | string) => createHash("sha256").update(bytes).digest("hex");
const aboveOf = (path: string) => path.slice(0, Math.max(0, path.lastIndexOf("/")));
const inside = (folder: string, name: string) => (folder === "" ? name : `${folder}/${name}`);
/** The folders above a path, from the top, and the path itself. */
const stepsTo = (path: string) => ["", ...path.split("/").map((_, index, steps) => steps.slice(0, index + 1).join("/"))];
const codeOf = (error: unknown) => (error instanceof FileError ? error.fileCode : undefined);
const unreadable = (path: string) => new UserError("unavailable", `${path || "The workspace"} cannot be read.`);
export const damagedAt = (path: string): UserError => new UserError("unavailable", `This version of ${path} is damaged and cannot be restored.`);
export const goneState = (): UserError => new UserError("not-found", "The state from then is over 30 days old and gone.");
const isWholeTarget = (target: string) => Buffer.byteLength(target) <= longestTarget && !target.includes("\ufffd");
function isTooLarge(found: ReadonlyMap<string, Found>): boolean {
  const files = [...found.values()].filter(({ kind }) => kind !== "folder");
  return files.length > most.files || files.reduce((sum, { size }) => sum + size, 0) > most.bytes;
}
const isGitFolder = (path: string) => /(^|\/)\.git$/.test(path);

/** Takes, compares and puts back the states of one workspace. Runs in a thread of its own. Every way to a file of the workspace is `openFiles`, so no link is followed. */
export class States {
  readonly #place: Place;
  readonly #objects: Objects;
  readonly #files: WorkspaceFiles;
  readonly #around: Around;
  constructor(place: Place, around: Around) {
    this.#place = place;
    this.#objects = new Objects(place.store);
    this.#files = openFiles(place.folder, { caller: "undo" });
    this.#around = around;
  }

  /** `git`: with the folders `.git`, but without the names in them that can make git run something. `also`: files that are taken even where the rules leave them out. */
  async take(git = false, also: readonly string[] = []): Promise<Taken> {
    // A command may be renaming folders. What was seen but could not be stored must be in the state, or going back would take it for newer.
    for (let turn = 0; turn < 3; turn++) {
      const taken = await this.#takeOnce(git, also);
      if (taken) return taken;
    }
    throw new UserError("unavailable", "The files kept changing while they were being saved.");
  }
  async #takeOnce(git: boolean, also: readonly string[]): Promise<Taken | undefined> {
    const at = Date.now();
    const { found, leftOut, closed, gone, tooLarge } = await this.#look({ git, taking: true });
    for (const path of also) await this.#addTo(found, path);
    if (tooLarge || (also.length && isTooLarge(found))) return { missed: "too-large", reason: "The workspace is larger than 2 GB or 200,000 files, so no state was saved." };
    if (closed[0] !== undefined) throw unreadable(closed[0]);

    const index = this.#readIndex();
    const known = [...new Set([...[...index.files.values()].map(({ hash }) => hash), ...index.folders])];
    const away = new Set(await this.#objects.missing(known));
    const stored = new Set(known.filter((hash) => !away.has(hash)));
    const room = this.#reserve();
    const contents = new Map<string, { hash: string; size: number }>();
    const store = async (file: Found): Promise<void> => {
      let bytes: Buffer;
      try { bytes = file.target === undefined ? await this.#files.readBytes(file.path, most.bytes) : Buffer.from(file.target); } catch (error) {
        if (codeOf(error) === "EACCES") throw unreadable(file.path);
        if (!["ENOENT", "ENOTDIR", "EISDIR", "EINVAL"].includes(codeOf(error) ?? "")) throw error;
        gone.push(file.path);
        return;
      }
      contents.set(file.path, { hash: await this.#objects.put(bytes, room), size: bytes.length });
    };
    // Each content is flushed to the disk, which is slow one by one. Large ones do not lie in memory together.
    let some: Found[] = [];
    let together = 0;
    const storeSome = async () => { await Promise.all(some.map(store)); some = []; together = 0; this.#around.alive(); };
    for (const file of found.values()) {
      if (file.kind === "folder") continue;
      const hash = this.#fromIndex(index, file);
      if (hash !== undefined && stored.has(hash)) { contents.set(file.path, { hash, size: file.size }); continue; }
      if (some.length === 8 || together + file.size > 16 * 1024 * 1024) await storeSome();
      some.push(file);
      together += file.size;
    }
    await storeSome();

    if (gone.length) {
      // Between two renames a path is empty for a moment.
      await wait(50);
      for (const path of gone) if (await this.#files.stat(path).catch(() => "something")) return undefined;
      for (const path of gone) found.delete(path);
    }

    const lists = new Map<string, FolderEntry[]>([["", []]]);
    const folders: string[] = [];
    let bytes = 0;
    const add = (path: string, kind: FolderEntry["kind"], hash: string, size: number) => {
      const above = aboveOf(path);
      const list = lists.get(above) ?? [];
      list.push({ kind, hash, size, name: above === "" ? path : path.slice(above.length + 1) });
      lists.set(above, list);
    };
    // From the end, so that what is in a folder comes before it.
    for (const { path, kind } of [...found.values()].reverse()) {
      if (kind !== "folder") {
        const { hash, size } = contents.get(path) as { hash: string; size: number };
        add(path, kind as Leaf, hash, size);
        bytes += size;
        continue;
      }
      const list = writeFolder(lists.get(path) ?? []);
      const hash = sha256(list);
      if (!stored.has(hash)) { await this.#objects.put(list, room); stored.add(hash); this.#around.alive(); }
      folders.push(hash);
      add(path, "folder", hash, 0);
    }
    // Always stored again: that makes it young, and nothing below a young one is cleaned away before somebody names it.
    const snapshot = await this.#objects.put(writeFolder(lists.get("") as FolderEntry[]), room);
    this.#writeIndex({ at, folders, files: new Map([...contents].flatMap(([path, { hash }]) => { const file = found.get(path); return file ? [[path, { stamp: file.stamp, hash }] as const] : []; })) });
    return { snapshot, files: found.size - folders.length, bytes, leftOut };
  }
  /** Adds a file or link that the rules leave out, with the folders above it. */
  async #addTo(found: Map<string, Found>, path: string): Promise<void> {
    if (found.has(path) || refusalFor(path, "undo") !== undefined) return;
    // What cannot be reached now cannot be replaced either.
    const file = await this.#direct(path).catch(() => undefined);
    if (!file || file.kind === "folder" || file.kind === "other") return;
    if (file.target !== undefined && !isWholeTarget(file.target)) throw unreadable(path);
    for (const step of stepsTo(path).slice(1, -1)) if (!found.has(step)) found.set(step, { path: step, kind: "folder", size: 0, inode: 0, at: Infinity, stamp: "" });
    found.set(path, file);
    this.#around.alive();
  }
  /** Asks for room in larger steps, one question at a time. */
  #reserve(): (bytes: number) => Promise<void> {
    let [granted, wanted] = [0, 0];
    let asked = Promise.resolve();
    return (bytes) => {
      wanted += bytes;
      asked = asked.then(async () => {
        if (wanted <= granted) return;
        const more = Math.max(wanted - granted, roomAtOnce);
        await this.#around.room(more);
        granted += more;
      });
      return asked;
    };
  }

  /** What git would not see here. */
  async ignored(most: number): Promise<string[]> { return (await this.#look({ mostIgnored: most })).ignored.sort(); }
  async names(most: { files: number; ignored: number }): Promise<Names> {
    const { found, ignored, closed } = await this.#look({ mostIgnored: most.ignored }), files: string[] = [];
    for (const { path, kind } of found.values()) if (kind === "file" || kind === "run") files.push(path);
    return { files: files.sort().slice(0, most.files), ignored: ignored.sort(), closed: closed.sort() };
  }

  async #look({ git = false, taking = false, mostIgnored = 0 } = {}): Promise<Seen> {
    const seen: Seen = { found: new Map(), leftOut: 0, closed: [], gone: [], tooLarge: false, ignored: [] };
    let [bytes, files, folders] = [0, 0, 0];
    const exclude = await this.#rulesAt(".git/info/exclude").catch(() => undefined);
    const open: { path: string; rules?: IgnoreRules }[] = [{ path: "" }];
    for (let folder = open.pop(); folder; folder = open.pop()) {
      const { path: at } = folder;
      this.#around.alive();
      let entries: Awaited<ReturnType<WorkspaceFiles["list"]>>;
      let rules: IgnoreRules;
      try {
        if (taking) removeOldTemporaries(this.#place.folder, at);
        entries = await this.#files.list(at);
      } catch (error) {
        if (codeOf(error) === "EACCES") seen.closed.push(at);
        else if (at === "" || !["ENOENT", "ENOTDIR"].includes(codeOf(error) ?? "")) throw error;
        else seen.gone.push(at);
        continue;
      }
      try {
        const text = folder.rules !== IgnoreRules.none && entries.some(({ name, kind }) => name === ".gitignore" && kind === "file") ? await this.#rulesAt(inside(at, ".gitignore")) : undefined;
        rules = folder.rules ? folder.rules === IgnoreRules.none ? folder.rules : folder.rules.enter(at, text) : IgnoreRules.top(exclude, text);
      } catch {
        // Without its rules nobody can say what is left out here, so nothing here is taken or removed.
        seen.closed.push(inside(at, ".gitignore"));
        continue;
      }
      for (const { name, kind, bytes: size, modifiedMs, changedMs, inode, executable } of entries) {
        const path = inside(at, name);
        // Two names that cannot be read as text can look the same.
        if (seen.found.has(path)) continue;
        if (refusalFor(path, git ? "git" : "undo") !== undefined) { if (refusalFor(path, "unpack") !== undefined) seen.leftOut++; continue; }
        const ofGit = isGitFolder(path);
        if (ofGit && kind !== "folder") continue;
        if (!ofGit && rules.ignores(path, kind === "folder")) { if (seen.ignored.length < mostIgnored) seen.ignored.push(kind === "folder" ? `${path}/` : path); continue; }
        if (kind === "other") { seen.leftOut++; continue; }
        const file: Found = { path, kind: executable ? "run" : kind, size: kind === "folder" ? 0 : size, inode, at: Math.max(modifiedMs, changedMs), stamp: [kind, executable, size, modifiedMs, changedMs, inode].join(":") };
        if (kind === "link") {
          let target: string;
          try { target = await this.#files.readLink(path); } catch { seen.gone.push(path); continue; }
          // One that is no text would not be the same afterwards.
          if (!isWholeTarget(target)) { seen.leftOut++; continue; }
          file.target = target;
        }
        seen.found.set(path, file);
        if (kind === "folder") { folders++; open.push({ path, rules: ofGit ? IgnoreRules.none : rules }); } else { files++; bytes += size; }
        if (taking && (bytes > most.bytes || files > most.files || folders > most.files)) return { ...seen, tooLarge: true };
      }
    }
    return seen;
  }
  /** Undefined when there is no such file, or it is a link, which git does not read either. */
  async #rulesAt(path: string): Promise<string | undefined> {
    try { return (await this.#files.readBytes(path, largestRules)).toString(); } catch (error) {
      if (["ENOENT", "ENOTDIR", "EISDIR", "EINVAL"].includes(codeOf(error) ?? "")) return undefined;
      throw error;
    }
  }

  /** What was in the workspace, without what an undo may not write. */
  async #tree(snapshot: string): Promise<Tree> {
    const tree: Tree = { entries: new Map(), damaged: new Set() };
    const listOf = async (hash: string) => { const bytes = await this.#read(hash); return bytes && readFolder(bytes); };
    if ((await this.#objects.missing([snapshot])).length) throw goneState();
    const top = await listOf(snapshot);
    if (!top) throw new DamagedContent();
    const open = [{ at: "", list: top }];
    for (let folder = open.pop(); folder; folder = open.pop()) {
      this.#around.alive();
      for (const entry of folder.list) {
        const path = inside(folder.at, entry.name);
        if (entry.name === "" || entry.name.includes("/") || refusalFor(path, "undo") !== undefined) continue;
        tree.entries.set(path, entry);
        if (entry.kind !== "folder") continue;
        const list = await listOf(entry.hash);
        if (list) open.push({ at: path, list }); else tree.damaged.add(path);
      }
    }
    return tree;
  }
  /** Undefined when it is not there or is damaged. */
  async #read(hash: string): Promise<Buffer | undefined> {
    try { return await this.#objects.read(hash); } catch (error) { if (error instanceof DamagedContent) return undefined; throw error; }
  }

  /**
   * Whether a path that is not in the state may be something it left out, by the rules that held then or because its folder is damaged. That is
   * not newer, and is never removed. The rules may have changed since, and with them what is left out today.
   */
  #leftOutOf({ entries, damaged }: Tree): (path: string, isFolder: boolean) => Promise<boolean> {
    const known = new Map<string, IgnoreRules | undefined>();
    /** Undefined when they cannot be read any more. */
    const rulesOf = async (folder: string): Promise<IgnoreRules | undefined> => {
      if (known.has(folder)) return known.get(folder);
      const above = folder === "" ? undefined : await rulesOf(aboveOf(folder));
      const own = entries.get(inside(folder, ".gitignore"));
      const bytes = own && own.kind !== "link" && own.kind !== "folder" ? await this.#read(own.hash) : null;
      const text = bytes?.toString();
      const rules = bytes === undefined || (folder !== "" && !above) ? undefined
        : above ? above.enter(folder, text) : IgnoreRules.top(await this.#rulesAt(".git/info/exclude").catch(() => undefined), text);
      known.set(folder, rules);
      return rules;
    };
    return async (path, isFolder) => {
      for (const step of stepsTo(path).slice(1)) {
        const above = aboveOf(step);
        if (damaged.has(above)) return true;
        const rules = await rulesOf(above);
        if (!rules || rules.ignores(step, isFolder || step !== path)) return true;
      }
      return false;
    };
  }

  /** What is there now under a name of the state that was not found on the way, because the rules leave it out today. */
  async #direct(path: string): Promise<Found | undefined> {
    const stat = await this.#files.stat(path).catch((error) => { if (codeOf(error) === "ENOTDIR") return undefined; throw error; });
    if (!stat) return undefined;
    const target = stat.kind === "link" ? await this.#files.readLink(path) : undefined;
    return { path, kind: stat.executable ? "run" : stat.kind, size: stat.bytes, inode: stat.inode, at: Infinity, stamp: "", ...(target === undefined ? {} : { target }) };
  }
  async #hashNow(file: Found, index: Index): Promise<string | undefined> {
    if (file.kind === "folder" || file.kind === "other") return undefined;
    if (file.target !== undefined) return sha256(file.target);
    // Unreadable is not the same as gone, but it is no known content either.
    return this.#fromIndex(index, file) ?? await this.#files.hash(file.path).catch(() => null) ?? undefined;
  }
  async #compare(tree: Tree) {
    const { found, closed } = await this.#look();
    if (closed.includes("")) throw unreadable("");
    const index = this.#readIndex();
    const leftOut = this.#leftOutOf(tree);
    const differences: Difference[] = [];
    /** What cannot be looked at. */
    const unknown = new Set<string>();
    /** Files that have a name of the state, though they were found under another: some disks take two names for the same. They are not newer. */
    const same = new Set<number>();
    for (const [path, before] of tree.entries) {
      this.#around.alive();
      let now = found.get(path);
      if (!now) {
        try { now = await this.#direct(path); } catch { unknown.add(path); }
        if (now) same.add(now.inode);
      }
      if (before.kind === "folder" && now?.kind === "folder") continue;
      const hash = now && await this.#hashNow(now, index);
      if (now?.kind !== before.kind || hash !== before.hash) differences.push({ path, before, now, hash });
    }
    const newer: Found[] = [];
    for (const file of found.values()) if (!tree.entries.has(file.path) && !same.has(file.inode) && !(await leftOut(file.path, file.kind === "folder"))) newer.push(file);
    return { differences, newer, unknown, closed };
  }

  /** `to` left out: the files now. */
  async changes(from: string, to?: string): Promise<FileChange[]> {
    const describe = describer();
    const changes: FileChange[] = [];
    const add = async (path: string, before: Side | undefined, after: Side | undefined) => { if (before || after) changes.push(await describe(path, before, after)); this.#around.alive(); };
    const stored = (entry: FolderEntry | undefined): Side | undefined => (!entry || entry.kind === "folder" ? undefined : { kind: entry.kind, size: entry.size, read: () => this.#read(entry.hash) });
    const present = (file: Found | undefined): Side | undefined => (!file || file.kind === "folder" || file.kind === "other" ? undefined : {
      kind: file.kind, size: file.size,
      read: async () => (file.target === undefined ? this.#files.readBytes(file.path, 1024 * 1024).catch(() => undefined) : Buffer.from(file.target)),
    });
    const old = await this.#tree(from);
    if (to !== undefined) {
      const later = await this.#tree(to);
      const unknown = (tree: Tree, path: string) => stepsTo(path).some((step) => tree.damaged.has(step));
      for (const path of new Set([...old.entries.keys(), ...later.entries.keys()])) {
        const [before, after] = [old.entries.get(path), later.entries.get(path)];
        if ((before?.kind === after?.kind && before?.hash === after?.hash) || (!before && unknown(old, path)) || (!after && unknown(later, path))) continue;
        await add(path, stored(before), stored(after));
      }
    } else {
      const { differences, newer, unknown } = await this.#compare(old);
      for (const { path, before, now } of differences) if (!unknown.has(path)) await add(path, stored(before), present(now));
      for (const file of newer) await add(file.path, undefined, present(file));
    }
    return changes.sort((a, b) => (a.path < b.path ? -1 : 1));
  }

  /** Doing it again finishes one that was cut short, because each step brings one path to what it was. */
  async restore(snapshot: string): Promise<{ restored: number; removed: number; failed: string[] }> {
    const tree = await this.#tree(snapshot);
    const { differences, newer, closed } = await this.#compare(tree);
    this.#needRoom(differences);
    const failed = new Set([...tree.damaged, ...closed]);
    let [restored, removed] = [0, 0];
    const attempt = async (path: string, work: () => Promise<void>) => { this.#around.alive(); try { await work(); } catch { failed.add(path); } };

    const left = new Map(newer.map((file) => [file.path, file]));
    const removeNewer = async (file: Found): Promise<void> => {
      if (!left.delete(file.path)) return;
      const now = await this.#files.stat(file.path).catch((error) => { if (codeOf(error) === "ENOTDIR") return undefined; throw error; });
      if (!now) return;
      // Something else has taken its place since, and nobody asked for that to go.
      if (now.inode !== file.inode || (now.kind === "folder") !== (file.kind === "folder")) throw new Error("It changed meanwhile.");
      // What a folder still holds was left out, or could not be removed.
      if (now.kind === "folder" && (await this.#files.list(file.path)).length) return;
      await this.#files.remove(file.path);
      if (now.kind !== "folder") removed++;
    };
    const clear = async (path: string): Promise<void> => {
      for (const file of [...left.values()].filter((each) => each.path.startsWith(`${path}/`)).reverse()) await attempt(file.path, () => removeNewer(file));
      await this.#clearName(path);
    };
    for (const difference of differences) await attempt(difference.path, async () => {
      await this.#putBack(difference, clear);
      if (difference.before.kind !== "folder") restored++;
    });
    // What is in a folder goes before it.
    for (const file of newer.reverse()) await attempt(file.path, () => removeNewer(file));
    return { restored, removed, failed: [...failed].sort() };
  }
  async restoreFile(snapshot: string, path: string): Promise<void> {
    const refusal = path === "" ? "This cannot be used as a path here." : refusalFor(path, "undo");
    if (refusal !== undefined) throw new UserError("refused", refusal);
    const tree = await this.#tree(snapshot);
    const before = tree.entries.get(path);
    const now = await this.#direct(path);
    if (before?.kind === "folder" || (!before && now?.kind === "folder")) throw new UserError("invalid", `${path} is a folder.`);
    if (before) {
      const hash = now && await this.#hashNow(now, this.#readIndex());
      if (now?.kind !== before.kind || hash !== before.hash) await this.#putBack({ path, before, now, hash }, (name) => this.#clearName(name));
      return;
    }
    if (stepsTo(path).some((step) => tree.damaged.has(step))) throw damagedAt(path);
    if (!now) return;
    if (!(await this.#look()).found.has(path) || await this.#leftOutOf(tree)(path, false)) throw new UserError("invalid", `${path} is left out of the saved states, so it stays as it is.`);
    await this.#files.remove(path);
  }
  /** A folder that holds something stays, and so what was to take its place is not put back. */
  async #clearName(path: string): Promise<void> { if (await this.#files.stat(path)) await this.#files.remove(path); }
  async #putBack({ path, before, now, hash }: Difference, clear: (path: string) => Promise<void>): Promise<void> {
    const isFile = now?.kind === "file" || now?.kind === "run";
    if (before.kind === "folder") {
      if (now) await clear(path);
      await this.#files.makeFolder(path);
    } else if (isFile && before.kind !== "link" && hash === before.hash) {
      await this.#files.setExecutable(path, before.kind === "run");
    } else {
      // Read before anything gives way to it.
      const bytes = await this.#read(before.hash);
      if (!bytes) throw damagedAt(path);
      if (now && (!isFile || before.kind === "link")) await clear(path);
      if (before.kind === "link") await this.#files.link(path, bytes.toString());
      else await this.#files.writeBytes(path, bytes, { executable: before.kind === "run" });
    }
  }
  /** Each file is written beside the old one, which goes afterwards. */
  #needRoom(differences: readonly Difference[]): void {
    const sizes = differences.flatMap(({ before, now, hash }) => (before.kind === "folder" || before.hash === hash ? [] : [{ size: before.size, more: Math.max(0, before.size - (now?.size ?? 0)) + 4096 }]));
    if (!sizes.length) return;
    const { bavail, bsize } = statfsSync(this.#place.folder);
    const needed = sizes.reduce((sum, { more }) => sum + more, 0) + sizes.reduce((largest, { size }) => Math.max(largest, size), 0);
    if (needed > bavail * bsize) throw new UserError("unavailable", "There is no room to put the files back. Nothing was changed. Delete something first.");
  }

  /** What the last state found, so that a file that has not changed is not read again. */
  #fromIndex({ at, files }: Index, file: Found): string | undefined {
    const known = files.get(file.path);
    // One that had just been changed may have been changed again without another time on it.
    return known?.stamp === file.stamp && file.at < at - calmMs ? known.hash : undefined;
  }
  /** Its first line is the hash of the rest: a wrong one would lose a change, and none only costs time. */
  #readIndex(): Index {
    try {
      const text = readFileSync(join(this.#place.store, "index", this.#place.workspaceId), "utf8");
      if (text.slice(0, 64) === sha256(text.slice(65))) {
        const { at, files, folders } = JSON.parse(text.slice(65)) as { at: number; files: [string, string, string][]; folders: string[] };
        return { at, folders, files: new Map(files.map(([path, stamp, hash]) => [path, { stamp, hash }])) };
      }
    } catch { /* There is none, or it is damaged. */ }
    return { at: 0, files: new Map(), folders: [] };
  }
  #writeIndex({ at, files, folders }: Index): void {
    const text = JSON.stringify({ at, files: [...files].map(([path, { stamp, hash }]) => [path, stamp, hash]), folders });
    // Cleaning removes it there when this is cut short.
    const temporary = join(this.#place.store, "unfinished", randomBytes(12).toString("hex"));
    try { mkdirSync(join(this.#place.store, "index"), { mode: 0o700 }); } catch (error) { if ((error as NodeJS.ErrnoException).code !== "EEXIST") return; }
    try {
      writeFileSync(temporary, `${sha256(text)}\n${text}`, { mode: 0o600 });
      renameSync(temporary, join(this.#place.store, "index", this.#place.workspaceId));
    } catch { rmSync(temporary, { force: true }); }
  }
}

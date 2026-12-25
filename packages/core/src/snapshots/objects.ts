import { createHash, randomBytes } from "node:crypto";
import { closeSync, fsync, fsyncSync, futimesSync, lstatSync, mkdirSync, openSync, renameSync, rmSync, unlinkSync, utimesSync, writeFile } from "node:fs";
import { lstat, readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { promisify } from "node:util";
import { deflateRaw, inflateRaw } from "node:zlib";
import { UserError } from "../errors.ts";

const [write, flush, deflate, inflate] = [
  promisify<number, Uint8Array, void>(writeFile), promisify(fsync), promisify<Uint8Array, Buffer>(deflateRaw), promisify<Uint8Array, Buffer>(inflateRaw),
];
const hour = 3_600_000;
const piece = 1024 * 1024;
/** Work on much at once must not hold up everyone on the server. */
const breath = () => new Promise<void>((done) => { setImmediate(done); });

/** A content whose bytes are not those it is named by. */
export class DamagedContent extends UserError {
  constructor() { super("unavailable", "This version is damaged and cannot be restored."); }
}
export const isHash = (text: unknown): text is string => typeof text === "string" && /^[0-9a-f]{64}$/.test(text);
/** A name becomes a path, so nothing else gets that far. */
export function checkHash(text: unknown): string {
  if (!isHash(text)) throw new UserError("invalid", "That is not the name of a content.");
  return text;
}
async function hashOf(bytes: Uint8Array): Promise<string> {
  const hash = createHash("sha256");
  for (let from = 0; from < bytes.length; from += piece) { if (from) await breath(); hash.update(bytes.subarray(from, from + piece)); }
  return hash.digest("hex");
}

/** `run` is a file that can be run. The content of a `link` is its target, and that of a `folder` is its list. */
export type FolderEntry = { kind: "file" | "run" | "link" | "folder"; hash: string; size: number; name: string };
const entryLine = /^(file|run|link|folder) ([0-9a-f]{64}) (\d{1,16}) (".*")$/;
/** Longer than any line a name of 255 bytes can give. */
const longestLine = 4000;
/** The list of a folder as a content: the same entries always give the same bytes. */
export function writeFolder(entries: readonly FolderEntry[]): Buffer {
  const sorted = entries.map((entry) => ({ entry, name: Buffer.from(entry.name) })).sort((a, b) => Buffer.compare(a.name, b.name));
  return Buffer.from(sorted.map(({ entry: { kind, hash, size, name } }) => `${kind} ${hash} ${size} ${JSON.stringify(name)}\n`).join(""));
}
/** Undefined when the bytes are no such list. Cleaning finds with this what a folder holds, so the form is written and read only here. */
export function readFolder(bytes: Buffer): FolderEntry[] | undefined {
  const entries: FolderEntry[] = [];
  for (let from = 0; from < bytes.length;) {
    const end = bytes.indexOf(10, from);
    if (end < 0 || end - from > longestLine) return undefined;
    const [, kind, hash, size, quoted] = entryLine.exec(bytes.toString("utf8", from, end)) ?? [];
    if (!kind || !hash || !quoted) return undefined;
    let name: unknown;
    try { name = JSON.parse(quoted); } catch { return undefined; }
    if (typeof name !== "string") return undefined;
    entries.push({ kind: kind as FolderEntry["kind"], hash, size: Number(size), name });
    from = end + 1;
  }
  return entries;
}

function syncFolder(folder: string): void {
  // Windows refuses this for a folder.
  if (process.platform === "win32") return;
  const opened = openSync(folder, "r");
  try { fsyncSync(opened); } finally { closeSync(opened); }
}
const codeOf = (error: unknown) => (error as NodeJS.ErrnoException | undefined)?.code ?? "";
function said(error: unknown): unknown {
  if (codeOf(error) === "ENOENT") return new UserError("not-found", "What these files belong to no longer exists.");
  if (["ENOSPC", "EDQUOT"].includes(codeOf(error))) return new UserError("unavailable", "There is no room left. Nothing was changed.");
  return error;
}
async function orNothing<T>(work: Promise<T>): Promise<T | undefined> {
  try { return await work; } catch (error) { if (codeOf(error) === "ENOENT") return undefined; throw error; }
}

/**
 * Contents in a folder, each under its SHA-256. The first byte of a file says whether the rest is the content as it is (0) or deflated (1).
 * Nothing here waits for anything else that uses the folder: `Snapshots` sees to that.
 */
export class Objects {
  readonly #root: string;
  /** Contents that were read and are no folders, so that they are not read at every cleaning. */
  #plain = new Set<string>();
  /** Folders whose own names are on the disk for certain. */
  readonly #lasting = new Set<string>();
  constructor(root: string) { this.#root = root; }

  #path(hash: string): string { return join(this.#root, "objects", checkHash(hash).slice(0, 2), hash.slice(2)); }

  /** `room` is asked before anything is written, and refuses by throwing. `lasting`: also its name is on the disk when this is done, so that it is there after a power cut. */
  async put(bytes: Uint8Array, room?: (bytes: number) => Promise<void>, lasting = false): Promise<string> {
    const hash = await this.#put(bytes, room);
    if (!lasting) return hash;
    const folder = join(this.#path(hash), "..");
    syncFolder(folder);
    // Those above it only change when a folder is made.
    if (!this.#lasting.has(folder)) for (const above of [join(this.#root, "objects"), this.#root, join(this.#root, "..")]) syncFolder(above);
    this.#lasting.add(folder);
    return hash;
  }
  async #put(bytes: Uint8Array, room?: (bytes: number) => Promise<void>): Promise<string> {
    const hash = await hashOf(bytes);
    // First made young, then read: a cleaning that comes between leaves it, or it is found missing here.
    if (this.#touch(hash) && await this.#isWhole(hash)) return hash;
    const deflated = await deflate(bytes);
    const smaller = deflated.length <= bytes.length * 0.9;
    await room?.(1 + (smaller ? deflated : bytes).length);
    try { await this.#write(hash, smaller ? 1 : 0, smaller ? deflated : bytes); } catch (error) { throw said(error); }
    return hash;
  }
  #touch(hash: string): boolean {
    const now = new Date();
    try { utimesSync(this.#path(hash), now, now); return true; } catch (error) { if (codeOf(error) === "ENOENT") return false; throw error; }
  }
  async #isWhole(hash: string): Promise<boolean> {
    try { return await this.read(hash) !== undefined; } catch (error) { if (error instanceof DamagedContent) return false; throw error; }
  }
  /**
   * What makes a name is done without waiting, so that whoever deletes the whole folder finds nobody in the middle of it. The folder above
   * the store is never made: when it is gone, the person or the incognito conversation is, and nothing may be left of them.
   */
  async #write(hash: string, first: 0 | 1, bytes: Uint8Array): Promise<void> {
    const path = this.#path(hash);
    const unfinished = join(this.#root, "unfinished");
    for (const folder of [this.#root, unfinished, join(this.#root, "objects"), join(path, "..")]) {
      try { mkdirSync(folder, { mode: 0o700 }); } catch (error) { if (codeOf(error) !== "EEXIST") throw error; }
    }
    const temporary = join(unfinished, randomBytes(12).toString("hex"));
    const file = openSync(temporary, "wx", 0o600);
    try {
      try {
        await write(file, Uint8Array.of(first));
        await write(file, bytes);
        // The age is measured by the server's clock, which that of a mounted disk can differ from.
        futimesSync(file, new Date(), new Date());
        // A name on the disk before its bytes would be an empty file after a power cut.
        await flush(file);
      } finally { closeSync(file); }
      renameSync(temporary, path);
    } catch (error) { rmSync(temporary, { force: true }); throw error; }
  }

  async read(hash: string): Promise<Buffer | undefined> {
    const stored = await orNothing(readFile(this.#path(hash)));
    if (!stored) return undefined;
    let bytes: Buffer = stored.subarray(1);
    if (stored[0] === 1) try { bytes = await inflate(bytes); } catch { throw new DamagedContent(); }
    if ((stored[0] !== 0 && stored[0] !== 1) || await hashOf(bytes) !== hash) throw new DamagedContent();
    return bytes;
  }

  async missing(hashes: readonly string[]): Promise<string[]> {
    const paths = hashes.map((hash) => ({ hash, path: this.#path(hash) }));
    const away: string[] = [];
    for (let from = 0; from < paths.length; from += 100) {
      const some = await Promise.all(paths.slice(from, from + 100).map(async ({ hash, path }) => ({ hash, bytes: (await orNothing(lstat(path)))?.size ?? 0 })));
      // Every content has a first byte of its own.
      away.push(...some.filter(({ bytes }) => bytes === 0).map(({ hash }) => hash));
    }
    return away;
  }

  /**
   * Removes every content that is older than an hour and that neither `names` nor anything kept leads to. All that is kept is found first,
   * so nothing goes when the names fail, or when a folder among them cannot be read and nobody knows what it holds.
   */
  async clean(names: () => Iterable<string>): Promise<{ freed: number }> {
    const young = Date.now() - hour;
    const named = [...names()].map(checkHash);
    const stored = await this.#stored();
    // A folder stored a moment ago may be about to be named, and what it holds can be old.
    const kept = await this.#reached([...named, ...stored.filter(({ at }) => at >= young).map(({ hash }) => hash)]);
    const unfinished = join(this.#root, "unfinished");
    const paths = [...stored.filter(({ hash }) => !kept.has(hash)).map(({ hash }) => this.#path(hash)), ...(await orNothing(readdir(unfinished)) ?? []).map((name) => join(unfinished, name))];
    let freed = 0;
    for (const [index, path] of paths.entries()) {
      if (index % 100 === 99) await breath();
      // Looked at again: it may have been stored a second time since.
      const now = lstatSync(path, { throwIfNoEntry: false });
      if (!now?.isFile() || now.mtimeMs >= young) continue;
      unlinkSync(path);
      freed += now.size;
    }
    return { freed };
  }
  /** Removes every content but these at once, however young, and whatever was not finished. Only for a store with one user, who keeps nothing else just now. */
  async keepOnly(names: ReadonlySet<string>): Promise<void> {
    const objects = join(this.#root, "objects"), unfinished = join(this.#root, "unfinished");
    for (const start of await orNothing(readdir(objects)) ?? []) {
      for (const rest of await orNothing(readdir(join(objects, start))) ?? []) if (isHash(start + rest) && !names.has(start + rest)) rmSync(join(objects, start, rest), { force: true });
    }
    for (const name of await orNothing(readdir(unfinished)) ?? []) rmSync(join(unfinished, name), { force: true });
  }
  async #stored(): Promise<{ hash: string; at: number }[]> {
    const objects = join(this.#root, "objects");
    const stored: { hash: string; at: number }[] = [];
    for (const start of (await orNothing(readdir(objects)) ?? []).filter((name) => /^[0-9a-f]{2}$/.test(name))) {
      for (const rest of await orNothing(readdir(join(objects, start))) ?? []) {
        const stat = isHash(start + rest) ? await orNothing(lstat(join(objects, start, rest))) : undefined;
        if (stat) stored.push({ hash: start + rest, at: stat.mtimeMs });
      }
    }
    return stored;
  }
  /** These and everything in the folders among them. A name says not whether it is a folder's, so each is read once. */
  async #reached(names: readonly string[]): Promise<Set<string>> {
    const reached = new Set(names);
    // Apart from what was reached: a file can have the same bytes as the list of a folder.
    const opened = new Set<string>();
    const plain = new Set<string>();
    const open = [...reached];
    for (let hash = open.pop(); hash !== undefined; hash = open.pop()) {
      if (opened.has(hash)) continue;
      opened.add(hash);
      if (this.#plain.has(hash)) { plain.add(hash); continue; }
      const bytes = await this.read(hash);
      if (!bytes) continue;
      const entries = readFolder(bytes);
      if (!entries) plain.add(hash);
      for (const entry of entries ?? []) { reached.add(entry.hash); if (entry.kind === "folder") open.push(entry.hash); }
    }
    this.#plain = plain;
    return reached;
  }
}

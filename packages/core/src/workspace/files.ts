import { createHash, randomBytes } from "node:crypto";
import { close, closeSync, constants, fchmodSync, fstatSync, fsync, ftruncateSync, lstatSync, mkdirSync, openSync, read, readdirSync, readlinkSync, realpathSync, renameSync, rmdirSync, type Stats, symlinkSync, unlinkSync, write } from "node:fs";
import { join, resolve } from "node:path";
import { promisify } from "node:util";
import { foldersHold, inFolder, openInside, pathOf, steadily } from "@newharness/sandbox";
import { UserError } from "../errors.ts";

/** Who asks for a change. It decides which names may be changed, see `refusalFor`. */
export type FilesCaller = "model" | "person" | "clone" | "git" | "unpack" | "undo" | "runner" | "copy";
export type FileCode = "ENOENT" | "EACCES" | "EROFS" | "EEXIST" | "ENOTDIR" | "EISDIR" | "ENOTEMPTY" | "EFBIG" | "ENOSPC" | "EINVAL" | "EBUSY" | "ECHANGED";
const errorCodes = {
  ENOENT: "not-found", EACCES: "refused", EROFS: "refused", EEXIST: "conflict", ENOTDIR: "refused", EISDIR: "invalid", ENOTEMPTY: "conflict",
  EFBIG: "invalid", ENOSPC: "unavailable", EINVAL: "invalid", EBUSY: "conflict", ECHANGED: "conflict",
} as const;
/** `message` is a sentence for a person or the model. */
export class FileError extends UserError {
  readonly fileCode: FileCode;
  constructor(fileCode: FileCode, message: string) { super(errorCodes[fileCode], message); this.fileCode = fileCode; }
}
/** What a file is to hold. What comes in parts has to come quickly, because every other change to the workspace waits until it is written. */
export type Content = Uint8Array | AsyncIterable<Uint8Array>;
/** `inode` and `bornMs`: its number and when it was made, read where it was made. A disk gives the number of a folder that is gone to the next one, so only both together say which one is meant. */
export type MadeFolder = { path: string; inode: number; bornMs: number };
export type FileStat = { kind: "file" | "folder" | "link" | "other"; bytes: number; modifiedMs: number; changedMs: number; /** When it was made, where the disk knows it. */ bornMs: number; inode: number; executable: boolean; /** Who may read, write and run it, as the disk has it: nine bits. */ mode: number };

/** Paths are relative to the root, with `/`. "" is the root itself. Every function answers EINVAL for a path that is not plain, and ENOTDIR for one that leads through a link. */
export interface WorkspaceFiles {
  /** Undefined when nothing is there. Says what a link is, never what it leads to. */
  stat(path: string): Promise<FileStat | undefined>;
  list(path: string): Promise<({ name: string } & FileStat)[]>;
  /** Tells of everything below a folder, each folder before what is in it, and links as links. `named` is false for what no path here leads to, such as a name that is no text. */
  below(path: string, visit: (found: FileStat & { path: string; named: boolean }) => void): Promise<void>;
  /** Refuses a link, a folder, and with EFBIG more than `limit` bytes. */
  readBytes(path: string, limit: number): Promise<Buffer>;
  readPart(path: string, from: number, length: number): Promise<Buffer>;
  /** SHA-256 of the content as 64 hex digits; null when there is no file. */
  hash(path: string): Promise<string | null>;
  /**
   * Makes the folders above it. `base` is the hash the file must still have, or null when there may be none; left out, any regular file is replaced.
   * EISDIR for a folder, EINVAL for a link or a special file. `executable` left out: as it was. `mode`: all of the file's rights, for one that is put back. `made`: as for `makeFolder`.
   */
  writeBytes(path: string, content: Content, options?: { base?: string | null; executable?: boolean; mode?: number; made?: MadeFolder[] }): Promise<{ created: boolean; hash: string }>;
  /** Makes the folders above it too. One that is there already is fine. `made`: gets each folder at once when it is made, so that it is known also when this fails. */
  makeFolder(path: string, made?: MadeFolder[]): Promise<void>;
  /**
   * A folder that holds something only with `everything`; ENOTEMPTY otherwise. A link is removed, not followed. Refused when it holds a name protected for this caller.
   * With `expected`, everything is first shown to it, and ECHANGED when it does not know one of them. Should one turn up while others are being removed, it stays, and so does what was not removed yet.
   */
  remove(path: string, options?: { everything?: boolean; expected?: (path: string, stat: FileStat) => boolean }): Promise<void>;
  /** Never over something: EEXIST. The folder it goes to must be there. Refused when the old or the new name is protected for this caller, or the folder holds a protected name. */
  move(from: string, to: string): Promise<void>;
  /** The target is kept as it is given; nothing here ever follows it. */
  link(path: string, target: string): Promise<void>;
  readLink(path: string): Promise<string>;
  /** The path with each name as the disk has it. A disk can take several spellings for one name, and only this says which file is meant. What is not there keeps the name it was given. */
  written(path: string): Promise<string>;
  setExecutable(path: string, on: boolean): Promise<void>;
}
export type FilesOptions = {
  caller: FilesCaller;
  /** False: every change answers EROFS. */
  writable?: boolean;
  /** Why, for the end of a sentence. */
  refusal?: string;
  /** Why this caller removes nothing here, as a sentence. */
  keepsAll?: string;
  /** Told before a temporary file is made (true) and when it is gone (false), so that one that a crash leaves behind can be found. Throwing before keeps it from being made. */
  temporary?: (path: string, there: boolean) => void;
  /** A helper's limit. */
  mayWrite?: (path: string) => boolean;
  /** Files that a running command has mounted one by one. A rename would detach the mount, so these are written in place. */
  inPlace?: (path: string) => boolean;
  /** Whether a command runs in the sandbox on this root now. It has protected files mounted over themselves, so a person and an undo leave those alone meanwhile. */
  commandRuns?: () => boolean;
  /** Awaited before each change: waits, or throws, while the files are being replaced as a whole. */
  before?: () => Promise<void>;
};

/** Inside a workspace, these can run code or redirect tools later, so the model may never write them. */
export const protectedNames: readonly string[] = [
  ".git/hooks", ".git/config", ".git/info", ".gitmodules", ".bashrc", ".bash_profile", ".profile", ".zshrc", ".zprofile", ".envrc",
  ".mcp.json", ".vscode", ".idea", ".agents", ".claude", ".npmrc", ".yarnrc.yml",
];
/** What in a repository can make git run something or look elsewhere. */
const lastingNames = ["config", "config.worktree", "hooks", "info", "commondir", "gitdir", "modules", "worktrees", "objects/info/alternates"];
const temporaryName = /^\.nh-[0-9a-f]{12}\.tmp$/;
/** A file that is being written, before it gets its name. */
export const isTemporary = (name: string): boolean => temporaryName.test(name);
/** The same names, for git and ripgrep. */
export const temporaryGlob = `.nh-${"[0-9a-f]".repeat(12)}.tmp`;
const longestPath = 1000;
/** A file that is written in place is held in memory meanwhile, to put it back. */
const largestInPlace = 100 * 1024 * 1024;

/** A name as the least strict disk reads it: some know no case, some pass over invisible characters or dots and spaces at the end. */
function plain(step: string): string {
  const name = step.normalize("NFC").toLowerCase().replace(/\u200c|\u200d|[\u200e\u200f\u202a-\u202e\u206a-\u206f\ufeff]/g, "").replace(/(?!^)[. ]+$/, "");
  return name === "git~1" ? ".git" : name;
}
/** A name as the most generous disk there is could read it: also with other forms of its letters, and without any character that cannot be seen. Only for comparing names. */
export const foldedName = (name: string): string => plain(name.replace(/[\p{Cc}\p{Cf}\p{Default_Ignorable_Code_Point}]/gu, "").normalize("NFKC").toUpperCase().toLowerCase().normalize("NFKC"));
/** The folder whose `.git` this path is, or lies in: "" for the top one. Undefined for any other path. */
export function repositoryOf(path: string): string | undefined {
  const steps = path.split("/");
  const at = steps.findIndex((step) => plain(step) === ".git");
  return at < 0 ? undefined : steps.slice(0, at).join("/");
}
const isOrBelow = (path: string, name: string) => path === name || path.startsWith(`${name}/`);
export function isProtected(path: string): boolean {
  const steps = path.split("/").map(plain);
  return steps.includes(".git") || protectedNames.some((name) => isOrBelow(steps.join("/"), name));
}
function lastingIn(path: string): string | undefined {
  const steps = path.split("/").map(plain);
  for (const [index, step] of steps.entries()) {
    const inner = step === ".git" ? steps.slice(index + 1).join("/") : "";
    const found = inner && lastingNames.find((name) => isOrBelow(inner, name));
    if (found) return found;
  }
  return undefined;
}
/** Folders that git looks through for a lasting name. A file or link in their place would lead it to one elsewhere. */
const leadsToLasting = (path: string) => /(^|\/)\.git(\/objects(\/info)?)?$/.test(path.split("/").map(plain).join("/"));
/** Whether this name is closed to this caller. */
function isClosed(path: string, caller: FilesCaller): boolean {
  if (caller === "unpack") return false;
  if (caller === "model" || caller === "copy") return isProtected(path);
  const steps = path.split("/").map(plain);
  if (caller === "person" || caller === "undo") return steps.includes(".git");
  // A repository inside a protected folder does not open that folder.
  if (caller === "runner" && protectedNames.some((name) => !name.startsWith(".git/") && isOrBelow(steps.join("/"), name))) return true;
  const lasting = lastingIn(path);
  return lasting !== undefined && !(caller === "clone" && lasting === "config");
}
/** Looked at as text, before anything is opened. Temporary files are nobody's to name, so that nothing can be hidden behind such a name. */
const isPlainPath = (path: string) => path === "" || !(path.includes("\0") || (process.platform === "win32" && /[\\:]|[. ](\/|$)/.test(path)) || Buffer.byteLength(path) > longestPath || path.split("/").some((step) => step === "" || step === "." || step === ".." || isTemporary(step)));
const shown = (path: string) => (path === "" ? "The top folder" : path.length > longestPath ? `${path.slice(0, 200)}...` : path);
const unusable = (path: string) => new FileError("EINVAL", `${shown(path)} cannot be used as a path here.`);
/** Why this caller may not change this path, or undefined. For a card before anything is tried. */
export function refusalFor(path: string, caller: FilesCaller): string | undefined {
  if (!isPlainPath(path)) return unusable(path).message;
  return isClosed(path, caller) ? `${path} is protected and cannot be changed.` : undefined;
}

const [readFrom, writeTo, flush, closeFile] = [promisify(read), promisify(write), promisify(fsync), promisify(close)];
const piece = 1024 * 1024;
const breath = () => new Promise<void>((done) => { setImmediate(done); });

/** Changes to one folder go one after the other, whoever opened it. */
const queues = new Map<string, Promise<void>>();
const queueName = (root: string) => { try { return realpathSync(root); } catch { return resolve(root); } };
function inTurn<T>(root: string, work: () => Promise<T>): Promise<T> {
  const name = queueName(root);
  const next = (queues.get(name) ?? Promise.resolve()).then(work);
  const done = next.then(() => undefined, () => undefined).then(() => { if (queues.get(name) === done) queues.delete(name); });
  queues.set(name, done);
  return next;
}
/** Resolves when every change to this folder that was let through before has been made. */
export async function quiet(root: string): Promise<void> {
  // One that was let through a moment ago takes its place in the queue first.
  await breath();
  await queues.get(queueName(root));
}

/** An opened folder, and what `inFolder` takes to reach it, whatever has its name by now. Where the system has no such way, `at` is its name, and `top` the root that it was reached from. */
type Folder = { at: string; descriptor: number; top: string };
type Name = string | Buffer;
const pathIn = (at: string, name: Name): Name => (typeof name === "string" ? `${at}/${name}` : Buffer.concat([Buffer.from(`${at}/`), name]));
const placed = (descriptor: number, path: string, top = path): Folder => ({ descriptor, at: pathOf(descriptor, path), top });
/** Looks at something in the folder. Undefined also when, without such a way, a folder above it is missing or a link. */
const seeing = <T>(folder: Folder, work: (at: string) => T): T | undefined => steadily(folder.at, () => inFolder(folder.at, work));
const look = (folder: Folder, name: Name): Stats | undefined => seeing(folder, (at) => lstatSync(pathIn(at, name), { throwIfNoEntry: false }));
const unlinkIn = (folder: Folder, name: Name) => inFolder(folder.at, (at) => unlinkSync(pathIn(at, name)));
const rmdirIn = (folder: Folder, name: Name) => inFolder(folder.at, (at) => rmdirSync(pathIn(at, name)));
/** What tells a file from every other one on this computer. */
const numberOf = (folder: Folder, name: string): string | undefined => {
  const stat = seeing(folder, (at) => lstatSync(`${at}/${name}`, { bigint: true, throwIfNoEntry: false }));
  return stat && `${stat.dev}:${stat.ino}`;
};
const openIn = (folder: Folder, name: string, flags: number, mode?: number) => openInside(foldersHold ? folder.at : folder.top, `${folder.at}/${name}`, flags, mode);
function enter(folder: Folder, name: string): Folder | undefined {
  // On Windows a link is refused only once it is open, and opening one can already reach another computer. So a link that stands there is not touched.
  if (!foldersHold && !look(folder, name)?.isDirectory()) return undefined;
  const descriptor = openIn(folder, name, constants.O_RDONLY | constants.O_DIRECTORY);
  if (descriptor === undefined) return undefined;
  // Windows cannot be asked for a folder only.
  if (!foldersHold && !fstatSync(descriptor).isDirectory()) { closeSync(descriptor); return undefined; }
  return placed(descriptor, `${folder.at}/${name}`, folder.top);
}
/** The same for a name as the disk gave it, which need not be readable as text. */
function enterFound(folder: Folder, name: Buffer): Folder | undefined {
  if (!foldersHold) return enter(folder, name.toString());
  try { return placed(inFolder(folder.at, (at) => openSync(pathIn(at, name), constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW)), `${folder.at}/${name.toString()}`); }
  catch (error) {
    if (["ENOENT", "ENOTDIR", "ELOOP"].includes((error as NodeJS.ErrnoException).code ?? "")) return undefined;
    throw error;
  }
}
async function within<T>(folder: Folder, work: (folder: Folder) => T | Promise<T>): Promise<T> { try { return await work(folder); } finally { closeSync(folder.descriptor); } }
const namesIn = (folder: Folder): Buffer[] => {
  const names = seeing(folder, (at) => readdirSync(at, { encoding: "buffer" }));
  if (!names) throw Object.assign(new Error("The folder is gone."), { code: "ENOENT" });
  return names;
};

/** What a folder below `root` holds, sorted, with a slash after a folder's name. Nothing when it is no folder or is reached through a link. */
export function namesInside(root: string, host: string): string[] {
  const descriptor = openInside(root, host, constants.O_RDONLY | constants.O_DIRECTORY);
  if (descriptor === undefined) return [];
  try { return (seeing(placed(descriptor, host), (at) => readdirSync(at, { withFileTypes: true })) ?? []).filter((entry) => !isTemporary(entry.name)).map((entry) => entry.name + (entry.isDirectory() ? "/" : "")).sort(); }
  finally { closeSync(descriptor); }
}

/**
 * Removes a file that a write left behind when the server stopped, and nothing that has another kind of name, is a link or is reached through one.
 * False when the root is not there, so that it can be tried again.
 */
export function removeTemporary(root: string, path: string): boolean {
  const steps = path.split("/");
  const name = steps.pop() as string;
  if (!isTemporary(name)) return true;
  if (!foldersHold) return false;
  const top = openInside(root, root, constants.O_RDONLY | constants.O_DIRECTORY);
  if (top === undefined) return false;
  closeSync(top);
  const above = join(root, ...steps);
  const descriptor = openInside(root, above, constants.O_RDONLY | constants.O_DIRECTORY);
  if (descriptor === undefined) return true;
  const folder = placed(descriptor, above);
  try { if (look(folder, name)?.isFile()) unlinkIn(folder, name); return true; } finally { closeSync(descriptor); }
}

/** Removes from one folder what writes left behind there over an hour ago, when the server stopped. What cannot be removed waits for the next time. */
export function removeOldTemporaries(root: string, path: string): void {
  if (!foldersHold) return;
  try {
    const above = join(root, path);
    const descriptor = openInside(root, above, constants.O_RDONLY | constants.O_DIRECTORY);
    if (descriptor === undefined) return;
    const folder = placed(descriptor, above);
    try {
      for (const name of namesIn(folder).map(String).filter(isTemporary)) {
        const stat = look(folder, name);
        if (stat?.isFile() && stat.mtimeMs < Date.now() - 3_600_000) unlinkIn(folder, name);
      }
    } finally { closeSync(descriptor); }
  } catch { /* It does no harm there. */ }
}

export const missing = (path: string) => new FileError("ENOENT", `${shown(path)} does not exist.`);
const notThrough = (path: string) => new FileError("ENOTDIR", `${path} goes through something that is not a folder.`);
export const changedSince = (path: string) => new FileError("ECHANGED", `${path} has changed since. Nothing was changed.`);
/** What the disk says, as a sentence. Anything it does not know is a fault of the server and stays one. */
function said(error: unknown, path: string, changing = false): unknown {
  if (error instanceof UserError) return error;
  const { code } = error as NodeJS.ErrnoException;
  if (changing && (code === "EACCES" || code === "EPERM" || code === "EROFS")) return new FileError(code === "EROFS" ? "EROFS" : "EACCES", "The server may not write here. Check the folder's rights.");
  switch (code) {
    case "ENOENT": return missing(path);
    case "ENOSPC": case "EDQUOT": return new FileError("ENOSPC", "There is no room left. Nothing was changed.");
    case "EACCES": case "EPERM": return new FileError("EACCES", `The server has no right to do that to ${shown(path)}.`);
    case "EEXIST": return new FileError("EEXIST", `${shown(path)} exists already.`);
    case "ENOTEMPTY": return new FileError("ENOTEMPTY", `${shown(path)} is not empty.`);
    case "ENOTDIR": case "ELOOP": return notThrough(shown(path));
    case "EINVAL": case "ENAMETOOLONG": return unusable(path);
    case "EBUSY": return changing ? error : new FileError("EBUSY", `${shown(path)} cannot be read, because it is in use or its folder keeps changing. Try again.`);
    default: return error;
  }
}

function describe(stat: Stats): FileStat {
  const kind = stat.isFile() ? "file" : stat.isDirectory() ? "folder" : stat.isSymbolicLink() ? "link" : "other";
  return { kind, bytes: stat.size, modifiedMs: stat.mtimeMs, changedMs: stat.ctimeMs, bornMs: stat.birthtimeMs, inode: stat.ino, executable: kind === "file" && (stat.mode & 0o100) !== 0, mode: stat.mode & 0o777 };
}
/** Another stamp means that something wrote to the file or took its place. */
const stampOf = (stat: Stats | undefined) => stat && [stat.dev, stat.ino, stat.size, stat.mtimeMs, stat.ctimeMs].join(":");
function mustBeFile(stat: Stats, path: string): void {
  if (stat.isSymbolicLink()) throw new FileError("EINVAL", `${path} does not exist, or is a link, which is not followed.`);
  if (stat.isDirectory()) throw new FileError("EISDIR", `${shown(path)} is a folder.`);
  if (!stat.isFile()) throw new FileError("EINVAL", `${path} is not a regular file.`);
}
async function readAt(descriptor: number, from: number, length: number): Promise<Buffer> {
  const bytes = Buffer.alloc(length);
  let done = 0;
  while (done < length) { const { bytesRead } = await readFrom(descriptor, bytes, done, Math.min(piece, length - done), from + done); if (!bytesRead) break; done += bytesRead; }
  return bytes.subarray(0, done);
}
async function hashOf(descriptor: number): Promise<string> {
  const hash = createHash("sha256");
  const bytes = Buffer.alloc(piece);
  for (let from = 0; ;) { const { bytesRead } = await readFrom(descriptor, bytes, 0, piece, from); if (!bytesRead) return hash.digest("hex"); hash.update(bytes.subarray(0, bytesRead)); from += bytesRead; }
}
/** Writes everything from the start of the file, flushes it, and gives its hash. */
async function fill(descriptor: number, content: Content): Promise<string> {
  const hash = createHash("sha256");
  let at = 0;
  for await (const bytes of content instanceof Uint8Array ? [content] : content) {
    for (let from = 0; from < bytes.length;) { const { bytesWritten } = await writeTo(descriptor, bytes, from, Math.min(piece, bytes.length - from), at); hash.update(bytes.subarray(from, from + bytesWritten)); from += bytesWritten; at += bytesWritten; }
  }
  ftruncateSync(descriptor, at);
  await flush(descriptor);
  return hash.digest("hex");
}
function setMode(descriptor: number, mode: number): void {
  if ((fstatSync(descriptor).mode & 0o777) === mode) return;
  // A disk without rights of its own, such as a mounted share, refuses this. That is no reason to lose the text.
  try { fchmodSync(descriptor, mode); } catch (error) { if (!["EPERM", "ENOTSUP", "EOPNOTSUPP"].includes((error as NodeJS.ErrnoException).code ?? "")) throw error; }
}
/** Whoever may read a file may run it, or nobody may. */
const runnable = (mode: number, on: boolean) => (on ? mode | 0o100 | ((mode & 0o044) >> 2) : mode & ~0o111);
type Rights = { executable?: boolean; mode?: number };
/** What a file gets that had, or as a new one would have, `mode`. */
const rightsFrom = (mode: number, rights: Rights) => { const wanted = rights.mode === undefined ? mode : rights.mode & 0o777; return rights.executable === undefined ? wanted : runnable(wanted, rights.executable); };

/** What a write that was cut short left behind. It counts for nothing, because nobody can see it. A folder of such a name is somebody else's. */
const isLeftOver = (name: Buffer, stat: Stats) => stat.isFile() && isTemporary(name.toString());
type Visit = (path: string, stat: Stats, name: Buffer) => void;
/** Every name below a folder, without following a link. */
async function eachBelow(folder: Folder, path: string, visit: Visit): Promise<void> {
  for (const name of namesIn(folder)) {
    const below = path ? `${path}/${name.toString()}` : name.toString();
    const inner = enterFound(folder, name);
    if (!inner) { const stat = look(folder, name); if (stat) visit(below, stat, name); continue; }
    await within(inner, async () => {
      visit(below, fstatSync(inner.descriptor), name);
      // Looking through a large folder must not hold up everyone on the server.
      await breath();
      await eachBelow(inner, below, visit);
    });
  }
}
async function removeFound(folder: Folder, name: Buffer, path: string, check: Visit): Promise<void> {
  const inner = enterFound(folder, name);
  const stat = inner ? fstatSync(inner.descriptor) : look(folder, name);
  if (!stat) return;
  // Nothing is awaited between the look at a file and its end.
  try { check(path, stat, name); } catch (error) { if (inner) closeSync(inner.descriptor); throw error; }
  if (!inner) { unlinkIn(folder, name); return; }
  await within(inner, async () => { await breath(); for (const below of namesIn(inner)) await removeFound(inner, below, `${path}/${below.toString()}`, check); });
  rmdirIn(folder, name);
}

/**
 * Moves something through these opened folders, of which each is the parent of the next one or its child: the first `ups` steps go up. For a Mac, where a
 * process can stand in only one folder at a time. From there `..` is the folder's real parent and never a link, so each step is a plain rename. On the way
 * the name is one that nobody can guess: a folder that is moved away meanwhile then takes nothing along and puts nothing in the place of another.
 * Nothing is awaited, and whatever goes wrong, the thing itself stays whole. `place` tells where a folder of `way` lies.
 */
function moveAlong(way: readonly Folder[], ups: number, name: string, newName: string, place: (index: number) => string): void {
  const own = `.nh-${randomBytes(6).toString("hex")}.tmp`;
  const [source, target] = [way[0], way.at(-1)] as [Folder, Folder];
  const inOne = (folder: Folder, from: string, to: string) => inFolder(folder.at, (at) => renameSync(`${at}/${from}`, `${at}/${to}`));
  const step = (from: number, to: number) => {
    const up = Math.min(from, to) < ups === from < to;
    const [child, parent] = (up ? [way[from], way[to]] : [way[to], way[from]]) as [Folder, Folder];
    const wanted = fstatSync(parent.descriptor, { bigint: true });
    inFolder(child.at, (at) => {
      const above = lstatSync(`${at}/..`, { bigint: true });
      if (above.dev !== wanted.dev || above.ino !== wanted.ino) throw missing(name);
      const [here, there] = [`${at}/${own}`, `${at}/../${own}`];
      if (up) renameSync(here, there); else renameSync(there, here);
    });
  };
  inOne(source, name, own);
  let at = 0;
  try {
    while (at < way.length - 1) { step(at, at + 1); at++; }
    if (look(target, newName)) throw new FileError("EEXIST", `${newName} exists already.`);
    inOne(target, own, newName);
  } catch (error) {
    try {
      while (at > 0) { step(at, at - 1); at--; }
      if (look(source, name)) throw changedSince(name);
      inOne(source, own, name);
    } catch { throw new FileError("ENOTDIR", `${name} could not be moved, because its folders were changed meanwhile. It is whole, under the name ${[place(at), own].filter(Boolean).join("/")}.`); }
    throw error;
  }
}

/** The one way to the files of a workspace. Every step is opened from the opened folder above it, so a link that a command puts there meanwhile leads nowhere. */
export function openFiles(root: string, options: FilesOptions): WorkspaceFiles {
  const { caller } = options;
  const check = (path: string) => { if (!isPlainPath(path)) throw unusable(path); };
  /** Why this caller cannot change this path now. */
  const permit = (path: string) => {
    const refusal = refusalFor(path, caller);
    if (refusal) throw new FileError("EACCES", refusal);
    if (options.mayWrite && !options.mayWrite(path)) throw new FileError("EACCES", `${shown(path)} is not yours to change.`);
    if ((caller === "person" || caller === "undo") && isProtected(path) && options.commandRuns?.()) throw new FileError("EBUSY", "A command is still running here. Stop it first.");
  };
  /** For a file or link that gets this name. */
  const permitNoFolder = (path: string) => {
    if (["clone", "git", "runner"].includes(caller) && leadsToLasting(path)) throw new FileError("EACCES", `${path} is protected and cannot be changed.`);
  };
  const top = (): Folder => {
    const descriptor = openInside(root, root, constants.O_RDONLY | constants.O_DIRECTORY);
    if (descriptor === undefined) throw missing("");
    return placed(descriptor, root);
  };
  /** Opens a folder step by step. With `made`, those that are missing are made and named there. */
  const reach = (steps: readonly string[], path: string, made?: MadeFolder[]): Folder => {
    let folder = top();
    for (const [index, step] of steps.entries()) {
      try {
        let next = enter(folder, step);
        if (!next && made && !look(folder, step)) {
          try { made.push({ path: steps.slice(0, index + 1).join("/"), ...inFolder(folder.at, (at) => { mkdirSync(`${at}/${step}`); const { ino, birthtimeMs } = lstatSync(`${at}/${step}`); return { inode: ino, bornMs: birthtimeMs }; }) }); } catch (error) { if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error; }
          next = enter(folder, step);
        }
        if (!next) throw look(folder, step) ? notThrough(path) : missing(path);
        closeSync(folder.descriptor);
        folder = next;
      } catch (error) { closeSync(folder.descriptor); throw error; }
    }
    return folder;
  };
  const split = (path: string) => { const steps = path.split("/"); return { above: steps.slice(0, -1), name: steps.at(-1) as string }; };
  const inFolderOf = async <T>(path: string, work: (folder: Folder, name: string) => T | Promise<T>, made?: MadeFolder[]): Promise<T> => {
    const { above, name } = split(path);
    return within(reach(above, path, made), (folder) => work(folder, name));
  };
  const reading = async <T>(path: string, work: () => Promise<T>): Promise<T> => {
    check(path);
    try { return await work(); } catch (error) { throw said(error, path); }
  };
  /** `path` is what the words are about when something fails. */
  const changing = async <T>(paths: readonly string[], work: () => Promise<T>): Promise<T> => {
    const path = paths.at(-1) as string;
    paths.forEach(check);
    if (!foldersHold) throw new FileError("EROFS", `${shown(path)} cannot be changed: this system has no way to make sure that a change stays inside its folder.`);
    if (options.writable === false) throw new FileError("EROFS", options.refusal ? `${shown(path)} cannot be changed: ${options.refusal}.` : `${shown(path)} is protected and cannot be changed.`);
    paths.forEach(permit);
    await options.before?.();
    return inTurn(root, async () => {
      // A command may have started meanwhile.
      paths.forEach(permit);
      try { return await work(); } catch (error) { throw said(error, path, true); }
    });
  };
  const inFile = <T>(path: string, flags: number, work: (descriptor: number, stat: Stats) => T | Promise<T>): Promise<T> => {
    if (path === "") throw new FileError("EISDIR", `${shown(path)} is a folder.`);
    return inFolderOf(path, async (folder, name) => {
      const there = look(folder, name);
      if (!there) throw missing(path);
      mustBeFile(there, path);
      // Non-blocking, so a named pipe that took the file's place cannot hang the server.
      const descriptor = openIn(folder, name, flags | constants.O_NONBLOCK);
      if (descriptor === undefined) throw missing(path);
      try {
        const stat = fstatSync(descriptor);
        mustBeFile(stat, path);
        return await work(descriptor, stat);
      } finally { await closeFile(descriptor); }
    });
  };
  const statOf = async (path: string): Promise<Stats | undefined> => {
    try { return path === "" ? await within(top(), ({ descriptor }) => fstatSync(descriptor)) : await inFolderOf(path, look); }
    catch (error) { if (error instanceof FileError && error.fileCode === "ENOENT") return undefined; throw error; }
  };
  const hashAt = async (path: string): Promise<string | null> => {
    if (!(await statOf(path))?.isFile()) return null;
    try { return await inFile(path, constants.O_RDONLY, hashOf); }
    catch (error) { if (error instanceof FileError && ["ENOENT", "EISDIR", "EINVAL"].includes(error.fileCode)) return null; throw error; }
  };
  /** Nothing below a folder that is removed or moved may be closed to this caller, neither where it is nor where it goes. */
  const permitAll = (folder: Folder, name: string, from: string, to?: string, check?: Visit) => {
    const inner = enter(folder, name);
    return inner ? within(inner, () => eachBelow(inner, "", (below, stat, found) => {
      check?.(`${from}/${below}`, stat, found);
      if (to !== undefined && !stat.isDirectory()) permitNoFolder(`${to}/${below}`);
      for (const place of to === undefined ? [from] : [from, to]) {
        const path = `${place}/${below}`;
        if (isClosed(path, caller)) throw new FileError("EACCES", `${path} is protected and cannot be changed.`);
        if (options.mayWrite && !options.mayWrite(path)) throw new FileError("EACCES", `${path} is not yours to change.`);
      }
    })) : undefined;
  };

  /** The old bytes are put back when the new ones do not fit. */
  const writeInPlace = (path: string, content: Content, base: string | null | undefined, rights: Rights) => inFile(path, constants.O_RDWR, async (descriptor, stat) => {
    if (stat.size > largestInPlace) throw new FileError("EFBIG", `${path} is ${(stat.size / 1048576).toFixed(1)} MB, too large to change while a command uses it.`);
    const old = await readAt(descriptor, 0, stat.size);
    if (base !== undefined && base !== createHash("sha256").update(old).digest("hex")) throw changedSince(path);
    try {
      const hash = await fill(descriptor, content);
      setMode(descriptor, rightsFrom(stat.mode & 0o777, rights));
      return { created: false, hash };
    } catch (error) { await fill(descriptor, old).catch(() => undefined); throw error; }
  });
  const writeAndRename = async (path: string, content: Content, base: string | null | undefined, rights: Rights, made: MadeFolder[] = []) => {
    const before = await statOf(path);
    if (before) mustBeFile(before, path);
    if (base !== undefined && base !== (before ? await hashAt(path) : null)) throw changedSince(path);
    try {
      return await inFolderOf(path, async (folder, name) => {
        const mode = rightsFrom(before ? before.mode & 0o777 : 0o644, rights);
        const own = `.nh-${randomBytes(6).toString("hex")}.tmp`;
        const isThere = (there: boolean) => options.temporary?.([...split(path).above, own].join("/"), there);
        isThere(true);
        let descriptor: number | undefined;
        try { descriptor = openIn(folder, own, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL, 0o600); }
        finally { if (descriptor === undefined) isThere(false); }
        if (descriptor === undefined) throw missing(path);
        try {
          let hash: string;
          try { setMode(descriptor, mode); hash = await fill(descriptor, content); } finally { await closeFile(descriptor); }
          const now = look(folder, name);
          if (now) mustBeFile(now, path);
          if (base !== undefined && stampOf(now) !== stampOf(before)) throw changedSince(path);
          inFolder(folder.at, (at) => renameSync(`${at}/${own}`, `${at}/${name}`));
          isThere(false);
          return { created: !now, hash };
        } catch (error) { try { unlinkIn(folder, own); isThere(false); } catch { /* The first failure is the one to tell. */ } throw error; }
      }, made);
    } catch (error) {
      // Another folder can have the name by now, and that one is not ours.
      for (const { path: folder, inode, bornMs } of made.toReversed()) await inFolderOf(folder, (above, name) => { const now = look(above, name); if (now?.ino === inode && now.birthtimeMs === bornMs) rmdirIn(above, name); }).catch(() => undefined);
      throw error;
    }
  };

  return {
    stat: (path) => reading(path, async () => { const stat = await statOf(path); return stat && describe(stat); }),
    list: (path) => reading(path, () => within(reach(path === "" ? [] : path.split("/"), path), (folder) => namesIn(folder).map(String).filter((name) => !isTemporary(name)).sort().flatMap((name) => {
      const stat = look(folder, name);
      return stat ? [{ name, ...describe(stat) }] : [];
    }))),
    below: (path, visit) => reading(path, () => within(reach(path === "" ? [] : path.split("/"), path), (folder) => eachBelow(folder, path, (below, stat, name) => {
      if (!isLeftOver(name, stat)) visit({ path: below, named: Buffer.from(name.toString()).equals(name) && isPlainPath(below), ...describe(stat) });
    }))),
    readBytes: (path, limit) => reading(path, () => inFile(path, constants.O_RDONLY, (descriptor, { size }) => {
      if (size > limit) throw new FileError("EFBIG", `${path} is ${(size / 1048576).toFixed(1)} MB, too large to read whole.`);
      return readAt(descriptor, 0, size);
    })),
    readPart: (path, from, length) => reading(path, () => inFile(path, constants.O_RDONLY, (descriptor, { size }) => {
      if (![from, length].every((value) => Number.isSafeInteger(value) && value >= 0)) throw new FileError("EINVAL", "There is no such part of a file.");
      return readAt(descriptor, from, Math.max(0, Math.min(length, size - from)));
    })),
    hash: (path) => reading(path, () => hashAt(path)),
    writeBytes: (path, content, { base, made, ...rights } = {}) => changing([path], async () => {
      permitNoFolder(path);
      return options.inPlace?.(path) && (await statOf(path)) ? writeInPlace(path, content, base, rights) : writeAndRename(path, content, base, rights, made);
    }),
    makeFolder: (path, made = []) => changing([path], async () => { await within(reach(path === "" ? [] : path.split("/"), path, made), () => undefined); }),
    remove: (path, { everything = false, expected } = {}) => changing([path], () => {
      const check: Visit = (below, stat, name) => { if (expected && !isLeftOver(name, stat) && !expected(below, describe(stat))) throw changedSince(below); };
      if (options.keepsAll) throw new FileError("EACCES", options.keepsAll);
      if (path === "") throw unusable(path);
      return inFolderOf(path, async (folder, name) => {
        const there = look(folder, name);
        if (!there) throw missing(path);
        check(path, there, Buffer.from(name));
        if (!there.isDirectory()) { unlinkIn(folder, name); return; }
        await permitAll(folder, name, path, undefined, check);
        const inner = enter(folder, name);
        if (!inner) throw missing(path);
        await within(inner, async () => {
          const names = namesIn(inner);
          // What a write that was cut short left behind does not count: nobody can see it.
          if (!everything && names.some((below) => !isTemporary(below.toString()))) throw new FileError("ENOTEMPTY", `${path} is not empty.`);
          for (const below of names) await removeFound(inner, below, `${path}/${below.toString()}`, check);
        });
        rmdirIn(folder, name);
      });
    }),
    move: (from, to) => changing([from, to], async () => {
      if (from === "" || to === "") throw unusable("");
      if (to.startsWith(`${from}/`)) throw new FileError("EINVAL", `${from} cannot be moved into itself.`);
      await inFolderOf(from, async (source, name) => {
        const there = look(source, name);
        if (!there) throw missing(from);
        if (!there.isDirectory()) permitNoFolder(to);
        await inFolderOf(to, async (target, newName) => {
          const free = () => { if (look(target, newName)) throw new FileError("EEXIST", `${to} exists already.`); };
          free();
          if (there.isDirectory()) await permitAll(source, name, from, to);
          // Asked again right before, because looking through a folder takes time.
          free();
          if (process.platform !== "darwin") { renameSync(`${source.at}/${name}`, `${target.at}/${newName}`); return; }
          const [out, into] = [split(from).above, split(to).above];
          let shared = 0;
          while (shared < out.length && shared < into.length && out[shared] === into[shared]) shared++;
          const places = [...Array.from({ length: out.length - shared + 1 }, (_, up) => out.slice(0, out.length - up)), ...into.slice(shared).map((_, down) => into.slice(0, shared + down + 1))];
          const way: Folder[] = [];
          try {
            for (const steps of places) way.push(reach(steps, steps.join("/")));
            moveAlong(way, out.length - shared, name, newName, (index) => (places[index] as string[]).join("/"));
          } finally { for (const each of way) closeSync(each.descriptor); }
        });
      });
    }),
    link: (path, target) => changing([path], () => {
      if (path === "") throw unusable(path);
      if (target === "" || target.includes("\0") || Buffer.byteLength(target) > longestPath) throw new FileError("EINVAL", `${path} cannot lead there.`);
      permitNoFolder(path);
      return inFolderOf(path, (folder, name) => inFolder(folder.at, (at) => symlinkSync(target, `${at}/${name}`)));
    }),
    readLink: (path) => reading(path, async () => {
      if (!(await statOf(path))) throw missing(path);
      const target = path === "" ? undefined : await inFolderOf(path, (folder, name) => (look(folder, name)?.isSymbolicLink() ? seeing(folder, (at) => readlinkSync(`${at}/${name}`)) : undefined));
      if (target === undefined) throw new FileError("EINVAL", `${shown(path)} is not a link.`);
      return target;
    }),
    written: (path) => reading(path, async () => {
      const steps = path === "" ? [] : path.split("/");
      const found: string[] = [];
      let folder: Folder | undefined = top();
      try {
        for (const step of steps) {
          const there = numberOf(folder, step);
          if (!there) break;
          const names = namesIn(folder).map(String);
          const name = names.includes(step) ? step : names.find((each) => numberOf(folder as Folder, each) === there);
          if (name === undefined) throw missing(path);
          found.push(name);
          const next = enter(folder, step);
          closeSync(folder.descriptor);
          folder = next;
          if (!folder) break;
        }
      } finally { if (folder) closeSync(folder.descriptor); }
      return [...found, ...steps.slice(found.length)].join("/");
    }),
    setExecutable: (path, on) => changing([path], () => inFile(path, constants.O_RDONLY, (descriptor, { mode }) => fchmodSync(descriptor, runnable(mode & 0o777, on)))),
  };
}

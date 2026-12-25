import { constants, type Stats } from "node:fs";
import { access, chmod, type FileHandle, lstat, open, readdir, readlink } from "node:fs/promises";

export type Entry = {
  /** Below the root, in bytes as the disk has it, parts joined by "/". Names are bytes on Linux, and not always readable as text. */
  path: Buffer;
  kind: "file" | "folder" | "link" | "other";
  /** Of a file, when it was opened, or when it was last seen if it could not be. 0 for anything else. */
  bytes: number;
  modified: Date;
  /** Of a file: its rights, as the disk has them. */
  mode?: number;
  /** Of a file: open until the next entry is asked for. */
  file?: FileHandle;
  /** Of a link: what it says, which is never followed. */
  target?: Buffer;
  /** Why it could not be opened, as a sentence. Nothing in such a folder is given. */
  problem?: string;
};
export type WalkOptions = {
  /** Asked before anything is opened, and again if something else was opened than was seen. `skip` of a folder leaves out all of it. */
  skip?: (path: string, kind: Entry["kind"]) => boolean;
  /** Called off, the walk fails, so that half of a folder never passes for all of it. */
  signal?: AbortSignal;
  /** Begins at this folder below the root, with parts joined by "/". Paths then count from there. */
  below?: string;
  /** Files are only looked at, which is enough for counting them and much faster. */
  unopened?: boolean;
};

/** Why an entry is passed over: it is gone or something else by now, cannot be read, or is no file, folder or link. */
const itsOwn = new Set(["ENOENT", "ENOTDIR", "ELOOP", "EINVAL", "EACCES", "EPERM", "ENXIO", "EOPNOTSUPP", "ENOTSUP"]);
/** Anything else, such as too many open files, is no reason to leave something out in silence. */
export const passOver = (error: NodeJS.ErrnoException, codes: ReadonlySet<string> = itsOwn): undefined => { if (!codes.has(error.code ?? "")) throw error; return undefined; };
const reasonOf = (error: NodeJS.ErrnoException): string => {
  passOver(error);
  return error.code === "EACCES" || error.code === "EPERM" ? "The server has no right to read it." : "It was changed or removed meanwhile.";
};
/** A command can nest folders without end, and each one above an entry is held open. No path on Linux is longer than this. */
export const longestPath = 4096;

/** Fails for a link. Non-blocking, so that a named pipe left by a command cannot hang the server. */
const openEntry = (path: string | Buffer, flags = 0): Promise<FileHandle> => open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK | flags);
export const openFolder = (path: string): Promise<FileHandle> => openEntry(path, constants.O_DIRECTORY);
/** A regular file, or a folder, below a folder that a command may be changing. No link is followed at any step. Undefined when it is gone, cannot be read or is something else. The caller closes it. */
export async function openBelow(root: string, path: string, wanted: "file" | "folder" = "file"): Promise<FileHandle | undefined> {
  const steps = path.split("/");
  if (steps.some((step) => ["", ".", ".."].includes(step))) return undefined;
  let opened = await openFolder(root).catch((error) => passOver(error));
  for (const [index, step] of steps.entries()) {
    if (!opened) return undefined;
    const above = opened;
    try { opened = await openEntry(`${await placeOf(above)}/${step}`, wanted === "folder" || index < steps.length - 1 ? constants.O_DIRECTORY : 0).catch((error) => passOver(error)); }
    finally { await above.close(); }
  }
  if (!opened || wanted === "folder" || (await opened.stat()).isFile()) return opened;
  await opened.close();
  return undefined;
}
/**
 * A path to what was opened. On Linux it is the descriptor, which stays the opened thing whatever has its name by now. On macOS it is the volume and the
 * file number, and that promises less: the system makes names of them again before it follows them, so a link that is put in the place of a folder in that
 * moment is followed. The server runs on Linux, and a Mac is only for development, so this is left as it is. See record 0055, and `inFolder` in the sandbox
 * package for the way that holds on a Mac.
 */
export async function placeOf(opened: FileHandle): Promise<string> {
  if (process.platform === "linux") return `/proc/self/fd/${opened.fd}`;
  const { dev, ino } = await opened.stat({ bigint: true });
  return `/.vol/${dev}/${ino}`;
}
const pathOnly = 0o10000000; // O_PATH, which needs no right to what it opens
/**
 * A folder of the server's own, never a link to one. A command may have taken away the right to look inside; the owner gets it back,
 * so that nothing can be hidden. Never for a folder that belongs to a person. The caller closes it.
 */
export async function openOwnFolder(path: string | Buffer): Promise<FileHandle> {
  const seen = process.platform === "linux" ? await openEntry(path, pathOnly | constants.O_DIRECTORY) : undefined;
  try {
    let place: string;
    if (seen) place = await placeOf(seen);
    else {
      const stat = await lstat(path, { bigint: true });
      if (!stat.isDirectory()) throw Object.assign(new Error("This is no folder."), { code: "ENOTDIR" });
      place = `/.vol/${stat.dev}/${stat.ino}`;
    }
    await access(place, constants.R_OK | constants.X_OK).catch((error: NodeJS.ErrnoException) => { if (error.code !== "EACCES") throw error; return chmod(place, 0o700); });
    // The descriptor itself counts as a link, the folder's own "." does not.
    return await openFolder(seen ? `${place}/.` : place);
  } finally { await seen?.close(); }
}
export const namesIn = async (folder: FileHandle): Promise<Buffer[]> => readdir(await placeOf(folder), { encoding: "buffer" });
const kindOf = (stat: Stats): Entry["kind"] => (stat.isFile() ? "file" : stat.isDirectory() ? "folder" : stat.isSymbolicLink() ? "link" : "other");

/**
 * Everything in a folder that a command may be changing, each folder before what is in it. The command can swap a folder for a link
 * at any moment, so every step is opened from its opened parent and no link is followed. Leaving the loop early closes everything.
 * Fails when the root itself cannot be read, which would otherwise look like an empty one.
 * That holds on Linux, where the server runs. On macOS, for development, a swap in the wrong moment can be followed, see `placeOf`, and the disk must be
 * one that can be read by file number: on any other this fails.
 */
export async function* walk(root: string, options: WalkOptions = {}): AsyncGenerator<Entry> {
  const folder = options.below ? await openBelow(root, options.below, "folder") : await openFolder(root);
  if (!folder) throw Object.assign(new Error("The folder is gone, or cannot be read."), { code: "ENOENT" });
  try {
    await access(await placeOf(folder));
    yield* walkOpened(folder, await namesIn(folder), options);
  } finally { await folder.close(); }
}

/** The same for a folder that is open already, and stays open, and the names in it. */
export async function* walkOpened(root: FileHandle, inRoot: readonly Buffer[], { skip, signal, unopened = false }: WalkOptions = {}): AsyncGenerator<Entry> {
  /** The folders above the present entry, with the names in them that are still to come. */
  const above = [{ folder: root, path: Buffer.alloc(0), names: inRoot.values() }];
  try {
    for (let level = above.at(-1); level; level = above.at(-1)) {
      signal?.throwIfAborted();
      const next = level.names.next();
      if (next.done) {
        above.pop();
        if (level.folder !== root) await level.folder.close();
        continue;
      }
      const path = Buffer.concat([level.path, next.value]);
      const source = Buffer.concat([Buffer.from(`${await placeOf(level.folder)}/`), next.value]);
      let problem: string | undefined;
      const stat = await lstat(source).catch((error) => { problem = reasonOf(error); return undefined; });
      const entry: Entry = { path, kind: stat ? kindOf(stat) : "other", bytes: stat?.isFile() ? stat.size : 0, modified: stat?.mtime ?? new Date(0) };
      if (skip?.(path.toString(), entry.kind)) continue;
      if (entry.kind === "folder" && path.length > longestPath) problem = "It lies too deep in other folders.";
      if (problem !== undefined) { yield { ...entry, problem }; continue; }
      if (entry.kind === "other" || (unopened && entry.kind === "file")) { yield entry; continue; }
      const target = entry.kind === "link" ? await readlink(source, { encoding: "buffer" }).catch((error) => passOver(error)) : undefined;
      if (target) { yield { ...entry, target }; continue; }

      const opened = await openEntry(source).catch((error) => { problem = reasonOf(error); return undefined; });
      if (!opened) { yield { ...entry, problem }; continue; }
      let keep = false;
      try {
        // What was opened counts, not what had the name a moment ago.
        const found = await opened.stat();
        const kind = kindOf(found);
        const now: Entry = { path, kind, bytes: found.isFile() ? found.size : 0, modified: found.mtime };
        if (kind !== entry.kind && skip?.(path.toString(), kind)) continue;
        if (kind === "file") yield { ...now, mode: found.mode, file: opened };
        else if (kind === "folder") {
          const names = await namesIn(opened).catch((error) => { problem = reasonOf(error); return undefined; });
          if (names) {
            above.push({ folder: opened, path: Buffer.concat([path, Buffer.from("/")]), names: names.values() });
            keep = true;
          }
          yield names ? now : { ...now, problem };
        } else yield now;
      } finally { if (!keep) await opened.close(); }
    }
  } finally {
    await Promise.all(above.map(({ folder }) => (folder === root ? undefined : folder.close())));
  }
}

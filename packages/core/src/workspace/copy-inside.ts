import { constants } from "node:fs";
import { access, copyFile, type FileHandle, mkdir, open, readdir, readlink, symlink } from "node:fs/promises";

/** Why an entry is passed over: it is gone or something else by now, cannot be read, or is no file, folder or link. */
const itsOwn = new Set(["ENOENT", "ENOTDIR", "ELOOP", "EINVAL", "EACCES", "EPERM", "ENXIO", "EOPNOTSUPP", "ENOTSUP"]);
/** Anything else, such as too many open files, is no reason to leave something out in silence. */
const passOver = (error: NodeJS.ErrnoException, codes = itsOwn): undefined => { if (!codes.has(error.code ?? "")) throw error; return undefined; };
const goneOrRefused = new Set(["ENOENT", "EACCES", "ENAMETOOLONG"]);
/** A command can nest folders deeper than a path can say. What lies below that is left out. */
const tooDeep = new Set(["ENAMETOOLONG"]);
const made = (making: Promise<unknown>): Promise<boolean> => making.then(() => true, (error) => { passOver(error, tooDeep); return false; });
/** Names are bytes on Linux, and not always readable as text. */
const inside = (folder: string | Buffer, name: Buffer): Buffer => Buffer.concat([Buffer.from(folder), Buffer.from("/"), name]);

/** A path to what was opened, whatever has its name by now: the descriptor on Linux, the volume and file number on macOS. */
async function placeOf(opened: FileHandle): Promise<string> {
  if (process.platform === "linux") return `/proc/self/fd/${opened.fd}`;
  const { dev, ino } = await opened.stat({ bigint: true });
  return `/.vol/${dev}/${ino}`;
}

/**
 * Copies a folder that a command may be changing. The command can swap a folder for a link at any moment, so each entry is opened
 * from its opened parent without following a link, and copied from what was opened. Links are copied as links.
 * `only`: the names to take from the folder itself. Fails for what is wrong with the target, such as a full disk.
 * The server runs on Linux; on macOS, for development, it relies on a disk that can be read by file number, and fails on any other.
 */
export async function copyInside(from: string, to: string, only?: ReadonlySet<string>): Promise<void> {
  const folder = await open(from, constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW).catch((error) => passOver(error));
  if (!folder) return;
  try {
    await access(await placeOf(folder));
    await copyFolder(folder, to, only);
  } finally { await folder.close(); }
}

async function copyFolder(folder: FileHandle, to: string | Buffer, only?: ReadonlySet<string>): Promise<void> {
  if (!(await made(mkdir(to, { recursive: true, mode: 0o700 })))) return;
  const at = await placeOf(folder);
  for (const name of (await readdir(at, { encoding: "buffer" }).catch((error) => passOver(error))) ?? []) {
    if (only && !only.has(name.toString())) continue;
    const [source, target] = [inside(at, name), inside(to, name)];
    const link = await readlink(source, { encoding: "buffer" }).catch((error) => passOver(error));
    if (link !== undefined) { await made(symlink(link, target)); continue; }
    // Non-blocking, so a named pipe left by a command cannot hang the server.
    const entry = await open(source, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK).catch((error) => passOver(error));
    if (!entry) continue;
    try {
      const found = await entry.stat();
      if (found.isDirectory()) await copyFolder(entry, target);
      // The target's folder is new and the server's own, so what is gone or refused here is the source.
      else if (found.isFile()) await copyFile(await placeOf(entry), target, constants.COPYFILE_FICLONE).catch((error) => passOver(error, goneOrRefused));
    } finally { await entry.close(); }
  }
}

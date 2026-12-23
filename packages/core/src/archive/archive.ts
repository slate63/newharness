import { once } from "node:events";
import type { FileHandle } from "node:fs/promises";
import { extname } from "node:path";
import { Readable } from "node:stream";
import { setImmediate } from "node:timers/promises";
import { ZipFile } from "yazl";
import type { Entry } from "./walk.ts";

/** `path`: parts joined by "/". `file` goes in up to `bytes` and must stay open until the next entry is asked for. `leftOut` is the reason why something is not in the archive. */
export type ArchiveEntry = { path: string; modified?: Date } & ({ text: string } | { file: FileHandle; bytes: number } | { link: string } | { folder: true } | { leftOut: string });

const linkMode = 0o120777;
const partBytes = 65_536;
/** Old formats end here. */
const fourGigabytes = 4 * 1024 ** 3;

/** Names given out, each with the number to try next, so that thousands of equal names are not counted through again for each. */
type Names = Map<string, number>;
/** The first name that nobody has yet: `a.txt`, `a (2).txt`, `a (3).txt`. */
function freeName(taken: Names, name: string, folder: boolean): string {
  const ending = folder ? "" : extname(name);
  const stem = name.slice(0, name.length - ending.length);
  let free = name;
  let next = taken.get(name) ?? 2;
  while (taken.has(free)) free = `${stem} (${next++})${ending}`;
  taken.set(name, next);
  if (free !== name) taken.set(free, 2);
  return free;
}

/**
 * A zip archive that is written while somebody reads it. Nothing goes to the disk, and the next entry is asked for only when the one before it was
 * taken. Destroying the stream, or `signal`, leaves the loop over `entries` at once, which is where files are closed. The stream fails when `entries`
 * does. What was left out stands in `left-out.txt`, the last entry.
 */
export function writeArchive(entries: AsyncIterable<ArchiveEntry>, signal: AbortSignal): Readable {
  const zip = new ZipFile();
  const out = zip.outputStream;
  const closed = new AbortController();
  out.once("close", () => closed.abort());
  // Without this a failure before anybody listens would end the server. Whoever reads the stream gets it all the same.
  out.on("error", () => {});
  zip.on("error", (error: Error) => out.destroy(error));
  const ended = AbortSignal.any([signal, closed.signal]);

  const missing: string[] = [];
  /** Names at the top, for the one that the list of what is missing gets. */
  const top: Names = new Map();
  const written: ZipFile["entries"] = [];
  /** The library's names are pieces of large buffers that the whole server shares, and each would keep one of those from being freed. */
  let shelf = Buffer.alloc(0);
  const ownCopy = (name: Buffer): Buffer => {
    if (name.length > shelf.length) shelf = Buffer.allocUnsafeSlow(Math.max(partBytes, name.length));
    const copy = shelf.subarray(0, name.copy(shelf));
    shelf = shelf.subarray(name.length);
    return copy;
  };
  /** The library looks through all its entries after each one, and keeps the contents of each. So it holds only the present one until the end. */
  const setAside = () => { for (const entry of zip.entries.splice(0)) { entry.doFileDataPump = undefined; entry.utf8FileName = ownCopy(entry.utf8FileName); written.push(entry); } };

  async function add(content: AsyncIterable<Buffer>, path: string, bytes: number, options: { mtime: Date; mode?: number }): Promise<void> {
    const source = Readable.from(content, { objectMode: false });
    try {
      zip.addReadStream(source, path, { ...options, compress: bytes > 0 && options.mode !== linkMode, forceZip64Format: bytes >= fourGigabytes });
      // The library says nothing when an entry is complete, but lets go of its output then.
      await once(out, "unpipe", { signal: ended });
      ended.throwIfAborted();
    } finally { source.destroy(); }
  }
  /** Ends early instead of failing, because the archive goes on with the next file. */
  async function* partsOf(file: FileHandle, bytes: number, path: string): AsyncGenerator<Buffer> {
    let at = 0;
    while (at < bytes) {
      let part: { bytesRead: number; buffer: Buffer };
      try { part = await file.read(Buffer.allocUnsafe(Math.min(partBytes, bytes - at)), 0, null, at); } catch (error) {
        if (ended.aborted) return;
        missing.push(lineOf(path, `It could not be read to its end (${(error as NodeJS.ErrnoException).code ?? "unknown"}). What was read of it is here.`));
        return;
      }
      if (!part.bytesRead) { missing.push(lineOf(path, "It became shorter while it was packed. What was left of it is here.")); return; }
      at += part.bytesRead;
      yield part.buffer.subarray(0, part.bytesRead);
    }
  }
  async function* only(text: string): AsyncGenerator<Buffer> { yield Buffer.from(text); }

  async function pack(): Promise<void> {
    ended.throwIfAborted();
    for await (const entry of entries) {
      ended.throwIfAborted();
      const { path, modified = new Date() } = entry;
      if ("leftOut" in entry) { missing.push(lineOf(path, entry.leftOut)); continue; }
      top.set(path.split("/", 1)[0] as string, 2);
      // The library cannot write a time before 1970.
      const mtime = new Date(Math.max(0, modified.getTime() || 0));
      if ("folder" in entry) zip.addEmptyDirectory(path, { mtime });
      else if ("file" in entry) await add(partsOf(entry.file, entry.bytes, path), path, entry.bytes, { mtime });
      else if ("link" in entry) await add(only(entry.link), path, entry.link.length, { mtime, mode: linkMode });
      else await add(only(entry.text), path, entry.text.length, { mtime });
      setAside();
      // Entries that need nothing from the disk would otherwise follow each other without a turn for anybody else.
      if (written.length % 50 === 0) await setImmediate();
      if (out.writableNeedDrain) await once(out, "drain", { signal: ended });
    }
    if (missing.length) {
      const text = `${missing.join("\n")}\n`;
      await add(only(text), freeName(top, "left-out.txt", false), text.length, { mtime: new Date() });
      setAside();
    }
    zip.entries = written;
    zip.end();
  }
  pack().catch((error: Error) => out.destroy(signal.aborted ? signal.reason as Error : error));
  return out;
}

/** One line, whatever the name holds. */
const lineOf = (path: string, reason: string): string => `${path.replace(/[\p{Cc}\u2028\u2029]/gu, "_")}: ${reason}`;

/** What is not text, and what Windows would take for the end of a folder's name, becomes "_". */
const cleaned = (name: Buffer): string => name.toString().replace(/[\\\uFFFD]/g, "_");
/** Goes by the words of the link alone. After a name a step up is refused, because the name may be a link itself and the step then leads elsewhere. */
export function staysInside(path: Buffer, target: string): boolean {
  if (target.startsWith("/")) return false;
  const steps = target.split("/").filter((step) => step && step !== ".");
  const down = steps.findIndex((step) => step !== "..");
  const up = down < 0 ? steps.length : down;
  return up < path.toString("latin1").split("/").length && !steps.slice(up).includes("..");
}

/** Turns a walk into entries below `prefix`, which has no "/" at its end and may be empty. What no archive can hold is left out with the reason. */
export async function* entriesOf(walked: AsyncIterable<Entry>, prefix: string): AsyncGenerator<ArchiveEntry> {
  /** The folders above the present entry: their path on the disk, that in the archive, and the names given out in them. */
  const above: { from: string; to: string; names: Names }[] = [{ from: "", to: prefix && `${prefix}/`, names: new Map() }];
  for await (const { path: from, kind, bytes, modified, file, target, problem } of walked) {
    const raw = from.toString("latin1");
    const cut = raw.lastIndexOf("/") + 1;
    let folder = above.at(-1);
    while (folder && folder.from !== raw.slice(0, cut)) { above.pop(); folder = above.at(-1); }
    if (!folder) throw new Error("The walk gave something before the folder it is in.");
    let name = cleaned(from.subarray(cut));
    // At the top it would pass for the letter of a disk.
    if (!folder.to) name = name.replace(/^([a-z]):/i, "$1_");
    const path = folder.to + freeName(folder.names, name, kind === "folder");

    if (problem !== undefined) yield { path, leftOut: problem };
    else if (kind === "folder") {
      above.push({ from: `${raw}/`, to: `${path}/`, names: new Map() });
      yield { path, modified, folder: true };
    } else if (file) yield { path, modified, file, bytes };
    else if (target) {
      const link = cleaned(target);
      yield staysInside(from, link) ? { path, modified, link } : { path, leftOut: "It is a link that may lead out of this folder." };
    } else yield { path, leftOut: "It is not a file, a folder or a link." };
  }
}

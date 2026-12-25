import { type BigIntStats, constants } from "node:fs";
import { lstat, open } from "node:fs/promises";
import { basename } from "node:path";
import type { Note } from "./bridge-shapes.ts";
import { withoutUnseen } from "./windows/codes.ts";

/** Files that the person dropped on the app's icon or opened with it. Nothing else names a file here: no link, and not the page. */

/** What the server takes as one attachment. */
export const largestFile = 100 * 1024 * 1024;
/** `mark` tells this file, as it was when the person chose it, from any other. */
export type ChosenFile = { path: string; name: string; size: number; mark: string };
export type Missed = { note: Note; name: string };

const markOf = ({ dev, ino, size, mtimeNs }: BigIntStats): string => `${dev}:${ino}:${size}:${mtimeNs}`;
/** Such a name is a device or a pipe of Windows, whatever follows. */
const isDevice = (path: string): boolean => process.platform === "win32" && /^[\\/]{2}[.?][\\/]/.test(path);
const nameOf = (path: string): string => withoutUnseen(basename(path), true).trim().slice(-200) || "file";

/**
 * Looks at what the person chose without opening it, because opening a device or a pipe can already do something. A link is refused: its name says
 * nothing of the file it leads to, and one that came in an archive could lead to a key of the person.
 */
export async function lookAt(path: string): Promise<ChosenFile | Missed> {
  const name = nameOf(path);
  if (isDevice(path)) return { note: "not-a-file", name };
  try {
    const found = await lstat(path, { bigint: true });
    if (found.isDirectory()) return { note: "folder", name };
    if (!found.isFile()) return { note: "not-a-file", name };
    return found.size > largestFile ? { note: "too-large", name } : { path, name, size: Number(found.size), mark: markOf(found) };
  } catch { return { note: "unreadable", name }; }
}

/** Reads it once and whole. The memory it takes is known before. When another file has its name by now, or it changes meanwhile, nothing of it is given. */
export async function readChosen({ path, name, size, mark }: ChosenFile): Promise<{ bytes: Uint8Array } | Missed> {
  try {
    // Should a link or a pipe stand there now, the first is not followed and the second not waited for. Windows has neither of the two.
    const file = await open(path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0));
    try {
      const isSame = async (): Promise<boolean> => { const now = await file.stat({ bigint: true }); return now.isFile() && markOf(now) === mark; };
      if (!(await isSame())) return { note: "changed", name };
      const bytes = new Uint8Array(size);
      let at = 0;
      while (at < size) {
        const { bytesRead } = await file.read(bytes, at, size - at, at);
        if (bytesRead === 0) break;
        at += bytesRead;
      }
      return at === size && (await isSame()) ? { bytes } : { note: "changed", name };
    } finally { await file.close(); }
  } catch (error) { return { note: (error as NodeJS.ErrnoException).code === "ELOOP" ? "changed" : "unreadable", name }; }
}

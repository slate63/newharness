import { constants } from "node:fs";
import { access, copyFile, mkdir, symlink, utimes } from "node:fs/promises";
import { namesIn, openFolder, passOver, placeOf, walkOpened } from "../archive/walk.ts";

const goneOrRefused = new Set(["ENOENT", "EACCES", "ENAMETOOLONG"]);
/** A command can nest folders deeper than a path can say. What lies below that is left out. */
const tooDeep = new Set(["ENAMETOOLONG"]);
const made = (making: Promise<unknown>): Promise<boolean> => making.then(() => true, (error) => { passOver(error, tooDeep); return false; });

/**
 * Copies a folder that a command may be changing. The command can swap a folder for a link at any moment, so each entry is opened
 * from its opened parent without following a link, and copied from what was opened. Links are copied as links,
 * and files keep the time of their last change.
 * `only`: the names to take from the folder itself. Fails for what is wrong with the target, such as a full disk.
 * The server runs on Linux; on macOS, for development, it relies on a disk that can be read by file number, and fails on any other.
 */
export async function copyInside(from: string, to: string, only?: ReadonlySet<string>): Promise<void> {
  const folder = await openFolder(from).catch((error) => passOver(error));
  if (!folder) return;
  try {
    await access(await placeOf(folder));
    if (!(await made(mkdir(to, { recursive: true, mode: 0o700 })))) return;
    const names = (await namesIn(folder).catch((error) => passOver(error))) ?? [];
    const wanted = only ? names.filter((name) => only.has(name.toString())) : names;
    for await (const { path, kind, target, file, modified, problem } of walkOpened(folder, wanted)) {
      const copy = Buffer.concat([Buffer.from(`${to}/`), path]);
      if (target) await made(symlink(target, copy));
      else if (kind === "folder" && !problem) await made(mkdir(copy, { recursive: true, mode: 0o700 }));
      // The target's folder is new and the server's own, so what is gone or refused here is the source.
      else if (file) {
        const whole = await copyFile(await placeOf(file), copy, constants.COPYFILE_FICLONE).then(() => true, (error) => { passOver(error, goneOrRefused); return false; });
        // A disk that refuses this has the copy all the same.
        if (whole && !Number.isNaN(modified.getTime())) await utimes(copy, modified, modified).catch(() => undefined);
      }
    }
  } finally { await folder.close(); }
}

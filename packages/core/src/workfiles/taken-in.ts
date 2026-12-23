import { createReadStream, createWriteStream } from "node:fs";
import { mkdir, rm } from "node:fs/promises";
import { join } from "node:path";
import { pipeline } from "node:stream/promises";
import { newId } from "../storage/ids.ts";
import type { UserSpace } from "../users/space.ts";
import { type Content, FileError } from "../workspace/files.ts";
import { noRoom } from "./kept.ts";

export const largestFile = 200 * 1024 * 1024;

/**
 * Gives the work a content that can be read as often as it needs. What comes in parts comes once, and as slowly as somebody sends it, so it is put
 * into a file first: a workspace never waits for it, and it is never in memory as a whole. The file is gone when the work is done.
 */
export async function takenIn<T>(space: UserSpace, content: Content, work: (content: Content, bytes: number) => Promise<T>): Promise<T> {
  if (content instanceof Uint8Array) return work(content, content.length);
  // The start of the server removes folders with such a name that a crash left behind.
  const folder = join(space.folder, "tmp", `upload-${newId()}`);
  const file = join(folder, "content");
  let bytes = 0;
  const counted = async function* (parts: AsyncIterable<Uint8Array>) {
    for await (const part of parts) { bytes += part.length; if (bytes > largestFile) throw new FileError("EFBIG", "A file may have at most 200 MB."); yield part; }
  };
  try {
    try {
      await mkdir(folder, { recursive: true, mode: 0o700 });
      await pipeline(content, counted, createWriteStream(file, { flags: "wx", mode: 0o600 }));
    } catch (error) { throw ["ENOSPC", "EDQUOT"].includes((error as NodeJS.ErrnoException).code ?? "") ? noRoom() : error; }
    return await work({ [Symbol.asyncIterator]: () => createReadStream(file, { highWaterMark: 1024 * 1024 })[Symbol.asyncIterator]() }, bytes);
  } finally { await rm(folder, { recursive: true, force: true }); }
}

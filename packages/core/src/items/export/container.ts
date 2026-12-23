import { buffer } from "node:stream/consumers";
import { type ArchiveEntry, writeArchive } from "../../archive/archive.ts";

async function* entries(parts: { name: string; bytes: Uint8Array }[]): AsyncGenerator<ArchiveEntry> {
  for (const { name, bytes } of parts) yield { path: name, bytes };
}
/** A zip file in memory, as Office files are, with the parts in the order given. */
export const packContainer = (parts: { name: string; bytes: Uint8Array }[]): Promise<Uint8Array> => buffer(writeArchive(entries(parts), new AbortController().signal));

import { mkdir, rm } from "node:fs/promises";
import { join } from "node:path";
import { Worker } from "node:worker_threads";
import { UserError } from "../errors.ts";
import type { Why } from "./found.ts";

/** The archive was refused. `why` is for whoever has words of their own. */
export class ArchiveRefused extends UserError { readonly why: Why; constructor(why: Why, { code, message }: UserError) { super(code, message); this.why = why; } }

export type ArchiveKind = "zip" | "tar" | "tar.gz";
export function archiveKind(fileName: string): ArchiveKind | "tar.bz2" | "tar.xz" | undefined {
  const ending = /\.(zip|tar|tgz|tar\.gz|tar\.bz2|tar\.xz)$/i.exec(fileName)?.[1]?.toLowerCase();
  return ending === "tgz" ? "tar.gz" : (ending as ReturnType<typeof archiveKind>);
}
/** `entries`: entries and the folders made for them, together. `bytes`: what is written, counted while it is written. */
export type UnpackLimits = { entries: number; bytes: number; ms: number };
/** `files` and `bytes` are what was written. `leftOut` counts devices, hard links, links that lead out and the like; `names` are their paths as the archive has them. `only`: the one folder that gave way to its contents. */
export type Unpacked = { files: number; bytes: number; leftOut: number; names: string[]; only?: string };

export type UnpackAsk = { archive: string; kind: ArchiveKind; into: string; entries: number; bytes: number };
/** What the thread sends. It waits for an answer after `room`. */
export type UnpackMessage = { room: number } | { done: Unpacked } | { wrong: Why; name: string };

/** Beside `into`, while the one folder that holds everything takes its place. */
export const innerOf = (into: string): string => `${into}.inner`;

function refusal(why: Why, name: string, limits: UnpackLimits): UserError {
  switch (why) {
    case "outside": return new UserError("invalid", `This archive holds a file that would land outside the workspace (${name}), so nothing was unpacked.`);
    case "name": return new UserError("invalid", `This archive holds a name that cannot be used here (${name}), so nothing was unpacked.`);
    case "entries": return new UserError("invalid", `This archive holds more than ${limits.entries.toLocaleString("en-US")} files. Leave out folders such as node_modules and try again.`);
    case "bytes": return new UserError("invalid", `Unpacked, that is larger than a workspace may be (${(limits.bytes / 1e9).toFixed(1)} GB).`);
    case "record": return new UserError("invalid", "This archive says more than 1 MB about one of its files, so nothing was unpacked.");
    case "password": return new UserError("invalid", "This .zip has a password. Unpack it and upload it without one.");
    case "method": return new UserError("invalid", "This .zip is packed in a way that cannot be opened here. Pack it again as an ordinary .zip or a .tar.gz file.");
    case "damaged": return new UserError("invalid", "The archive could not be unpacked: it is damaged or not complete.");
    case "full": return new UserError("unavailable", "There is no room left. Nothing was changed.");
  }
}
export const stopped = (): UserError => new UserError("unavailable", "This was stopped, so nothing was unpacked.");

/**
 * Unpacks in a thread of its own, which can be ended whatever the archive makes it do. `into` must not exist yet, and nobody else may write below
 * the folder it is in. An archive of one folder becomes that folder's contents. On any failure nothing of it is left. `room` is called before the
 * first byte and after every 64 MB, and refuses by throwing.
 */
export async function unpack(archive: string, kind: ArchiveKind, into: string, limits: UnpackLimits, { signal, room }: { signal: AbortSignal; room?: (bytes: number) => Promise<void> }): Promise<Unpacked> {
  if (signal.aborted) throw stopped();
  await mkdir(into, { mode: 0o700 });
  try {
    const ask: UnpackAsk = { archive, kind, into, entries: limits.entries, bytes: limits.bytes };
    const worker = new Worker(join(import.meta.dirname, "unpack-worker.ts"), { workerData: ask, resourceLimits: { maxOldGenerationSizeMb: 512 } });
    const { promise, resolve, reject } = Promise.withResolvers<Unpacked>();
    worker.on("message", (message: UnpackMessage) => {
      if ("done" in message) resolve(message.done);
      else if ("wrong" in message) reject(new ArchiveRefused(message.wrong, refusal(message.wrong, message.name, limits)));
      else (room?.(message.room) ?? Promise.resolve()).then(() => worker.postMessage("go"), reject);
    });
    worker.on("error", (error: NodeJS.ErrnoException) => reject(error.code === "ERR_WORKER_OUT_OF_MEMORY" ? new UserError("invalid", "This archive needs too much memory, so nothing was unpacked.") : error));
    worker.once("exit", () => reject(new Error("The thread that unpacks ended without an answer.")));
    const stop = () => reject(stopped());
    signal.addEventListener("abort", stop, { once: true });
    const timer = setTimeout(() => reject(new UserError("invalid", "This took too long, so nothing was unpacked. Leave out what can be made again, such as node_modules.")), limits.ms);
    // Whatever comes first, the thread is gone before anything of its work is used or removed.
    try { return await promise; } finally { clearTimeout(timer); signal.removeEventListener("abort", stop); await worker.terminate(); }
  } catch (error) {
    for (const folder of [into, innerOf(into)]) await rm(folder, { recursive: true, force: true });
    throw error;
  }
}

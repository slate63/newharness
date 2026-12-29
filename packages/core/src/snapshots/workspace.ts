import { rmSync } from "node:fs";
import { join } from "node:path";
import { Worker } from "node:worker_threads";
import type { ErrorCode } from "@newharness/protocol";
import { UserError } from "../errors.ts";
import { foldedName } from "../workspace/files.ts";
import { checkHash, DamagedContent, type FolderEntry, type Objects, readFolder } from "./objects.ts";
import type { WorkspaceSnapshots } from "./snapshots.ts";
import { damagedAt, goneState, type Place, type States } from "./states.ts";

export type StateAsk = { do: "take"; git: boolean; also?: readonly string[] } | { do: "changes"; from: string; to?: string } | { do: "ignored"; most: number } | { do: "names"; most: { files: number; ignored: number } } | { do: "restore"; snapshot: string } | { do: "restoreFile"; snapshot: string; path: string };
/** What the thread sends. It waits for an answer after `room`. */
export type StateMessage = { alive: true } | { room: number } | { done: unknown } | { wrong: { code: ErrorCode; message: string } };
type Answers = { [Do in StateAsk["do"]]: Awaited<ReturnType<States[Do]>> };
type Options = { signal?: AbortSignal; room?: (bytes: number) => Promise<void> };

/** A single file of 2 GB takes this long on a slow disk. An ignore file can also hold a rule that never comes to an end. */
const longestStepMs = 5 * 60_000;
const stopped = () => new UserError("unavailable", "This was stopped.");

async function inThread(place: Place, ask: StateAsk, { signal, room }: Options = {}): Promise<unknown> {
  if (signal?.aborted) throw stopped();
  const worker = new Worker(join(import.meta.dirname, "worker.ts"), { workerData: { place, ask }, resourceLimits: { maxOldGenerationSizeMb: 512 } });
  const { promise, resolve, reject } = Promise.withResolvers<unknown>();
  const timer = setTimeout(() => reject(new UserError("unavailable", "A file or an ignore file took too long to read.")), longestStepMs);
  worker.on("message", (message: StateMessage) => {
    timer.refresh();
    if ("done" in message) resolve(message.done);
    else if ("wrong" in message) reject(new UserError(message.wrong.code, message.wrong.message));
    else if ("room" in message) (room?.(message.room) ?? Promise.resolve()).then(() => worker.postMessage("go"), reject);
  });
  worker.on("error", (error: NodeJS.ErrnoException) => reject(error.code === "ERR_WORKER_OUT_OF_MEMORY" ? new UserError("unavailable", "The workspace holds too many files for the server's memory.") : error));
  worker.once("exit", () => reject(new Error("The thread for the states of files ended without an answer.")));
  const stop = () => reject(stopped());
  signal?.addEventListener("abort", stop, { once: true });
  // Whatever comes first, the thread is gone before anybody else uses the files or the store.
  try { return await promise; } finally { clearTimeout(timer); signal?.removeEventListener("abort", stop); await worker.terminate(); }
}

/** `inUse` keeps the store from being cleaned while the work lasts. */
export function snapshotsIn(place: Place, objects: Objects, inUse: <T>(work: () => Promise<T>) => Promise<T>): WorkspaceSnapshots {
  // It becomes the name of a file.
  if (!/^[\w-]{1,100}$/.test(place.workspaceId)) throw new UserError("invalid", "That is not the id of a workspace.");
  const run = <Do extends StateAsk["do"]>(ask: Extract<StateAsk, { do: Do }>, options?: Options) => inUse(() => inThread(place, ask, options) as Promise<Answers[Do]>);
  /** What stands in a folder of a state. `path` is what was asked for. `isTop`: it is the state itself. */
  const listOf = async (hash: string, path: string, isTop: boolean): Promise<FolderEntry[]> => {
    const bytes = await objects.read(hash).catch((error) => { throw error instanceof DamagedContent ? damagedAt(path) : error; });
    if (!bytes && isTop) throw goneState();
    const list = bytes && readFolder(bytes);
    if (!list) throw damagedAt(path);
    return list;
  };
  /** What a state has under this path. */
  const anyAt = async (snapshot: string, path: string): Promise<FolderEntry | undefined> => {
    let entry: FolderEntry | undefined;
    let hash = checkHash(snapshot);
    for (const step of path.split("/")) {
      if (entry && entry.kind !== "folder") return undefined;
      entry = (await listOf(hash, path, !entry)).find(({ name }) => name === step);
      if (!entry) return undefined;
      hash = entry.hash;
    }
    return entry;
  };
  /** Several folders can have the same name but for its letters, so each of them is looked into. */
  const isLikeIn = async (hash: string, [step = "", ...below]: readonly string[], path: string, isTop: boolean): Promise<boolean> => {
    const wanted = foldedName(step);
    for (const { name, kind, hash: its } of await listOf(hash, path, isTop)) {
      if (foldedName(name) === wanted && (!below.length || (kind === "folder" && await isLikeIn(its, below, path, false)))) return true;
    }
    return false;
  };
  const entryAt = async (snapshot: string, path: string): Promise<FolderEntry | undefined> => { const entry = await anyAt(snapshot, path); return entry?.kind === "file" || entry?.kind === "run" ? entry : undefined; };
  return {
    async take({ git = false, also = [], ...options } = {}) {
      try { return await run({ do: "take", git, also }, options); }
      catch (error) { return { missed: "failed", reason: error instanceof Error ? error.message : String(error) }; }
    },
    changes: async (from, to) => run({ do: "changes", from: checkHash(from), ...(to === undefined ? {} : { to: checkHash(to) }) }),
    read: (snapshot, path) => inUse(async () => {
      const entry = await entryAt(snapshot, path);
      if (!entry) return undefined;
      const bytes = await objects.read(entry.hash).catch((error) => { throw error instanceof DamagedContent ? damagedAt(path) : error; });
      if (!bytes) throw damagedAt(path);
      return bytes;
    }),
    hashOf: (snapshot, path) => inUse(async () => (await entryAt(snapshot, path))?.hash),
    entryOf: (snapshot, path) => inUse(async () => { const entry = await anyAt(snapshot, path); return entry && { kind: entry.kind, hash: entry.hash, size: entry.size }; }),
    hasLike: (snapshot, path) => inUse(() => isLikeIn(checkHash(snapshot), path.split("/"), path, true)),
    ignored: async (most) => run({ do: "ignored", most }),
    names: async (most, signal) => run({ do: "names", most }, signal && { signal }),
    restore: async (snapshot) => run({ do: "restore", snapshot: checkHash(snapshot) }),
    restoreFile: async (snapshot, path) => run({ do: "restoreFile", snapshot: checkHash(snapshot), path }),
    forget: () => inUse(async () => rmSync(join(place.store, "index", place.workspaceId), { force: true })),
  };
}

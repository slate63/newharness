import { resolve } from "node:path";
import type { FileChange } from "@newharness/protocol";
import { Objects } from "./objects.ts";

export { DamagedContent } from "./objects.ts";

export type Taken = { snapshot: string; files: number; bytes: number; leftOut: number } | { missed: "too-large" | "failed"; reason: string };
/** The states of one workspace. */
export interface WorkspaceSnapshots {
  /** `git`: with `.git`, but without the names in it that can make git run something. `room`: asked before contents are written. */
  take(options?: { signal?: AbortSignal; git?: boolean; room?: (bytes: number) => Promise<void> }): Promise<Taken>;
  /** `to` left out: the files now. */
  changes(from: string, to?: string): Promise<FileChange[]>;
  /** One file of a snapshot. */
  read(snapshot: string, path: string): Promise<Buffer | undefined>;
  hashOf(snapshot: string, path: string): Promise<string | undefined>;
  restore(snapshot: string): Promise<{ restored: number; removed: number; failed: string[] }>;
  restoreFile(snapshot: string, path: string): Promise<void>;
  forget(): Promise<void>;
}

/** Who uses a store now, by its folder. Many can store at once, but nobody while it is cleaned. */
type Use = { storing: Set<Promise<void>>; cleaning?: Promise<void> | undefined };
const uses = new Map<string, Use>();
const nothing = () => {};
function useOf(root: string): Use {
  let use = uses.get(root);
  if (!use) uses.set(root, (use = { storing: new Set() }));
  return use;
}
const left = (root: string, use: Use) => { if (!use.cleaning && !use.storing.size) uses.delete(root); };
/** Nothing is awaited between finding that nobody cleans and taking the place. */
async function whileStoring<T>(root: string, work: () => Promise<T>): Promise<T> {
  let use = useOf(root);
  while (use.cleaning) { await use.cleaning; use = useOf(root); }
  const done = work();
  const settled = done.then(nothing, nothing);
  use.storing.add(settled);
  try { return await done; } finally { use.storing.delete(settled); left(root, use); }
}
async function whileCleaning<T>(root: string, work: () => Promise<T>): Promise<T> {
  let use = useOf(root);
  while (use.cleaning) { await use.cleaning; use = useOf(root); }
  // Taken before the others are done, so that new ones cannot keep it waiting for ever.
  const done = Promise.all(use.storing).then(work);
  use.cleaning = done.then(nothing, nothing);
  try { return await done; } finally { use.cleaning = undefined; left(root, use); }
}

/** The store of one person, or of one incognito conversation. */
export class Snapshots {
  readonly #root: string;
  readonly #objects: Objects;
  /** `root` is the store's own folder. The folder above it must be there, and is never made here. */
  constructor(root: string) { this.#root = resolve(root); this.#objects = new Objects(this.#root); }

  /** Stores one content and gives its hash. One that is there already becomes young again. Within an hour something must name it. */
  put(bytes: Uint8Array): Promise<string> { return whileStoring(this.#root, () => this.#objects.put(bytes)); }
  /** The content, or undefined when it is not there. Throws `DamagedContent` when its bytes are no longer the same. */
  read(hash: string): Promise<Buffer | undefined> { return this.#objects.read(hash); }
  /** Which of these are not there. */
  missing(hashes: readonly string[]): Promise<string[]> { return this.#objects.missing(hashes); }
  of(_workspaceId: string, _folder: string): WorkspaceSnapshots { throw new Error("Snapshots of a workspace are not built yet."); }
  /** Removes what is older than an hour and neither named nor below a named folder. A function is asked once nothing is being stored any more. */
  clean(keep: ReadonlySet<string> | (() => ReadonlySet<string>)): Promise<{ freed: number }> {
    return whileCleaning(this.#root, () => this.#objects.clean(typeof keep === "function" ? keep : () => keep));
  }
}

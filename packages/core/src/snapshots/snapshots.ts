import { resolve } from "node:path";
import type { FileChange } from "@newharness/protocol";
import { Objects } from "./objects.ts";
import { snapshotsIn } from "./workspace.ts";

export { describer } from "./differences.ts";
export { DamagedContent } from "./objects.ts";
export { contentsIn, differences, isSameEntry, missingOf, type TreeEntry } from "./trees.ts";

/** `closed`: folders that the server has no right to read, and rules that it cannot read. Nobody knows what is there. */
export type Names = { files: string[]; ignored: string[]; closed: string[] };
export type Taken = { snapshot: string; files: number; bytes: number; leftOut: number } | { missed: "too-large" | "failed"; reason: string };
/** The states of one workspace. */
export interface WorkspaceSnapshots {
  /**
   * `git`: with `.git`, but without the names in it that can make git run something. `room`: asked before contents are written, in steps of
   * 8 MB or more, and refuses by throwing. `also`: files that are taken even where the ignore rules leave them out now, because they are about
   * to be replaced. Never throws itself: `missed` says why there is no state.
   */
  take(options?: { signal?: AbortSignal; git?: boolean; also?: readonly string[]; room?: (bytes: number) => Promise<void> }): Promise<Taken>;
  /** `to` left out: the files now. What the state left out is not in the list. */
  changes(from: string, to?: string): Promise<FileChange[]>;
  /** One file of a snapshot. Undefined when it had none there, or a link or folder. Throws when it is damaged. */
  read(snapshot: string, path: string): Promise<Buffer | undefined>;
  hashOf(snapshot: string, path: string): Promise<string | undefined>;
  /** What a snapshot has at a path, whatever it is. The content of a link is where it leads. */
  entryOf(snapshot: string, path: string): Promise<{ kind: "file" | "run" | "link" | "folder"; hash: string; size: number } | undefined>;
  /** Whether a snapshot has anything at a path when capital letters make no difference, nor what else a disk can pass over in a name. */
  hasLike(snapshot: string, path: string): Promise<boolean>;
  /** The files and folders that the ignore rules leave out now, each folder once and with a slash at its end. At most `most`. */
  ignored(most: number): Promise<string[]>;
  /**
   * The names of all files now, without links, and of what the ignore rules leave out, as `ignored` gives it. Only the rules of git count, so a name that
   * a search passes over because of its own lists, such as `.ignore`, is here. At most so many of each. Both are sorted.
   */
  names(most: { files: number; ignored: number }, signal?: AbortSignal): Promise<Names>;
  /**
   * Puts every file back that is in the snapshot, and removes those that are newer. What the snapshot left out stays. `failed` names what could
   * not be put back or removed; the rest is as it was. Doing it again finishes one that was cut short.
   */
  restore(snapshot: string): Promise<{ restored: number; removed: number; failed: string[] }>;
  /** Puts one file back, or removes it when it is newer. */
  restoreFile(snapshot: string, path: string): Promise<void>;
  /** For a workspace that is deleted. Its contents go with the next cleaning. */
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

  /**
   * Stores one content and gives its hash. One that is there already becomes young again. Within an hour something must name it. `lasting`: it is there
   * after a power cut too, which takes a moment longer.
   */
  put(bytes: Uint8Array, { lasting = false }: { lasting?: boolean } = {}): Promise<string> { return whileStoring(this.#root, () => this.#objects.put(bytes, undefined, lasting)); }
  /** The content, or undefined when it is not there. Throws `DamagedContent` when its bytes are no longer the same. */
  read(hash: string): Promise<Buffer | undefined> { return this.#objects.read(hash); }
  /** Which of these are not there. */
  missing(hashes: readonly string[]): Promise<string[]> { return this.#objects.missing(hashes); }
  /** The states of a workspace whose files are in `folder`. Nobody else may replace files there while they are put back. */
  of(workspaceId: string, folder: string): WorkspaceSnapshots {
    return snapshotsIn({ store: this.#root, workspaceId, folder: resolve(folder) }, this.#objects, (work) => whileStoring(this.#root, work));
  }
  /** Removes what is older than an hour and neither named nor below a named folder. A function is asked once nothing is being stored any more. */
  clean(keep: ReadonlySet<string> | (() => ReadonlySet<string>)): Promise<{ freed: number }> {
    return whileCleaning(this.#root, () => this.#objects.clean(typeof keep === "function" ? keep : () => keep));
  }
  /** Removes all but these at once, however young they are. Only for a store that one user has alone: a content that is not named yet would go too. */
  keepOnly(names: ReadonlySet<string>): Promise<void> { return whileCleaning(this.#root, () => this.#objects.keepOnly(names)); }
}

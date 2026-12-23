import type { FileAct } from "@newharness/protocol";
import { UserError } from "../errors.ts";
import type { DiskUse } from "../server/upkeep.ts";
import type { SnapshotService } from "../snapshots/service.ts";
import type { Snapshots } from "../snapshots/snapshots.ts";
import { newId, sha256 } from "../storage/ids.ts";
import type { UserSpace } from "../users/space.ts";
import { FileError, type FileStat, repositoryOf, type WorkspaceFiles } from "../workspace/files.ts";

/** Who makes a change. `conversationId`: for a helper the conversation it works for. */
export type By = { who: "person" | "assistant"; conversationId: string | null };
/** One file of an action. `before` and `after` name contents; null means that there was no file. A path that ends in / is a folder. */
export type KeptRow = {
  path: string; before: string | null; after: string | null; what: FileAct["what"]; executable: boolean; undoable: boolean;
  /** The contents are where a link led. */
  link: boolean;
  /** The old name of what was moved here. */
  from: string | null;
};
export const keptRow = (row: Pick<KeptRow, "path" | "what"> & Partial<KeptRow>): KeptRow => ({ before: null, after: null, executable: false, undoable: true, link: false, from: null, ...row });

export const largestKeptFile = 50 * 1024 * 1024;
const mostFiles = 10_000;
const mostBytes = 2 * 1024 ** 3;
const day = 86_400_000;
const keptDays = 30;
const mostShown = 100;
const rowsAtOnce = 500;

/** Why nothing was kept, so that nothing may go unless the person says so. */
export class NotKept extends Error {
  readonly reason: "too-large" | "no-room";
  constructor(reason: NotKept["reason"]) { super(reason); this.reason = reason; }
}
export const noRoom = () => new FileError("ENOSPC", "There is no room left. Nothing was changed.");

/** What stands at a path, with everything below it. */
export type Tree = {
  isFolder: boolean; all: Map<string, FileStat>;
  /** Files and links. */
  files: { path: string; stat: FileStat }[];
  /** Folders that hold nothing. */
  empty: string[];
  /** Also those that are not in `files`, because there are too many. */
  count: number; bytes: number;
  /** False when something in it can neither be kept nor followed: too much, or neither a file nor a link nor a folder, or under a name that is no text. */
  whole: boolean;
  /** The first folder in it that holds a `.git`. */
  repository: string | undefined;
};
/** Undefined when nothing is there. Links are never followed. */
export async function treeAt(files: WorkspaceFiles, path: string): Promise<Tree | undefined> {
  const top = await files.stat(path);
  if (!top) return undefined;
  const tree: Tree = { isFolder: top.kind === "folder", all: new Map(), files: [], empty: [], count: 0, bytes: 0, whole: true, repository: undefined };
  const filled = new Set<string>();
  const add = (at: string, stat: FileStat, named: boolean) => {
    tree.repository ??= repositoryOf(at);
    if (stat.kind !== "folder") { tree.count++; tree.bytes += stat.bytes; }
    if (!named || stat.kind === "other" || tree.count > mostFiles || tree.all.size > 2 * mostFiles) tree.whole = false;
    if (!tree.whole) return;
    tree.all.set(at, stat);
    if (at !== path) filled.add(at.slice(0, at.lastIndexOf("/")));
    if (stat.kind !== "folder") tree.files.push({ path: at, stat });
  };
  add(path, top, true);
  if (tree.isFolder) await files.below(path, ({ path: at, named, ...stat }) => add(at, stat, named));
  if (tree.bytes > mostBytes) tree.whole = false;
  tree.empty = [...tree.all].filter(([at, { kind }]) => kind === "folder" && !filled.has(at)).map(([at]) => at);
  return tree;
}
/** Whether a file is still the one that was looked at. A folder is told by its name, because what is in it is asked for one by one. */
export const isSame = (then: FileStat | undefined, now: FileStat): boolean =>
  then !== undefined && then.kind === now.kind && (now.kind === "folder" || (then.inode === now.inode && then.bytes === now.bytes && then.modifiedMs === now.modifiedMs && then.changedMs === now.changedMs));

/** Where a link leads, as the bytes that are kept of it. A target that is no text would not come back as it was. */
async function linkBytes(files: WorkspaceFiles, path: string): Promise<Buffer> {
  const target = await files.readLink(path);
  if (target.includes("\uFFFD") || Buffer.byteLength(target) > 1000) throw new NotKept("too-large");
  return Buffer.from(target);
}
const bytesOf = (files: WorkspaceFiles, path: string, stat: FileStat): Promise<Buffer> => (stat.kind === "link" ? linkBytes(files, path) : files.readBytes(path, largestKeptFile));
/** The hash of what a file holds, or of where a link leads. Null when nothing is there, and "" for anything else. */
export async function stateAt(files: WorkspaceFiles, path: string): Promise<{ hash: string; stat: FileStat } | null> {
  const stat = await files.stat(path);
  if (!stat) return null;
  const hash = stat.kind === "file" ? await files.hash(path) : stat.kind === "link" ? sha256(await files.readLink(path)) : "";
  return { hash: hash ?? "", stat };
}
async function atOnce<T>(most: number, all: readonly T[], work: (one: T) => Promise<void>): Promise<void> {
  const rest = all.values();
  let failed = false;
  await Promise.all(Array.from({ length: most }, async () => { for (const one of rest) { if (failed) return; try { await work(one); } catch (error) { failed = true; throw error; } } }));
}

/** The rows of `kept_files`, and the contents they name. */
export class Kept {
  readonly #snapshots: SnapshotService;
  readonly #disk: Pick<DiskUse, "ensureRoom">;
  /** Contents that were stored for a change whose row is not written yet. */
  readonly #waiting = new Map<string, Set<Set<string>>>();
  /**
   * What the assistant did in each open incognito conversation, kept in memory alone, like those conversations. `acts`: its actions, whose rows name none.
   * `wrote`: the contents it wrote, which are kept in the conversation's own store, so that nothing of it stays when it closes.
   */
  readonly #incognito = new WeakMap<UserSpace, Map<string, { acts: Set<string>; wrote: Set<string> }>>();
  #last = 0;
  constructor(snapshots: SnapshotService, disk: Pick<DiskUse, "ensureRoom">) {
    this.#snapshots = snapshots;
    this.#disk = disk;
    snapshots.keeps("kept-files", (space) => [
      ...space.db.all("SELECT DISTINCT before_hash FROM kept_files WHERE before_hash IS NOT NULL AND undoable = 1").map((row) => String(row.before_hash)), ...[...(this.#waiting.get(space.id) ?? [])].flatMap((hashes) => [...hashes]),
    ]);
  }

  /** The person's store, or that of the incognito conversation that wrote these contents. What the person had before stays theirs, whoever changes it. */
  #storeOf(space: UserSpace, hash: string): Snapshots {
    const all = this.#incognito.get(space);
    return this.#snapshots.of(space, all && space.incognitoConversations().find(({ id }) => all.get(id)?.wrote.has(hash))?.id);
  }
  /** Sets this much aside until its answer is called. */
  async room(space: UserSpace, bytes: number): Promise<() => void> {
    try { return await this.#disk.ensureRoom(space.id, bytes); } catch (error) { if (error instanceof UserError) throw noRoom(); throw error; }
  }
  /** What is stored during the work stays, however long it takes. After it the rows name what must stay. */
  async whileKeeping<T>(space: UserSpace, work: (hashes: Set<string>) => Promise<T>): Promise<T> {
    const hashes = new Set<string>();
    const all = this.#waiting.get(space.id) ?? new Set();
    this.#waiting.set(space.id, all.add(hashes));
    try { return await work(hashes); } finally { all.delete(hashes); if (!all.size && this.#waiting.get(space.id) === all) this.#waiting.delete(space.id); }
  }
  /** Sets aside the room that keeping it takes. Throws `NotKept` when it cannot be kept as a whole. */
  async roomFor(space: UserSpace, tree: Tree): Promise<() => void> {
    if (!tree.whole || tree.files.some(({ stat }) => stat.bytes > largestKeptFile)) throw new NotKept("too-large");
    try { return await this.room(space, tree.bytes); } catch (error) { if (error instanceof FileError) throw new NotKept("no-room"); throw error; }
  }
  /** Puts what a tree holds into the store, and gives the hash of each file. Throws `NotKept` when it cannot be kept as a whole. */
  async keep(space: UserSpace, files: WorkspaceFiles, tree: Tree, hashes: Set<string>): Promise<Map<string, string>> {
    const release = await this.roomFor(space, tree);
    try {
      const found = new Map<string, string>();
      const put = async ({ path, stat }: Tree["files"][number]) => {
        let bytes: Buffer;
        try { bytes = await bytesOf(files, path, stat); } catch (error) {
          // It grew, or the server may not read it.
          if (error instanceof FileError && ["EFBIG", "EACCES"].includes(error.fileCode)) throw new NotKept("too-large");
          throw error;
        }
        let hash: string;
        try { hash = await this.#storeOf(space, sha256(bytes)).put(bytes); } catch (error) { if (error instanceof UserError && error.code === "unavailable") throw new NotKept("no-room"); throw error; }
        hashes.add(hash);
        found.set(path, hash);
      };
      // Each waits for the disk, so small ones go side by side. Of the large ones only one is in memory.
      const isSmall = ({ stat }: Tree["files"][number]) => stat.bytes <= 1024 * 1024;
      await atOnce(8, tree.files.filter(isSmall), put);
      await atOnce(1, tree.files.filter((file) => !isSmall(file)), put);
      return found;
    } finally { release(); }
  }
  /** Undefined when it is not there any more. Throws when it is damaged. */
  read(space: UserSpace, hash: string): Promise<Buffer | undefined> { return this.#storeOf(space, hash).read(hash); }
  /** Which of these are not there. */
  async missing(space: UserSpace, hashes: readonly string[]): Promise<string[]> {
    const byStore = Map.groupBy(hashes, (hash) => this.#storeOf(space, hash));
    return (await Promise.all([...byStore].map(([store, its]) => store.missing(its)))).flat();
  }

  /** Writes the rows of one action and gives its id. */
  write(space: UserSpace, workspaceId: string, by: By, rows: readonly KeptRow[]): string {
    const act = newId();
    this.#remember(space, by, act, rows);
    // Two actions in one millisecond still have an order.
    const time = Date.now();
    this.#last = time <= this.#last && this.#last - time < 1000 ? this.#last + 1 : time;
    const at = new Date(this.#last).toISOString();
    space.db.transaction(() => {
      const conversation = conversationOf(space, by.conversationId);
      for (let from = 0; from < rows.length; from += rowsAtOnce) {
        const some = rows.slice(from, from + rowsAtOnce);
        space.db.run(
          `INSERT INTO kept_files (id, act, workspace_id, conversation_id, path, before_hash, after_hash, what, made_by, executable, undoable, at, link, from_path) VALUES ${some.map(() => "(?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)").join(", ")}`,
          ...some.flatMap((row) => [newId(), act, workspaceId, conversation, row.path, row.before, row.after, row.what, by.who, Number(row.executable), Number(row.undoable), at, Number(row.link), row.from]),
        );
      }
    });
    return act;
  }
  #remember(space: UserSpace, by: By, act: string, rows: readonly KeptRow[]): void {
    const id = by.conversationId;
    if (by.who !== "assistant" || id === null || !space.has(id) || !space.conversation(id).incognito) return;
    const all = this.#incognito.get(space) ?? new Map<string, { acts: Set<string>; wrote: Set<string> }>();
    for (const each of all.keys()) if (!space.has(each)) all.delete(each);
    // A helper has a store of its own, which goes before that of the conversation it works for.
    const main = mainOf(space, id), its = all.get(main) ?? { acts: new Set(), wrote: new Set() };
    this.#incognito.set(space, all.set(main, its));
    its.acts.add(act);
    for (const { before, after } of rows) if (after !== null && after !== before) its.wrote.add(after);
  }
  rows(space: UserSpace, workspaceId: string, act: string): KeptRow[] {
    return space.db.all("SELECT * FROM kept_files WHERE act = ? AND workspace_id = ? ORDER BY path", act, workspaceId).map(rowOf);
  }
  /** What the assistant changed in one conversation, its helpers included, oldest first. */
  ofConversation(space: UserSpace, workspaceId: string, conversationId: string): (KeptRow & { act: string })[] {
    const acts = this.#incognito.get(space)?.get(conversationId)?.acts;
    const rows = acts
      ? space.db.all("SELECT * FROM kept_files WHERE workspace_id = ? AND conversation_id IS NULL AND made_by = 'assistant' ORDER BY at, id", workspaceId).filter((row) => acts.has(String(row.act)))
      : space.db.all("SELECT * FROM kept_files WHERE conversation_id = ? AND workspace_id = ? AND made_by = 'assistant' ORDER BY at, id", conversationId, workspaceId);
    return rows.map((row) => ({ ...rowOf(row), act: String(row.act) }));
  }
  history(space: UserSpace, workspaceId: string, path: string): FileAct[] {
    return space.db.all("SELECT act, at, made_by, what, undoable FROM kept_files WHERE workspace_id = ? AND path IN (?, ?) ORDER BY at DESC, id DESC LIMIT ?", workspaceId, path, `${path}/`, mostShown)
      .map((row) => ({ act: String(row.act), at: String(row.at), by: row.made_by as FileAct["by"], what: row.what as FileAct["what"], undoable: Boolean(row.undoable) }));
  }
  /** Who made the newest change that is known of each of these files, and what it left there. */
  lastOf(space: UserSpace, workspaceId: string, paths: readonly string[]): Map<string, { by: By["who"]; after: string | null }> {
    return new Map(space.db.all("SELECT DISTINCT ON (path) path, made_by, after_hash FROM kept_files WHERE workspace_id = ? AND path IN (SELECT jsonb_array_elements_text(?::jsonb)) ORDER BY path, at DESC, id DESC", workspaceId, JSON.stringify(paths))
      .map((row) => [String(row.path), { by: row.made_by as By["who"], after: row.after_hash as string | null }]));
  }
  byPerson(space: UserSpace, workspaceId: string, since: string): string[] {
    return space.db.all("SELECT path, MAX(at) AS last FROM kept_files WHERE workspace_id = ? AND made_by = 'person' AND at > ? GROUP BY path ORDER BY last, path", workspaceId, since).map((row) => String(row.path));
  }
  lastByPerson(space: UserSpace, workspaceId: string): string | undefined {
    return (space.db.get("SELECT MAX(at) AS last FROM kept_files WHERE workspace_id = ? AND made_by = 'person'", workspaceId)?.last ?? undefined) as string | undefined;
  }
  /** Forgets all rows of a workspace. The contents that nothing else names go when the store is cleaned. */
  forget(space: UserSpace, workspaceId: string): void { space.db.run("DELETE FROM kept_files WHERE workspace_id = ?", workspaceId); }
  /** Forgets what is over 30 days old, and says whether there was any. */
  forgetOld(space: UserSpace): boolean { return space.db.run("DELETE FROM kept_files WHERE at < ?", new Date(Date.now() - keptDays * day).toISOString()) > 0; }
}

const rowOf = (row: Record<string, unknown>): KeptRow => ({
  path: String(row.path), before: row.before_hash as string | null, after: row.after_hash as string | null, what: row.what as KeptRow["what"], executable: Boolean(row.executable), undoable: Boolean(row.undoable), link: Boolean(row.link), from: row.from_path as string | null,
});
/** The conversation that a helper works for, as far up as there still is one. */
function mainOf(space: UserSpace, id: string): string {
  const { parentId } = space.conversation(id);
  return parentId && space.has(parentId) ? mainOf(space, parentId) : id;
}
/** The main conversation as the tables may name it: none for an incognito one, which leaves no trace, and none for one that is gone. */
function conversationOf(space: UserSpace, id: string | null): string | null {
  if (id === null || !space.conversations.has(id)) return null;
  const { parentId } = space.conversations.get(id);
  return parentId ? conversationOf(space, parentId) : id;
}

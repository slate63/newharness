import { posix } from "node:path";
import type { FileAct, Result } from "@newharness/protocol";
import type { StoredConversation } from "../conversation/store.ts";
import { notFound, UserError } from "../errors.ts";
import type { Services } from "../server/services.ts";
import { DamagedContent } from "../snapshots/snapshots.ts";
import type { UserSpace, UserSpaces } from "../users/space.ts";
import { changedSince, type Content, FileError, type FileStat, isProtected, missing, repositoryOf, type WorkspaceFiles } from "../workspace/files.ts";
import type { WorkspaceManager } from "../workspace/manager.ts";
import type { BeforeChange, FileAction } from "../workspace/registry.ts";
import { look } from "./look.ts";
import { takenIn } from "./taken-in.ts";
import { type By, isSame, type Kept, keptRow, type KeptRow, largestKeptFile, noRoom, NotKept, stateAt, type Tree, treeAt } from "./kept.ts";

export type { By } from "./kept.ts";
export type { Content } from "../workspace/files.ts";

/** How often a write is tried anew when whatever stands there may be replaced and it changes meanwhile. */
const mostTries = 5;
const person: By = { who: "person", conversationId: null };

/** Nothing was removed, because the person has to say first that they mean it. */
export class NotRemoved extends FileError {
  readonly reason: "holds-files" | "too-large" | "no-room";
  readonly files: number;
  constructor(reason: NotRemoved["reason"], files: number) {
    super(reason === "holds-files" ? "ENOTEMPTY" : reason === "too-large" ? "EFBIG" : "ENOSPC", { "holds-files": "This folder holds files.", "too-large": "This is too large to undo.", "no-room": "There is no room to keep this for an undo." }[reason]);
    this.reason = reason;
    this.files = files;
  }
}

/** A path as it is stored and shown: from the top of the workspace. */
export const inside = (path: string): string => (path === "/workspace" ? "" : path.replace(/^\/workspace\//, ""));
const isFolderPath = (path: string) => path.endsWith("/");
const withoutSlash = (path: string) => path.replace(/\/$/, "");
const undoLoses = () => new FileError("ECHANGED", "This file has changed since. Undo would lose that.");
/** What stands in the way of an undo is a change made since. */
function asUndo(error: unknown): unknown {
  return error instanceof FileError && ["ECHANGED", "EEXIST", "ENOENT", "ENOTDIR", "EISDIR"].includes(error.fileCode) ? undoLoses() : error;
}

/** Changes to the files of a workspace that can be undone. What a change replaces is in the store before the change, and its row is written after it. */
export class WorkFiles {
  readonly #manager: WorkspaceManager;
  readonly #kept: Kept;
  constructor(manager: WorkspaceManager, kept: Kept) { this.#manager = manager; this.#kept = kept; }

  /**
   * What a person is refused whatever they answer, so it is asked before any question: the data of git, a folder with a repository in it, and
   * a file that acts later while a command runs.
   */
  async check(space: UserSpace, workspaceId: string, ...paths: string[]): Promise<void> {
    const files = this.#manager.filesFor(space, workspaceId, "person");
    for (const path of paths.map(inside)) {
      this.#checkName(workspaceId, path, person);
      if ((await files.stat(path))?.kind === "folder") this.#checkTree(await treeAt(files, path));
    }
  }
  #checkName(workspaceId: string, path: string, by: By): void {
    if (path === "") throw new FileError("EINVAL", "The top folder of a workspace stays as it is.");
    if (by.who !== "person") return;
    if (repositoryOf(path) !== undefined) throw new FileError("EACCES", "Git keeps its own data here. It cannot be changed by hand.");
    if (isProtected(path) && this.#manager.commandRuns(workspaceId)) throw new FileError("EBUSY", "A command is still running here. Stop it first.");
  }
  #checkTree(tree: Tree | undefined): void {
    if (tree?.repository !== undefined) throw new FileError("EACCES", `There is a Git repository in ${tree.repository || "the top folder"}. Git keeps its own data there, so this folder cannot be deleted or moved here.`);
  }
  /** What a file holds, for the person who looks at it. */
  look(space: UserSpace, workspaceId: string, path: string): Promise<Result<"workspaces.file">> { return look(this.#manager, space, workspaceId, path); }
  /** The model is held to its own limits by the files themselves. */
  #files(space: UserSpace, workspaceId: string, by: By): WorkspaceFiles { return this.#manager.filesFor(space, workspaceId, by.who === "person" ? "person" : "model"); }

  /**
   * `base` is the hash of what may be replaced, or null when there may be nothing. Left out, whatever stands there is replaced. Fails with the
   * `FileError` ECHANGED when it is another file, and with EFBIG when what stands there is too large to be kept.
   */
  async save(space: UserSpace, workspaceId: string, path: string, content: Content, { by, base }: { by: By; base?: string | null }): Promise<{ act: string; hash: string; bytes: number }> {
    const at = inside(path);
    const files = this.#files(space, workspaceId, by);
    this.#checkName(workspaceId, at, by);
    return takenIn(space, content, async (whole, bytes) => {
      for (let tried = 1; ; tried++) {
        try { return await this.#saveOnce(space, workspaceId, files, at, whole, bytes, by, base); } catch (error) {
          if (base !== undefined || tried === mostTries || !(error instanceof FileError) || !["ECHANGED", "ENOENT"].includes(error.fileCode)) throw error;
        }
      }
    });
  }
  #saveOnce(space: UserSpace, workspaceId: string, files: WorkspaceFiles, path: string, content: Content, bytes: number, by: By, base: string | null | undefined): Promise<{ act: string; hash: string; bytes: number }> {
    return this.#kept.whileKeeping(space, async (hashes) => {
      const there = await files.stat(path);
      // Says what it is instead of a file.
      if (there && there.kind !== "file") await files.readBytes(path, 0);
      const tree = there && await treeAt(files, path);
      const old = tree?.files[0];
      if (base !== undefined && base !== (old ? await files.hash(path) : null)) throw changedSince(path);
      let before: string | null = null;
      if (tree && old) {
        try { before = (await this.#kept.keep(space, files, tree, hashes)).get(path) ?? null; } catch (error) {
          if (!(error instanceof NotKept)) throw error;
          if (error.reason === "no-room") throw new FileError("ENOSPC", "There is no room left. Nothing was changed.");
          throw new FileError("EFBIG", old.stat.bytes > largestKeptFile ? `${path} is larger than 50 MB, so what it holds cannot be kept for an undo. Delete it first to replace it.` : `The server has no right to read ${path}, so what it holds cannot be kept for an undo. Nothing was changed.`);
        }
      }
      // It can have changed since it was compared.
      if (base !== undefined && base !== before) throw changedSince(path);
      const release = await this.#kept.room(space, bytes);
      try {
        // Only what was kept is replaced.
        const { hash } = await files.writeBytes(path, content, { base: before });
        const act = this.#kept.write(space, workspaceId, by, [keptRow({ path, before, after: hash, what: before === null ? "made" : "changed", executable: old?.stat.executable ?? false })]);
        this.#manager.measureAfterWork(space, workspaceId);
        return { act, hash, bytes };
      } finally { release(); }
    });
  }

  async makeFolder(space: UserSpace, workspaceId: string, path: string): Promise<void> {
    const at = inside(path);
    this.#checkName(workspaceId, at, person);
    const release = await this.#kept.room(space, 0);
    try { await this.#files(space, workspaceId, person).makeFolder(at); } finally { release(); }
  }

  /** Never over something that exists. Nothing is lost by it, so nothing is stored: the rows say what was moved, and undo moves it back. */
  async move(space: UserSpace, workspaceId: string, from: string, to: string, by: By): Promise<{ act: string }> {
    return this.#move(space, workspaceId, inside(from), inside(to), by);
  }
  /** `wanted`: what the files must be, by their paths before the move. */
  async #move(space: UserSpace, workspaceId: string, from: string, to: string, by: By, wanted?: Map<string, string | null>): Promise<{ act: string }> {
    const files = this.#files(space, workspaceId, by);
    for (const path of [from, to]) this.#checkName(workspaceId, path, by);
    const tree = await treeAt(files, from);
    if (!tree) throw missing(from);
    this.#checkTree(tree);
    // Before anything large is read. It is looked at again when it is moved.
    if (await files.stat(to)) throw new FileError("EEXIST", `${to} exists already.`);
    const hashes = new Map<string, string>();
    if (tree.whole) for (const { path } of tree.files) {
      const state = await stateAt(files, path);
      if (!state?.hash) throw changedSince(path);
      hashes.set(path, state.hash);
    }
    if (wanted && !(tree.whole && hashes.size === wanted.size && [...hashes].every(([path, hash]) => wanted.get(path) === hash))) throw undoLoses();
    await files.move(from, to);
    const pair = (path: string, hash: string | null, stat?: FileStat): KeptRow[] => {
      const row = { what: "moved" as const, executable: stat?.executable ?? false, undoable: tree.whole, link: stat?.kind === "link" };
      const next = to + path.slice(from.length);
      return [keptRow({ ...row, path, before: hash }), keptRow({ ...row, path: next, after: hash, from: path })];
    };
    return { act: this.#kept.write(space, workspaceId, by, [
      ...(tree.isFolder || !tree.whole ? pair(tree.isFolder ? `${from}/` : from, null) : []), ...(tree.whole ? tree.files.flatMap(({ path, stat }) => pair(path, hashes.get(path) as string, stat)) : []),
    ]) };
  }

  /**
   * Keeps everything first. Without `everything` it fails with `NotRemoved` for a folder that holds files, and without `forGood` for what cannot be
   * kept. Neither stands for the other. With `forGood`, what cannot be kept is gone for good, and `act` is null; what can be is kept all the same.
   */
  async remove(space: UserSpace, workspaceId: string, path: string, { by, everything = false, forGood = false }: { by: By; everything?: boolean; forGood?: boolean }): Promise<{ act: string | null }> {
    const at = inside(path);
    const files = this.#files(space, workspaceId, by);
    this.#checkName(workspaceId, at, by);
    const tree = await treeAt(files, at);
    if (!tree) throw missing(at);
    this.#checkTree(tree);
    if (tree.isFolder && tree.count && !everything) {
      // That it could not be undone is said first, so that one question can ask for both.
      if (!forGood) try { (await this.#kept.roomFor(space, tree))(); } catch (error) { throw error instanceof NotKept ? new NotRemoved(error.reason, tree.count) : error; }
      throw new NotRemoved("holds-files", tree.count);
    }
    const act = await this.#kept.whileKeeping(space, async (hashes) => {
      let kept: Map<string, string>;
      try { kept = await this.#kept.keep(space, files, tree, hashes); } catch (error) {
        if (!(error instanceof NotKept)) throw error;
        if (!forGood) throw new NotRemoved(error.reason, tree.count);
        await files.remove(at, { everything });
        this.#kept.write(space, workspaceId, by, [keptRow({ path: tree.isFolder ? `${at}/` : at, what: "removed", undoable: false })]);
        return null;
      }
      return this.#removeKept(space, workspaceId, files, at, tree, kept, by);
    });
    this.#manager.measureAfterWork(space, workspaceId);
    return { act };
  }
  /** Removes only what was kept, as it was then. */
  async #removeKept(space: UserSpace, workspaceId: string, files: WorkspaceFiles, path: string, tree: Tree, kept: Map<string, string>, by: By): Promise<string> {
    const rows = removedRows(tree, kept);
    try { await files.remove(path, { everything: true, expected: (at, stat) => isSame(tree.all.get(at), stat) }); } catch (error) {
      // It can have stopped halfway, at a file that somebody wrote just then or that the server may not remove. What is gone needs its rows.
      const gone: KeptRow[] = [];
      for (const row of rows) if (!(await files.stat(withoutSlash(row.path)).catch(() => true))) gone.push(row);
      if (!gone.length) throw error;
      this.#kept.write(space, workspaceId, by, gone);
      throw new UserError("conflict", `Not everything in ${path} could be deleted. Each file that is gone can be brought back from its history.`);
    }
    return this.#kept.write(space, workspaceId, by, rows);
  }
  /** For whoever is about to remove something in another way. Throws when it cannot be kept. */
  async keepBefore(space: UserSpace, workspaceId: string, path: string, by: By): Promise<void> {
    const at = inside(path);
    const files = this.#files(space, workspaceId, by);
    const tree = await treeAt(files, at);
    if (!tree) return;
    this.#checkTree(tree);
    await this.#kept.whileKeeping(space, async (hashes) => {
      try { this.#kept.write(space, workspaceId, by, removedRows(tree, await this.#kept.keep(space, files, tree, hashes))); }
      catch (error) { throw error instanceof NotKept ? new NotRemoved(error.reason, tree.count) : error; }
    });
  }

  /** For a change that a file tool of the model makes itself, in `work`. Its row carries the conversation that a helper works for. */
  async beforeChange<T>(space: UserSpace, { id, parentId, workspaceId }: StoredConversation, { path, what, base, to }: FileAction, work: (before: BeforeChange) => Promise<T>): Promise<T> {
    if (workspaceId === null || !path.startsWith("/workspace/")) return work({ undoable: false, why: "Only files in /workspace are kept for an undo.", done: () => {} });
    const by: By = { who: "assistant", conversationId: parentId ?? id };
    const at = inside(path);
    const files = this.#files(space, workspaceId, by);
    return this.#kept.whileKeeping(space, async (hashes) => {
      const tree = await treeAt(files, at);
      const { executable = false, kind } = tree?.files[0]?.stat ?? {};
      let why = "";
      // A move loses nothing, so nothing is stored for it.
      if (what !== "moved") try {
        if ((tree ? (await this.#kept.keep(space, files, tree, hashes)).get(at) ?? null : null) !== base) throw changedSince(at);
      } catch (error) {
        if (!(error instanceof NotKept)) throw error;
        if (what !== "removed") throw error.reason === "no-room" ? noRoom() : new FileError("EFBIG", `What ${path} holds cannot be kept for an undo. Nothing was changed.`);
        why = error.reason === "no-room" ? "There is no room to keep this for an undo." : "This is too large to undo.";
      }
      const row = { what, executable, undoable: !why, link: kind === "link" };
      return work({ undoable: !why, why, done: (after) => {
        this.#kept.write(space, workspaceId, by, to === undefined
          ? [keptRow({ ...row, path: at, before: why ? null : base, after })]
          : [keptRow({ ...row, path: at, before: base }), keptRow({ ...row, path: inside(to), after, from: at })]);
      } });
    });
  }

  /** Puts back what one action changed, if everything still is as the action left it. What is there now is kept in its turn, so an undo can be undone. Without `forGood` it fails with `NotRemoved` when that cannot be kept. */
  async undo(space: UserSpace, workspaceId: string, act: string, { forGood = false }: { forGood?: boolean } = {}): Promise<void> {
    if (!this.#manager.has(space, workspaceId)) throw notFound("workspace");
    const rows = this.#kept.rows(space, workspaceId, act);
    if (!rows.length) throw notFound("change");
    if (rows.some((row) => !row.undoable)) throw new UserError("conflict", "This was not kept, so it cannot be undone.");
    for (const row of rows) this.#checkName(workspaceId, withoutSlash(row.path), person);
    // The new name of what was moved as a whole is the shortest.
    const moved = rows.filter((row) => row.from !== null).sort((a, b) => a.path.length - b.path.length)[0];
    if (moved) {
      const wanted = new Map(rows.filter((row) => row.from !== null && !isFolderPath(row.path)).map((row) => [row.path, row.after]));
      try { await this.#move(space, workspaceId, withoutSlash(moved.path), withoutSlash(moved.from as string), person, wanted); } catch (error) { throw asUndo(error); }
      return;
    }
    await this.#kept.whileKeeping(space, (hashes) => this.#putBack(space, workspaceId, rows, hashes, forGood));
    this.#manager.measureAfterWork(space, workspaceId);
  }
  async #putBack(space: UserSpace, workspaceId: string, rows: readonly KeptRow[], hashes: Set<string>, forGood: boolean): Promise<void> {
    const files = this.#files(space, workspaceId, person);
    const open: KeptRow[] = [];
    for (const row of rows) {
      let hash: string | null;
      try {
        const state = await stateAt(files, withoutSlash(row.path));
        if (isFolderPath(row.path)) {
          if (state && state.stat.kind !== "folder") throw undoLoses();
          if ((state === null) === (row.what === "removed")) open.push(row);
          continue;
        }
        hash = state && state.hash;
        // The file became a folder, or the folder it was in a file, by what is undone here too. That goes first.
        if (hash === "" && state?.stat.kind === "folder" && row.after === null && rows.some(({ path, before }) => before === null && path.startsWith(`${row.path}/`))) hash = null;
      } catch (error) {
        const isBehindFile = error instanceof FileError && error.fileCode === "ENOTDIR" && row.after === null && rows.some(({ path, before }) => before === null && row.path.startsWith(`${path}/`));
        if (!isBehindFile) throw asUndo(error);
        hash = null;
      }
      if (hash === row.after) open.push(row);
      // An undo that was cut short has put some back already.
      else if (hash !== row.before) throw undoLoses();
    }
    if (!open.length) throw undoLoses();
    const done: KeptRow[] = [];
    // Files that go come first, because another may come back in the place of one or of its folder. Then files before the folders they are in.
    const rank = ({ path, before }: KeptRow) => (isFolderPath(path) ? 2 : before === null ? 0 : 1);
    const order = open.toSorted((a, b) => rank(a) - rank(b) || b.path.length - a.path.length);
    try {
      for (const row of order) {
        const back = isFolderPath(row.path) ? await this.#folderBack(files, row) : await this.#fileBack(space, files, row, hashes, forGood);
        if (back) done.push(back);
      }
    } catch (error) {
      if (!done.length) throw asUndo(error);
      throw new UserError("conflict", `Only ${done.length} of ${order.length} could be put back. Undo again to go on. ${error instanceof UserError ? error.message : ""}`.trim());
    } finally { if (done.length) this.#kept.write(space, workspaceId, person, done); }
  }
  async #folderBack(files: WorkspaceFiles, { path, what }: KeptRow): Promise<KeptRow | undefined> {
    if (what === "removed") { await files.makeFolder(withoutSlash(path)); return keptRow({ path, what: "made" }); }
    try { await files.remove(withoutSlash(path)); } catch (error) {
      // Somebody uses it by now.
      if (error instanceof FileError && error.fileCode === "ENOTEMPTY") return undefined;
      throw error;
    }
    return keptRow({ path, what: "removed" });
  }
  async #fileBack(space: UserSpace, files: WorkspaceFiles, row: KeptRow, hashes: Set<string>, forGood: boolean): Promise<KeptRow> {
    const { path, before, after, link } = row;
    const tree = after === null ? undefined : await treeAt(files, path);
    let undoable = true;
    if (tree) try { if ((await this.#kept.keep(space, files, tree, hashes)).get(path) !== after) throw undoLoses(); } catch (error) {
      if (!(error instanceof NotKept)) throw error;
      if (!forGood) throw new NotRemoved(error.reason, 1);
      undoable = false;
    }
    const now = tree?.files[0]?.stat;
    const done = { path, before: undoable ? after : null, after: before, executable: now?.executable ?? false, undoable, link };
    if (before === null) {
      await files.remove(path, { expected: (_, stat) => isSame(now, stat) });
      return keptRow({ ...done, what: "removed" });
    }
    const bytes = await this.#kept.read(space, before);
    if (!bytes) throw new DamagedContent();
    if (after === null) await this.#clearEmpty(files, path);
    const release = await this.#kept.room(space, bytes.length);
    try {
      if (link) {
        if (posix.dirname(path) !== ".") await files.makeFolder(posix.dirname(path));
        await files.link(path, bytes.toString());
      } else await files.writeBytes(path, bytes, { base: after, executable: row.executable });
    } finally { release(); }
    return keptRow({ ...done, what: after === null ? "made" : "changed" });
  }

  /** Removes a folder that holds nothing but empty folders, where a file comes back that was there before. */
  async #clearEmpty(files: WorkspaceFiles, path: string): Promise<void> {
    const at = await files.stat(path);
    if (at?.kind !== "folder") return;
    const tree = await treeAt(files, path);
    if (!tree?.whole || tree.files.length) throw undoLoses();
    await files.remove(path, { everything: true });
  }

  /**
   * Puts back what several actions changed together, as one action of the person. Each row says what a file was and what they left, and all still have
   * to be as they left them. Nothing is changed unless everything can go back.
   */
  async putBack(space: UserSpace, workspaceId: string, rows: readonly KeptRow[]): Promise<void> {
    for (const { path } of rows) this.#checkName(workspaceId, path, person);
    const [gone, come] = [rows.find((row) => row.after === null), rows.find((row) => row.before === null)];
    try {
      // Only moved: that needs no room, however large it is.
      if (rows.length === 2 && gone && come && gone.before === come.after) await this.#move(space, workspaceId, come.path, gone.path, person, new Map([[come.path, come.after]]));
      else await this.#kept.whileKeeping(space, async (hashes) => {
        const files = this.#files(space, workspaceId, person);
        for (const { path, after } of rows) if (((await stateAt(files, path))?.hash ?? null) !== after) throw undoLoses();
        // Files that changed places hold what the others were, so all are kept before the first is replaced.
        for (const { path } of rows) {
          const tree = await treeAt(files, path);
          if (tree) try { await this.#kept.keep(space, files, tree, hashes); } catch (error) { throw error instanceof NotKept ? new NotRemoved(error.reason, 1) : error; }
        }
        if ((await this.missing(space, rows.flatMap(({ before }) => before ?? []))).length) throw new UserError("conflict", "What this file held before is not kept any more, so it cannot be put back.");
        await this.#putBack(space, workspaceId, rows, hashes, false);
      });
    } catch (error) { throw asUndo(error); }
    this.#manager.measureAfterWork(space, workspaceId);
  }
  /**
   * For many changes at once that the server makes for the person, such as bringing back a copy. `work` names each one as soon as it is made, and together
   * they are one action, also when it fails halfway. What the rows name as `before` must be in the person's store already.
   */
  async together<T>(space: UserSpace, workspaceId: string, work: (done: (row: Pick<KeptRow, "path" | "what"> & Partial<KeptRow>) => void) => Promise<T>): Promise<T> {
    return this.#kept.whileKeeping(space, async (hashes) => {
      const rows: KeptRow[] = [];
      try { return await work((row) => { if (row.before) hashes.add(row.before); rows.push(keptRow(row)); }); } finally {
        if (rows.length) { this.#kept.write(space, workspaceId, person, rows); this.#manager.measureAfterWork(space, workspaceId); }
      }
    });
  }
  /** What the assistant changed in one conversation, its helpers included, oldest first. */
  ofConversation(space: UserSpace, workspaceId: string, conversationId: string): (KeptRow & { act: string })[] { return this.#kept.ofConversation(space, workspaceId, conversationId); }
  /** A content that was kept; undefined when it is not there any more. */
  read(space: UserSpace, hash: string): Promise<Buffer | undefined> { return this.#kept.read(space, hash); }
  /** Which of these contents are not there. */
  missing(space: UserSpace, hashes: readonly string[]): Promise<string[]> { return this.#kept.missing(space, hashes); }

  /** The paths that one action changed. */
  changedBy(space: UserSpace, workspaceId: string, act: string): string[] { return this.#kept.rows(space, workspaceId, act).map((row) => row.path); }
  /** Newest first, at most 100. */
  history(space: UserSpace, workspaceId: string, path: string): FileAct[] {
    if (!this.#manager.has(space, workspaceId)) throw notFound("workspace");
    return this.#kept.history(space, workspaceId, inside(path));
  }
  /** Paths the person changed after `since`, newest last. That of a folder ends in a slash. */
  byPerson(space: UserSpace, workspaceId: string, since: string): string[] {
    if (!this.#manager.has(space, workspaceId)) throw notFound("workspace");
    return this.#kept.byPerson(space, workspaceId, since);
  }
  lastOf(space: UserSpace, workspaceId: string, paths: readonly string[]): ReturnType<Kept["lastOf"]> { return this.#kept.lastOf(space, workspaceId, paths); }
  /** When the person last changed a file here. */
  lastByPerson(space: UserSpace, workspaceId: string): string | undefined { return this.#kept.lastByPerson(space, workspaceId); }
}

function removedRows(tree: Tree, kept: Map<string, string>): KeptRow[] {
  return [
    ...tree.files.map(({ path, stat }) => keptRow({ path, what: "removed", before: kept.get(path) as string, executable: stat.executable, link: stat.kind === "link" })),
    ...tree.empty.map((path) => keptRow({ path: `${path}/`, what: "removed" })),
  ];
}

const known = new WeakMap<UserSpaces, WorkFiles>();
export const setWorkFiles = ({ spaces }: Pick<Services, "spaces">, work: WorkFiles): void => { known.set(spaces, work); };
/** Those of this server, found by its `spaces`, because several servers can run in one process. */
export function workFiles({ spaces }: Pick<Services, "spaces">): WorkFiles {
  const work = known.get(spaces);
  if (!work) throw new Error("The feature for the files of a workspace is not there.");
  return work;
}

import { posix } from "node:path";
import type { FileChange } from "@newharness/protocol";
import { UserError } from "../errors.ts";
import { commitWork, savedAuthor } from "../pulls/commit.ts";
import type { Services } from "../server/services.ts";
import { inUse } from "../server/session-place.ts";
import { isText } from "../snapshots/differences.ts";
import { snapshotsOf } from "../snapshots/service.ts";
import type { UserSpace } from "../users/space.ts";
import { copyWork } from "../workspace/copy-work.ts";
import { FileError, openFiles } from "../workspace/files.ts";
import { type Changed, named } from "./gates.ts";
import type { Judge } from "./judge.ts";
import { packagesHash } from "./propose.ts";
import { checkingOrder, type FactoryStore, factoryStore, type StoredLine, type StoredOrder } from "./store.ts";

/** A copy that work is done in: its branch, and the saved state of its files at the base. */
export type Place = { workspaceId: string; branch: string; held: string };

/** Git, copies and files, as the line needs them. Each throws a `UserError` when it cannot be done now, which says nothing about the work. */
export interface Ground {
  /** Brings the line's workspace to the newest commit of its base branch. `waits`: why no order can begin there now. */
  base(space: UserSpace, line: StoredLine): Promise<{ commit: string } | { waits: string }>;
  /** A copy of the line's workspace as it is at the base of the order, on a branch of its own. */
  copy(space: UserSpace, order: StoredOrder): Promise<Place>;
  /** Ends what still runs in the conversations of the order's copy. */
  quiet(space: UserSpace, order: StoredOrder): Promise<void>;
  /** What differs from the saved state `held`, by content and not by what git says. `state`: in that saved state, and left out in the files now. */
  changed(space: UserSpace, workspaceId: string, held: string, state?: string): Promise<Changed>;
  /** Those of the changed files whose changes cannot be counted, and which are new or were text at the base. */
  uncounted(space: UserSpace, workspaceId: string, held: string, changed: Changed): Promise<string[]>;
  /** Puts the files of a copy back to a saved state. What git ignores stays as it is. */
  putBack(space: UserSpace, workspaceId: string, state: string): Promise<void>;
  /** What says which packages the workspace of the line has installed. */
  packages(space: UserSpace, order: StoredOrder): Promise<string>;
  /** Another copy of the line's workspace, brought to the base of the order on its branch. `made` hears of it at once, and whoever asked deletes it. `differs`: its files are not those that the order began with. */
  clean(space: UserSpace, order: StoredOrder, made: (workspaceId: string) => void): Promise<Place | "packages" | "differs">;
  /** Makes these of the changed files in a clean copy as they are in the state that was judged, never as they are now where they come from. `problem`: these changes can never be made there. */
  bring(space: UserSpace, workspaceId: string, changed: Changed, paths: readonly string[]): Promise<{ problem: string } | undefined>;
  /** The files of a clean copy that are not as these changes make them. */
  unlike(space: UserSpace, place: Pick<Place, "workspaceId" | "held">, changed: Changed): Promise<string[]>;
  /** Commits exactly these changes in a clean copy in which nothing has run, because whatever runs there can change what git says and commits. `seen`: the saved state of its files then. */
  commit(space: UserSpace, order: StoredOrder, place: Pick<Place, "workspaceId" | "held">, changed: Changed, message: string): Promise<{ commit: string; seen: string } | { problem: string }>;
  /**
   * Deletes a copy only when its files are as `seen`; null: whatever they are. With a `commit` that has to be its newest one, too. Its conversations go
   * on in the line's workspace. `kept`: it stays, because somebody changed it. Throws while somebody works there.
   */
  drop(space: UserSpace, workspaceId: string, seen: string | null, commit?: string | null): Promise<{ kept: boolean }>;
}

export const trustAgain = "The workspace needs your trust again, because its instructions changed.";
/** Said of a line's workspace. It passes by itself, for example once a brief is written. */
export const atWork = "An agent or a command works in the workspace.";

/** What can pass by itself, such as a full disk. Everything else that the files answer comes from the change. */
const passing: readonly string[] = ["ENOSPC", "EBUSY", "ECHANGED", "EROFS"];
export const comesFromChange = (error: unknown): error is FileError => error instanceof FileError && !passing.includes(error.fileCode);

export function groundOf(services: Services, judge: Judge, kept: FactoryStore = factoryStore(services)): Ground {
  const { workspaceManager: manager, disk } = services;
  const statesOf = (space: UserSpace, id: string) => snapshotsOf(services).of(space).of(id, manager.folder(space, id));
  const take = async (space: UserSpace, id: string, also: readonly string[] = []): Promise<string> => {
    const reserved: (() => void)[] = [];
    try {
      const taken = await statesOf(space, id).take({ also, room: async (bytes) => { reserved.push(await disk.ensureRoom(space.id, bytes)); } });
      if ("missed" in taken) throw new UserError("unavailable", `The files could not be compared. ${taken.reason}`);
      return taken.snapshot;
    } finally { for (const free of reserved) free(); }
  };
  /** Every file that differs in one of two copies, against what each began with, but not in the same way in the other. */
  const unlikeIn = async (space: UserSpace, id: string, one: Changed, other: Changed): Promise<string[]> => {
    const states = statesOf(space, id), entryIn = async ({ state }: Changed, path: string) => { const { kind, hash } = (await states.entryOf(state, path)) ?? {}; return `${kind} ${hash}`; };
    const [here, there] = [one, other].map(({ files }) => new Set(files.map(({ path }) => path))) as [Set<string>, Set<string>], wrong: string[] = [];
    for (const path of new Set([...here, ...there])) if (!here.has(path) || !there.has(path) || await entryIn(one, path) !== await entryIn(other, path)) wrong.push(path);
    return wrong.toSorted();
  };
  const changed: Ground["changed"] = async (space, workspaceId, held, given) => {
    const states = statesOf(space, workspaceId);
    let state = given ?? await take(space, workspaceId), files: FileChange[] = await states.changes(held, state);
    // One that is only ignored since then is still there, and has not gone.
    const gone = files.filter(({ status }) => status === "deleted").map(({ path }) => path);
    if (gone.length && given === undefined) {
      state = await take(space, workspaceId, gone);
      files = await states.changes(held, state);
    }
    const links: string[] = [];
    // One that was a link cannot be written over where it still is one.
    for (const { path } of files) for (const each of [held, state]) if (!links.includes(path) && (await states.entryOf(each, path))?.kind === "link") links.push(path);
    return { state, files, links };
  };
  const packages: Ground["packages"] = (space, { lineId }) => packagesHash(services, space, kept.line(space, lineId).workspaceId);
  const needAuthor = (space: UserSpace) => {
    const author = savedAuthor(space);
    if (!author) throw new UserError("conflict", "Enter your name and address for commits first.");
    return author;
  };
  const checking = <T>(space: UserSpace, id: string, work: () => Promise<T>): Promise<T> => manager.alone(id, checkingOrder, () => inUse(services, space, id), work);

  const ground: Ground = {
    base: async (space, { workspaceId, base, on, packages }) => {
      if (!on) return { waits: "This line is switched off." };
      const may = judge.offered(space, workspaceId), doing = manager.doing(workspaceId);
      if (!may.ok) return { waits: may.reason };
      if (doing) return { waits: `The workspace is busy: ${doing}.` };
      if (inUse(services, space, workspaceId)) return { waits: atWork };
      if (manager.branch(space, workspaceId) !== base) return { waits: `The workspace is not on its base branch ${base}.` };
      const git = manager.git(space, workspaceId);
      if ((await git.status()).length) return { waits: "The workspace has changes that are not committed." };
      // Git took a moment, and the pull itself refuses only a busy workspace. It only ever goes forward.
      if (inUse(services, space, workspaceId)) return { waits: atWork };
      try { await manager.gitAction(space, workspaceId, "pull"); } catch (error) {
        if (error instanceof UserError) return { waits: error.message };
        throw error;
      }
      const state = await git.state(), commit = await git.commitOf("HEAD");
      if (!state || commit === undefined) throw new UserError("unavailable", "Git could not read the workspace.");
      if (state.ahead > 0) return { waits: "The workspace has commits that its git host does not have." };
      if (!manager.trusted(space, workspaceId)) return { waits: trustAgain };
      if (await packagesHash(services, space, workspaceId) !== packages) return { waits: "The packages changed. Install them and try the checks again." };
      return { commit };
    },

    copy: async (space, { id, lineId, base }) => {
      const { copies } = copyWork(services);
      const { id: workspaceId } = await copies.make(space, kept.line(space, lineId).workspaceId, null, id);
      try {
        const held = copies.held(space, workspaceId), branch = manager.branch(space, workspaceId), git = manager.git(space, workspaceId);
        // A copy that got no branch of its own is there all the same, and somebody can have changed the workspace since the base was looked at.
        const isAtBase = branch !== null && branch === manager.copyInfo(space, workspaceId)?.branch && await git.commitOf("HEAD") === base && !(await git.status()).length;
        if (!held || !isAtBase) throw new UserError("unavailable", "The copy of the workspace is not as its base branch is.");
        return { workspaceId, branch, held };
      } catch (error) {
        copyWork(services).drop(space, workspaceId);
        throw error;
      }
    },

    quiet: async (space, { workspaceId }) => {
      if (workspaceId === null) return;
      const there = [...space.conversations.all(), ...space.incognitoConversations()].filter((each) => each.workspaceId === workspaceId);
      for (const { id } of there) await services.workspaces.close(id);
    },

    changed, packages,

    uncounted: async (space, workspaceId, held, { files }) => {
      const saved = snapshotsOf(services).of(space), states = statesOf(space, workspaceId), found: string[] = [];
      for (const { path, status, binary } of files) {
        if (!binary || status === "deleted") continue;
        const before = await states.entryOf(held, path), bytes = before && before.kind !== "folder" ? await saved.read(before.hash) : undefined;
        if (!bytes || isText(bytes)) found.push(path);
      }
      return found;
    },

    putBack: async (space, workspaceId, state) => {
      const { failed } = await statesOf(space, workspaceId).restore(state);
      if (failed.length) throw new UserError("unavailable", `The copy could not be put back as it was: ${named(failed)}.`);
    },

    clean: async (space, order, made) => {
      const { id, lineId, base, branch, held } = order;
      if (base === null || branch === null || held === null) throw new Error(`Work order ${id} has no base.`);
      // Said before everything runs, and not after it.
      needAuthor(space);
      if (await packages(space, order) !== order.packages) return "packages";
      const { copies } = copyWork(services), { id: workspaceId } = await copies.make(space, kept.line(space, lineId).workspaceId, null, id);
      made(workspaceId);
      const git = manager.git(space, workspaceId);
      await checking(space, workspaceId, async () => {
        // The line's workspace can be further by now.
        await git.switchTo(branch, true, { commit: base, known: null });
        if ((await git.status()).length) throw new UserError("conflict", "The workspace has changes that are not committed.");
      });
      manager.noteBranch(space, workspaceId, branch);
      const state = await take(space, workspaceId);
      copies.hold(space, workspaceId, state);
      // The names of both states can differ for empty folders alone.
      const isSame = !(await statesOf(space, workspaceId).changes(held, state)).length && manager.branch(space, workspaceId) === branch && await git.commitOf("HEAD") === base;
      return isSame ? { workspaceId, branch, held: state } : "differs";
    },

    bring: async (space, workspaceId, { state, files }, paths) => {
      const saved = snapshotsOf(services).of(space), states = statesOf(space, workspaceId);
      const write = async () => {
        // `filesFor` would wait until nobody is alone here any more.
        const into = openFiles(manager.rootFor(space, workspaceId).host, { caller: "copy" }), wanted = files.filter(({ path }) => paths.includes(path));
        // What is gone goes first, because a folder can stand where a file was.
        for (const { path } of wanted.filter(({ status }) => status === "deleted")) {
          await into.remove(path);
          // As git does, with every folder that is empty now.
          for (let folder = posix.dirname(path); folder !== "." && !(await into.list(folder)).length; folder = posix.dirname(folder)) await into.remove(folder);
        }
        for (const { path } of wanted.filter(({ status }) => status !== "deleted")) {
          const entry = await states.entryOf(state, path), bytes = entry && (entry.kind === "file" || entry.kind === "run") ? await saved.read(entry.hash) : undefined;
          if (!entry || !bytes) throw new UserError("unavailable", `${named([path])} could not be read as it was judged.`);
          await into.writeBytes(path, bytes, { executable: entry.kind === "run" });
        }
      };
      try { await checking(space, workspaceId, write); return undefined; } catch (error) {
        if (comesFromChange(error)) return { problem: `The changes cannot be made there. ${error.message}` };
        throw error;
      }
    },

    unlike: async (space, { workspaceId, held }, brought) => unlikeIn(space, workspaceId, brought, await changed(space, workspaceId, held)),

    commit: async (space, { base, branch }, place, brought, message) => {
      const { workspaceId, held } = place, git = manager.git(space, workspaceId), author = needAuthor(space), paths = brought.files.map(({ path }) => path).toSorted();
      const isList = (list: readonly { path: string }[]) => list.map(({ path }) => path).toSorted().join("\0") === paths.join("\0");
      // Nothing has run here, so it can only be a person or an agent of theirs.
      const needUnchanged = (wrong: readonly string[]) => { if (wrong.length) throw new UserError("conflict", `Somebody changed files in the clean copy: ${named(wrong)}.`); };
      needUnchanged(await ground.unlike(space, place, brought));
      const other = { problem: "Git does not see the changes as they were judged." };
      if (manager.branch(space, workspaceId) !== branch || await git.commitOf("HEAD") !== base || !isList(await git.status())) return other;
      const { commit } = await commitWork(services, space, workspaceId, { message, paths, author });
      if (await git.commitOf("HEAD") !== commit || await git.commitOf(`${commit}^`) !== base || !isList(await git.diff(base, commit)) || (await git.status()).length) return other;
      // Nobody changed anything between the look and the commit.
      const after = await changed(space, workspaceId, held);
      needUnchanged(await unlikeIn(space, workspaceId, brought, after));
      return { commit, seen: after.state };
    },

    drop: async (space, workspaceId, seen, commit = null) => {
      if (!manager.has(space, workspaceId)) return { kept: false };
      const isFree = () => !inUse(services, space, workspaceId);
      const needFree = () => { if (!isFree() || manager.doing(workspaceId)) throw new UserError("conflict", "Somebody works in the copy."); };
      const isChanged = async () => (commit !== null && await manager.git(space, workspaceId).commitOf("HEAD") !== commit) || (seen !== null && (await changed(space, workspaceId, seen)).files.length > 0);
      needFree();
      // Looked at first, because what is open there is closed before the copy goes.
      if (await isChanged()) return { kept: true };
      needFree();
      let kept = false;
      // And once more when nobody can save a file there any more.
      const isGone = await copyWork(services).remove(space, workspaceId, async () => { kept = isFree() && await isChanged(); return !kept && isFree(); });
      if (!isGone && !kept) throw new UserError("conflict", "Somebody works in the copy.");
      return { kept };
    },
  };
  return ground;
}

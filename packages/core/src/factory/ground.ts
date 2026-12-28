import type { FileChange } from "@newharness/protocol";
import { UserError } from "../errors.ts";
import type { Services } from "../server/services.ts";
import { inUse } from "../server/session-place.ts";
import { snapshotsOf } from "../snapshots/service.ts";
import type { UserSpace } from "../users/space.ts";
import { copyWork } from "../workspace/copy-work.ts";
import { type Changed, named } from "./gates.ts";
import type { Judge } from "./judge.ts";
import { packagesHash } from "./propose.ts";
import { type FactoryStore, factoryStore, type StoredLine, type StoredOrder } from "./store.ts";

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
  /** What differs from the saved state `held`, by content and not by what git says. */
  changed(space: UserSpace, workspaceId: string, held: string): Promise<Changed>;
  /** Puts the files of a copy back to a saved state. What git ignores stays as it is. */
  putBack(space: UserSpace, workspaceId: string, state: string): Promise<void>;
  clean(space: UserSpace, order: StoredOrder, changed: Changed): Promise<Place>;
  commit(space: UserSpace, workspaceId: string, held: string, changed: Changed, message: string): Promise<{ commit: string } | { problem: string }>;
  /** Only when its files are as `seen`; null: whatever they are. Its conversations go on in the line's workspace. */
  drop(space: UserSpace, workspaceId: string, seen: string | null): Promise<{ kept: boolean }>;
}

export const trustAgain = "The workspace needs your trust again, because its instructions changed.";
/** Said of a line's workspace. It passes by itself, for example once a brief is written. */
export const atWork = "An agent or a command works in the workspace.";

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
  const later = async (): Promise<never> => { throw new UserError("unavailable", "This step is not there yet."); };

  return {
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

    changed: async (space, workspaceId, held) => {
      const states = statesOf(space, workspaceId);
      let state = await take(space, workspaceId), files: FileChange[] = await states.changes(held, state);
      // One that is only ignored since then is still there, and has not gone.
      const gone = files.filter(({ status }) => status === "deleted").map(({ path }) => path);
      if (gone.length) {
        state = await take(space, workspaceId, gone);
        files = await states.changes(held, state);
      }
      const links: string[] = [];
      for (const { path, status } of files) if (status !== "deleted" && (await states.entryOf(state, path))?.kind === "link") links.push(path);
      return { state, files, links };
    },

    putBack: async (space, workspaceId, state) => {
      const { failed } = await statesOf(space, workspaceId).restore(state);
      if (failed.length) throw new UserError("unavailable", `The copy could not be put back as it was: ${named(failed)}.`);
    },

    clean: later, commit: later, drop: later,
  };
}

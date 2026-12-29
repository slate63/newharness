import { randomInt } from "node:crypto";
import { lstatSync } from "node:fs";
import { join } from "node:path";
import type { ConversationEvent, Workspace } from "@newharness/protocol";
import type { StoredConversation } from "../conversation/store.ts";
import { UserError } from "../errors.ts";
import type { Services } from "../server/services.ts";
import { folderBytes } from "../server/upkeep.ts";
import { snapshotsOf } from "../snapshots/service.ts";
import type { UserSpace, UserSpaces } from "../users/space.ts";
import { isRepository } from "./git/checks.ts";

/** So many copies one workspace can have. A copy of a copy counts for the first original. */
const mostCopies = 5;
/** The label of the notice that tells a model where it works. */
const label = "copy";
const halfMade = "The copy may hold half-made changes.";
/** Why the state of a copy's files at the moment it was made is kept. */
const whyKept = (id: string): string => `copy:${id}`;
const inOriginal = "You work in the workspace itself again";
/** A name for the branch of a copy that nobody has yet. */
export function branchFor(title: string): string {
  const name = title.normalize("NFKD").toLowerCase().replace(/[^a-z\d]+/g, "-").slice(0, 41).replace(/^-/, "").slice(0, 40).replace(/-$/, "");
  return `work/${name || "copy"}-${randomInt(36 ** 4).toString(36).padStart(4, "0")}`;
}

/**
 * Copies of a workspace: each a workspace of its own with all the files, so that several agents can work on one repository without disturbing each other.
 * Hosts, rules for commands, the sign-in for git and what was agreed to about instruction files stay those of the original.
 */
export class Copies {
  readonly #s: Services;
  /** Copies that are being made now, by the original they count for. */
  readonly #making = new Map<string, number>();
  readonly #atWork: (space: UserSpace, workspaceId: string, except?: string) => boolean;
  /** `atWork`: whether an agent or a command works in a workspace now, apart from the conversation `except`. */
  constructor(services: Services, atWork: (space: UserSpace, workspaceId: string, except?: string) => boolean) { this.#s = services; this.#atWork = atWork; }

  /** The workspace whose hosts, rules and sign-in count for this one: the original of a copy, or the workspace itself. */
  rootOf(space: UserSpace, id: string): string { return this.#s.workspaceManager.rootOf(space, id); }
  /** The ids of the copies that the original of this workspace has, the oldest first. */
  copiesOf(space: UserSpace, id: string): string[] { return this.#s.workspaceManager.copiesOf(space, id); }
  /** The snapshot of a copy's files as they were when it was made, kept as long as the copy is there. Undefined for what is no copy. */
  held(space: UserSpace, id: string): string | undefined { return snapshotsOf(this.#s).pinned(space, id, whyKept(id))[0]; }

  /** Takes another state for the one that the copy began with: what changes from then on is what can be brought back. */
  hold(space: UserSpace, id: string, snapshot: string): void {
    const snapshots = snapshotsOf(this.#s);
    space.db.transaction(() => { snapshots.unpin(space, id, whyKept(id)); snapshots.pin(space, id, whyKept(id), snapshot); });
  }

  /** How many more copies the original of this workspace can have. Those that are being made count as there. */
  free(space: UserSpace, id: string): number {
    const root = this.rootOf(space, id);
    return Math.max(0, mostCopies - this.copiesOf(space, root).length - (this.#making.get(root) ?? 0));
  }

  /** Throws when no copy can be made of this workspace, before anything is made or saved for it. `incognito`: it is for such a conversation. */
  refuse(space: UserSpace, workspaceId: string, incognito = false): void {
    const manager = this.#s.workspaceManager;
    // Before anything else. It also fails for a workspace that is not this person's.
    const refusal = manager.copyRefusal(space, workspaceId);
    if (refusal) throw new UserError("refused", refusal);
    // What such a conversation made goes when it is closed, and a copy would stay.
    if (incognito) throw new UserError("invalid", "An incognito conversation cannot have a copy of a workspace.");
    const root = manager.rootOf(space, workspaceId);
    if (!this.free(space, root)) {
      throw new UserError("refused", `There are ${mostCopies} copies of ${manager.name(space, root)}. Bring one back or delete it first.`);
    }
    if (lstatSync(join(manager.folder(space, workspaceId), ".git"), { throwIfNoEntry: false })?.isFile()) throw new UserError("invalid", "This folder is a linked git worktree. Add the main repository instead.");
  }

  /**
   * Makes a copy with everything the workspace holds, also what git ignores and installed packages. `conversationId` is the conversation it is for,
   * and `madeFor` the thing of a feature, which clears it away.
   * Agents in the original go on meanwhile. When the state of the copied files cannot be kept, there is no copy, because nothing could be brought back safely.
   */
  async make(space: UserSpace, workspaceId: string, conversationId: string | null, madeFor?: string): Promise<Workspace> {
    const { workspaceManager: manager, disk } = this.#s;
    this.refuse(space, workspaceId, conversationId !== null && space.conversation(conversationId).incognito);
    const root = manager.rootOf(space, workspaceId);
    const from = manager.folder(space, workspaceId);
    const busy = () => { const doing = manager.doing(workspaceId); if (doing) throw new UserError("conflict", `This workspace is busy: ${doing}.`); };
    busy();

    this.#making.set(root, (this.#making.get(root) ?? 0) + 1);
    let release = () => {};
    try {
      // The server acts on the original here, so what the person has in use there counts as agreed to, for the copy as well.
      await manager.noteInUse(space, workspaceId);
      release = await disk.ensureRoom(space.id, (await folderBytes(from)).bytes, 60_000);
      busy();
      const notes = this.#atWork(space, workspaceId, conversationId ?? undefined) ? [halfMade] : [];
      let snapshot = "";
      const id = await manager.copy(space, workspaceId, {
        conversationId, notes, madeFor,
        filled: async (copyId, folder) => {
          const held: (() => void)[] = [];
          try {
            const taken = await snapshotsOf(this.#s).of(space).of(copyId, folder).take({ room: async (bytes) => { held.push(await disk.ensureRoom(space.id, bytes, 60_000)); } });
            if ("missed" in taken) throw new UserError("unavailable", `The copied files could not be saved as they are, so no copy was made. ${taken.reason}`);
            snapshot = taken.snapshot;
          } finally { for (const free of held) free(); }
        },
        // A clone, a pull or a switch of the branch that began meanwhile leaves half of each.
        last: busy,
      });
      snapshotsOf(this.#s).pin(space, id, whyKept(id), snapshot);
      await manager.measure(space, id);
      await this.#ownBranch(space, id, (conversationId !== null && space.has(conversationId) && space.conversation(conversationId).title) || manager.name(space, root));
      return await manager.describe(space, id);
    } finally {
      release();
      const left = (this.#making.get(root) ?? 1) - 1;
      if (left > 0) this.#making.set(root, left); else this.#making.delete(root);
    }
  }

  /** Work in a copy begins on a branch of its own, where git works. Without one it goes on where the original stands. */
  async #ownBranch(space: UserSpace, id: string, title: string): Promise<void> {
    const manager = this.#s.workspaceManager;
    if (!manager.hasGit || !isRepository(manager.folder(space, id))) return;
    const name = branchFor(title);
    try {
      await manager.switchBranch(space, id, name, true, () => undefined);
      manager.noteBranch(space, id, name);
    } catch (error) { this.#s.config.log(`The branch of copy ${id}: ${error instanceof Error ? error.message : String(error)}`); }
  }

  /** Where the rules for commands of a workspace are kept: with the original of a copy. A workspace that is gone names itself. */
  rulesPlace(space: UserSpace, workspaceId: string | null): string | null {
    const manager = this.#s.workspaceManager;
    return workspaceId !== null && manager.has(space, workspaceId) ? manager.rootOf(space, workspaceId) : workspaceId;
  }

  /** Tells the model once in a conversation that it works in a copy. A helper works where its conversation does, and is not told. */
  tell(space: UserSpace, { id, kind, workspaceId, parentId }: StoredConversation, append: (notice: { label: string; text: string }) => unknown): void {
    const manager = this.#s.workspaceManager;
    if (kind !== "agent" || !workspaceId || parentId || !manager.has(space, workspaceId)) return;
    const root = manager.rootOf(space, workspaceId);
    const told = space.storeFor(id).path(id).findLast((event): event is Extract<ConversationEvent, { kind: "notice" }> => event.kind === "notice" && event.body.label === label && event.body.text.startsWith("You work in"));
    const isHome = told === undefined || told.body.text.startsWith(inOriginal);
    if (root === workspaceId) {
      // Its copy had nothing more to bring back and is gone.
      if (!isHome) append({ label, text: `${inOriginal}, not in a copy. Its files may be different: read them again before you rely on them.` });
      return;
    }
    if (!isHome) return;
    // A name can hold anything, also a new line or a quote that would end the sentence early.
    const name = manager.name(space, root).replace(/[\p{Cc}\u2028\u2029"]/gu, " ");
    append({ label, text: `You work in a copy of the workspace "${name}". Nothing here reaches it until the user brings it back.` });
  }
}

const known = new WeakMap<UserSpaces, Copies>();
export function provideCopies({ spaces }: Pick<Services, "spaces">, copies: Copies): void { known.set(spaces, copies); }
/** The copies of this server, found by its `spaces`, because several servers can run in one process. */
export function workspaceCopies({ spaces }: Pick<Services, "spaces">): Copies {
  const copies = known.get(spaces);
  if (!copies) throw new Error("This server makes no copies of workspaces.");
  return copies;
}
/** Where the rules for commands of a workspace are kept. On a server without copies every workspace names itself. */
export function rulesPlace({ spaces }: Pick<Services, "spaces">, space: UserSpace, workspaceId: string | null): string | null {
  const copies = known.get(spaces);
  return copies ? copies.rulesPlace(space, workspaceId) : workspaceId;
}

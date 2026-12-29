import type { StoredConversation } from "../conversation/store.ts";
import { UserError } from "../errors.ts";
import { savedAuthor } from "../pulls/commit.ts";
import type { Services } from "../server/services.ts";
import { inUse } from "../server/session-place.ts";
import { deleteWorkspace } from "../server/workspace-handlers.ts";
import type { UserSpace, UserSpaces } from "../users/space.ts";
import type { BringBack } from "./bring-back.ts";
import { branchFor, type Copies } from "./copies.ts";
import { isRepository } from "./git/checks.ts";

/** A copy with nothing to bring back goes when nobody used it for so long. */
const unusedMs = 7 * 86_400_000;
const notBroughtBack = "Its copy has changes you have not brought back.";
/** The copy a run of a start works in, or why it does not run now. */
export type StartCopy = { workspaceId: string } | { skipped: string };

/** Copies for work that has one of its own: they are made before the work begins, taken over as a branch, and cleared away. */
export class CopyWork {
  readonly #s: Services;
  readonly copies: Copies;
  readonly #back: BringBack;
  /** Copies that are being made for a conversation, by its id. */
  readonly #making = new Map<string, Promise<void>>();
  constructor(services: Services, copies: Copies, back: BringBack) { this.#s = services; this.copies = copies; this.#back = back; }

  /**
   * Makes the copy that a new conversation wants. It begins at once, and the first message waits for it. A conversation keeps that it wants one until
   * it has it, so what a restart cut short is made when the work goes on.
   */
  begin(space: UserSpace, conversationId: string): void {
    space.conversations.update(conversationId, { ownCopy: true });
    // Whoever waits for it is told why there is none.
    this.#make(space, conversationId).catch(() => undefined);
  }
  /** Before anything reads the files of a conversation: waits until it has its copy, or until it is stopped. */
  async ready(space: UserSpace, { id, ownCopy }: StoredConversation, signal: AbortSignal): Promise<void> {
    if (!ownCopy || signal.aborted) return;
    const stopped = Promise.withResolvers<void>();
    const stop = () => stopped.resolve();
    signal.addEventListener("abort", stop, { once: true });
    try { await Promise.race([this.#make(space, id), stopped.promise]); } finally { signal.removeEventListener("abort", stop); }
  }
  #make(space: UserSpace, id: string): Promise<void> {
    const known = this.#making.get(id);
    if (known) return known;
    const work = this.#makeNow(space, id).finally(() => this.#making.delete(id));
    this.#making.set(id, work);
    return work;
  }
  async #makeNow(space: UserSpace, id: string): Promise<void> {
    const { workspaceId, ownCopy } = space.conversation(id);
    if (!ownCopy || !workspaceId) return;
    const manager = this.#s.workspaceManager;
    if (!manager.has(space, workspaceId)) throw new UserError("not-found", "Its workspace was deleted.");
    // Made just before the server stopped.
    const copy = this.copies.copiesOf(space, workspaceId).find((each) => manager.copyInfo(space, each)?.conversationId === id) ?? (await this.copies.make(space, workspaceId, id)).id;
    if (!space.has(id)) { await deleteWorkspace(this.#s, space, copy); return; }
    // Whatever was opened of the original for this conversation is closed.
    await this.#s.workspaces.close(id);
    space.conversations.update(id, { workspaceId: copy, ownCopy: undefined });
    this.#s.engine.announce(space, id);
    const job = this.#s.jobs.forConversation(space, id);
    if (job) this.#s.bus.toUser(space.id, { type: "job.changed", job });
  }

  /** Commits everything in the copy under the person's name, and gives the original the branch. It is not switched to. */
  async branch(space: UserSpace, id: string, stamp: string): Promise<{ files: number; branch: string }> {
    const manager = this.#s.workspaceManager;
    const author = savedAuthor(space);
    if (!author) throw new UserError("invalid", "Enter your name and address for commits first.");
    const root = manager.rootOf(space, id);
    if (!manager.hasGit || ![id, root].every((each) => isRepository(manager.folder(space, each)))) throw new UserError("unavailable", "This workspace has no git repository, so there are no branches.");
    return this.#back.asBranch(space, id, stamp, async (files) => {
      const git = manager.git(space, id), original = manager.git(space, root);
      const doing = manager.doing(root);
      if (doing) throw new UserError("conflict", `This workspace is busy: ${doing}.`);
      const taken = new Set((await original.branches()).map(({ name }) => name));
      let name = manager.branch(space, id);
      // The branch the copy began on is the original's too, and one that was taken over before is there already.
      if (name === null || taken.has(name)) {
        name = branchFor(manager.name(space, root));
        await git.switchTo(name, true);
        manager.noteBranch(space, id, name);
      }
      const paths = (await git.status()).map(({ path }) => path);
      if (paths.length) await git.commit({ message: `Work in a copy of ${manager.name(space, root).replace(/\p{C}/gu, " ")}`, author, paths });
      await original.takeBranch({ folder: manager.folder(space, id) }, name);
      this.#s.bus.toUser(space.id, { type: "workspaces.changed" });
      return { files, branch: name };
    });
  }

  /** The copy of a start, with the newest files of its workspace. It keeps one for all its runs. */
  async forStart(space: UserSpace, workspaceId: string, kept: string | undefined): Promise<StartCopy> {
    const manager = this.#s.workspaceManager;
    const root = manager.rootOf(space, workspaceId);
    if (kept === undefined || !manager.has(space, kept) || kept === root || manager.rootOf(space, kept) !== root) return { workspaceId: (await this.copies.make(space, workspaceId, null)).id };
    if (await this.#back.count(space, kept)) return { skipped: notBroughtBack };
    await this.#back.refresh(space, kept);
    manager.touch(space, kept);
    return { workspaceId: kept };
  }

  /** Copies that nobody used for a week and that have nothing to bring back. */
  async clean(space: UserSpace, now = Date.now()): Promise<void> {
    const manager = this.#s.workspaceManager;
    for (const id of manager.allCopies(space)) {
      if (now - manager.lastUsed(space, id) >= unusedMs) await this.#clear(space, id);
    }
  }
  /** A conversation was deleted, and with it the copy that was made for it, if nothing in it would be lost. */
  leave(space: UserSpace, conversationId: string): void {
    const manager = this.#s.workspaceManager;
    const its = manager.allCopies(space).filter((id) => manager.copyInfo(space, id)?.conversationId === conversationId);
    void (async () => {
      for (const id of its) {
        await Promise.resolve();
        if (manager.has(space, id) && !this.#usersOf(space, id).length) await this.#clear(space, id);
      }
    })();
  }
  /** Whoever a copy was made for does not need it any more. It stays while it has something to bring back or somebody works in it. */
  drop(space: UserSpace, id: string): void { if (this.#s.workspaceManager.has(space, id)) void this.#clear(space, id); }
  /** Deletes a copy if `mayGo` says so, which is asked once nobody can save a file there any more. Its conversations go on in the original. Returns whether it is gone. */
  async remove(space: UserSpace, id: string, mayGo: () => Promise<boolean>): Promise<boolean> {
    const root = this.#s.workspaceManager.rootOf(space, id), users = this.#usersOf(space, id);
    if (!await deleteWorkspace(this.#s, space, id, mayGo)) return false;
    for (const { id: conversation } of users) if (space.has(conversation)) { space.storeFor(conversation).update(conversation, { workspaceId: root }); this.#s.engine.announce(space, conversation); }
    return true;
  }
  #usersOf(space: UserSpace, id: string): StoredConversation[] { return [...space.conversations.all(), ...space.incognitoConversations()].filter(({ workspaceId }) => workspaceId === id); }
  async #clear(space: UserSpace, id: string): Promise<void> {
    const manager = this.#s.workspaceManager;
    try {
      const isFree = () => manager.has(space, id) && !inUse(this.#s, space, id) && !manager.doing(id);
      if (!isFree() || await this.#back.count(space, id) || !isFree()) return;
      const isUnused = () => !inUse(this.#s, space, id);
      await this.remove(space, id, async () => isUnused() && !await this.#back.count(space, id) && isUnused());
    } catch (error) { this.#s.config.log(`Copy ${id}: ${error instanceof Error ? error.message : String(error)}`); }
    this.#s.bus.toUser(space.id, { type: "workspaces.changed" });
  }
}

const known = new WeakMap<UserSpaces, CopyWork>();
export function provideCopyWork({ spaces }: Pick<Services, "spaces">, work: CopyWork): void { known.set(spaces, work); }
/** That of this server, found by its `spaces`, because several servers can run in one process. */
export function copyWork({ spaces }: Pick<Services, "spaces">): CopyWork {
  const work = known.get(spaces);
  if (!work) throw new Error("This server makes no copies of workspaces.");
  return work;
}

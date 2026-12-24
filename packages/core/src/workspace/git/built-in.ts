import type { FileChange } from "@newharness/protocol";
import { type GitJob, type GitResult, gitSays } from "@newharness/protocol/engine";
import { UserError } from "../../errors.ts";
import type { Root } from "../workspace.ts";
import { isCommitName, isRepository, needBranchName, needCommittable, needRepository } from "./checks.ts";
import { type GitCommit, type GitFile, type GitPlace, type GitState, type GitWork, isBranchName } from "./git-work.ts";

/** Does one job in a process of its own, which can only ask for files below `root`. */
export type GitRunner = <Job extends GitJob>(place: { userId: string; root: Root }, job: Job, signal?: AbortSignal) => Promise<GitResult<Job["do"]>>;
export type BuiltInGitServices = {
  run: GitRunner;
  /** The folder. It is asked each time, and throws when git may not write there, or when the folder may no longer be used. */
  root: (writable: boolean) => Root;
};
const needsSandbox = () => new UserError("unavailable", "This needs the command sandbox, which is not available here.");

/** The server's own git where there is no command sandbox. It says and does the same as the git program, but starts none, nor a hook. */
export class BuiltInGit implements GitWork {
  readonly #place: GitPlace;
  readonly #s: BuiltInGitServices;
  constructor(place: GitPlace, services: BuiltInGitServices) { this.#place = place; this.#s = services; }

  #run<Job extends GitJob>(job: Job, writable = false): Promise<GitResult<Job["do"]>> { return this.#s.run({ userId: this.#place.userId, root: { ...this.#s.root(writable), writable } }, job); }

  async clone(): Promise<never> { throw needsSandbox(); }
  async remote(): Promise<never> { throw needsSandbox(); }
  async fetchRef(): Promise<never> { throw needsSandbox(); }

  async state(): Promise<GitState | null> {
    if (!isRepository(this.#place.folder)) return null;
    try { return await this.#run({ do: "state", hosted: this.#place.origin !== null }); }
    catch (error) { if (error instanceof UserError) return null; throw error; }
  }
  async branches(): Promise<{ name: string; local: boolean }[]> {
    needRepository(this.#place.folder);
    return (await this.#run({ do: "branches" })).filter(({ name }) => isBranchName(name));
  }
  async switchTo(name: string, make: boolean, from?: { commit: string; known: string | null }): Promise<void> {
    needRepository(this.#place.folder);
    needBranchName(name, make || from !== undefined);
    if (from && !/^[0-9a-f]{40}$/.test(from.commit)) throw new UserError("not-found", gitSays.notFetched);
    await this.#place.minding(() => this.#run({ do: "switchTo", name, make, ...(from ? { from } : {}) }, true));
  }
  async status(): Promise<GitFile[]> { needRepository(this.#place.folder); return this.#run({ do: "status" }); }
  async commitOf(ref: string): Promise<string | undefined> {
    needRepository(this.#place.folder);
    return isCommitName(ref) ? ((await this.#run({ do: "commitOf", ref })) ?? undefined) : undefined;
  }
  async diff(from: string, to: string | null, { fromAncestor = false }: { fromAncestor?: boolean } = {}): Promise<FileChange[]> {
    needRepository(this.#place.folder);
    if (![from, to ?? from].every(isCommitName)) throw new UserError("not-found", gitSays.noCommit);
    return this.#run({ do: "diff", from, to, fromAncestor });
  }
  async log(limit: number): Promise<GitCommit[]> { needRepository(this.#place.folder); return this.#run({ do: "log", limit: Math.max(0, Math.trunc(limit)) }); }
  async commit({ message, author, paths }: Parameters<GitWork["commit"]>[0]): Promise<string> {
    needRepository(this.#place.folder);
    needCommittable(this.#place.folder, { message, paths });
    return this.#run({ do: "commit", message, author, paths }, true);
  }
}

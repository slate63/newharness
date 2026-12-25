import { readdirSync } from "node:fs";
import { rm } from "node:fs/promises";
import { join } from "node:path";
import type { FileChange } from "@newharness/protocol";
import { type GitJob, type GitResult, gitSays } from "@newharness/protocol/engine";
import { UserError } from "../../errors.ts";
import type { Fetch } from "@newharness/runtime";
import { openFiles } from "../files.ts";
import type { Root } from "../workspace.ts";
import { cloned, isCommitName, isRef, isRepository, needBranchName, needCommittable, needNothingUnfinished, needRepository } from "./checks.ts";
import { type GitRequest, gitRequests } from "./git-http.ts";
import { without } from "./native.ts";
import { branchOf, type GitCommit, type GitFile, type GitPlace, type GitState, type GitWork, isBranchName, standOf } from "./git-work.ts";

/** The way to the git host. `waits` is told when the job has to wait for others, and when that is over. */
export type GitHost = { request: GitRequest; waits: (isWaiting: boolean) => void };
/** Does one job in a process of its own, which can only ask for files below `root`, and for its git host if it is given one. It writes at most `mostWritten` bytes. */
export type GitRunner = <Job extends GitJob>(place: { userId: string; root: Root; /** Another folder, which a job may read as `/from`. */ from?: Root; host?: GitHost; mostWritten?: number }, job: Job, signal?: AbortSignal) => Promise<GitResult<Job["do"]>>;
export type BuiltInGitServices = {
  run: GitRunner;
  /** The folder. It is asked each time, and throws when git may not write there, or when the folder may no longer be used. */
  root: (writable: boolean) => Root;
  fetch: Fetch; agent: string; waits: (isWaiting: boolean) => void;
  /** As large as a workspace may be. */
  mostBytes: () => number;
};
const noHost = "Only a cloned workspace has a git host to talk to.";
const quoted = (text: string) => `"${text.replace(/[\\"]/g, "\\$&")}"`;
/** The config of a clone, which nobody but the server ever writes. */
export const configFor = (origin: URL, branch: string | null): string => [
  "[core]", "\trepositoryformatversion = 0", "\tfilemode = true", "\tbare = false", "\tlogallrefupdates = true",
  '[remote "origin"]', `\turl = ${quoted(origin.href)}`, "\tfetch = +refs/heads/*:refs/remotes/origin/*",
  ...(branch === null ? [] : [`[branch ${quoted(branch)}]`, "\tremote = origin", `\tmerge = ${quoted(`refs/heads/${branch}`)}`]), "",
].join("\n");

/** The server's own git where there is no command sandbox. It says and does the same as the git program, but starts none, nor a hook. */
export class BuiltInGit implements GitWork {
  readonly #place: GitPlace;
  readonly #s: BuiltInGitServices;
  constructor(place: GitPlace, services: BuiltInGitServices) { this.#place = place; this.#s = services; }

  #run<Job extends GitJob>(job: Job, writable = false): Promise<GitResult<Job["do"]>> { return this.#s.run({ userId: this.#place.userId, root: { ...this.#s.root(writable), writable } }, job); }

  /** With the way to the git host. Only inside `guarded`. */
  async #online<Job extends GitJob>(origin: URL, job: Job, signal: AbortSignal): Promise<GitResult<Job["do"]>> {
    const { userId, credential } = this.#place;
    const { run, root, fetch, agent, waits, mostBytes } = this.#s;
    const host = { request: gitRequests({ origin, credential }, { fetch, agent, tooLarge: gitSays.tooLarge }), waits };
    try { return await run({ userId, root: { ...root(true), writable: true }, host, mostWritten: mostBytes() }, job, signal); }
    catch (error) { if (error instanceof UserError) throw new UserError(error.code, without(credential(), error.message)); throw error; }
  }
  async clone({ branch, depth, signal }: Parameters<GitWork["clone"]>[0]): Promise<{ partial: boolean; lfs: boolean; submodules: boolean }> {
    const { origin, folder } = this.#place;
    if (!origin) throw new UserError("invalid", noHost);
    if (branch !== undefined) needBranchName(branch, false);
    if (readdirSync(folder).length) throw new UserError("conflict", "This workspace has files already.");
    await this.#place.guarded("cloning", async () => {
      try {
        await this.#online(origin, { do: "clone", ...(branch === undefined ? {} : { branch }), depth }, signal);
        // Written when the program is gone, so that nothing that came with the repository can stand in it.
        await openFiles(this.#s.root(true).host, { caller: "clone" }).writeBytes(".git/config", Buffer.from(configFor(origin, branchOf(standOf(folder)?.place))));
      } catch (error) {
        for (const name of readdirSync(folder)) await rm(join(folder, name), { recursive: true, force: true });
        throw error;
      }
    });
    return cloned(folder);
  }
  async remote(action: "fetch" | "pull" | "push", { branch, all = false, commit, signal }: Parameters<GitWork["remote"]>[1]): Promise<void> {
    if (action !== "fetch") needBranchName(branch, false);
    needRepository(this.#place.folder);
    if (action === "pull") needNothingUnfinished(this.#place.folder);
    await this.#place.guarded(`${action}ing`, () => this.#online(this.#origin(), { do: "remote", action, branch, all, ...(commit !== undefined && { commit }) }, signal));
  }
  async fetchRef(ref: string, as: string, { depth, signal }: Parameters<GitWork["fetchRef"]>[2]): Promise<string> {
    if (!isRef(ref) || !isRef(as) || !as.startsWith("refs/newharness/")) throw new UserError("invalid", "That is not a name that can be fetched.");
    needRepository(this.#place.folder);
    return this.#place.guarded("fetching", () => this.#online(this.#origin(), { do: "fetchRef", ref, as, depth }, signal));
  }
  #origin(): URL { const { origin } = this.#place; if (!origin) throw new UserError("invalid", noHost); return origin; }

  async state(): Promise<GitState | null> {
    if (!isRepository(this.#place.folder)) return null;
    try { return await this.#run({ do: "state", hosted: this.#place.origin !== null }); }
    catch (error) { if (error instanceof UserError) return null; throw error; }
  }
  async branches(): Promise<{ name: string; local: boolean }[]> {
    needRepository(this.#place.folder);
    return (await this.#run({ do: "branches" })).filter(({ name }) => isBranchName(name));
  }
  async takeBranch({ folder }: Pick<GitPlace, "folder">, name: string): Promise<string> {
    needRepository(this.#place.folder);
    needRepository(folder);
    needBranchName(name, true);
    const from: Root = { inside: "/from", host: folder, writable: false };
    return this.#s.run({ userId: this.#place.userId, root: { ...this.#s.root(true), writable: true }, from }, { do: "takeBranch", name, from: from.inside });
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

import { createHash } from "node:crypto";
import { lstatSync } from "node:fs";
import { join } from "node:path";
import type { FileChange } from "@newharness/protocol";
import { isBranchName } from "@newharness/protocol/engine";
import { sha256 } from "../../storage/ids.ts";
import { readInside } from "../local.ts";

export type GitState = { branch: string; changed: number; ahead: number; behind: number; /** Only the newest commits are here. */ partial: boolean };
export type GitAuthor = { name: string; email: string };
export type GitFile = { path: string; state: "new" | "changed" | "deleted" };
export type GitCommit = { id: string; author: string; at: string; subject: string };

/**
 * Git on one workspace. `remote` and `fetchRef` compare the config, mark the workspace as busy and open the network by themselves, so nobody calls
 * them inside `alone`. `switchTo` and `commit` do none of that: whoever calls them does so inside `alone`.
 */
export interface GitWork {
  /** `depth` null: with the whole history. */
  clone(o: { branch?: string; depth: number | null; progress: (text: string) => void; signal: AbortSignal }): Promise<{ partial: boolean; lfs: boolean; submodules: boolean }>;
  /** `all`: with the whole history. `commit`: for a push, what goes to the host in place of the newest commit. */
  remote(action: "fetch" | "pull" | "push", o: { branch: string; all?: boolean; commit?: string; signal: AbortSignal }): Promise<void>;
  /** Fetches one ref of the origin, such as `refs/pull/12/head`, and keeps it as `as`, which begins with `refs/newharness/`. Gives the commit. `depth` counts only where the history is not whole anyway. */
  fetchRef(ref: string, as: string, o: { depth: number | null; signal: AbortSignal }): Promise<string>;
  /** Null without a repository, and when git cannot read it. */
  state(): Promise<GitState | null>;
  /** Copies a branch with its commits out of the repository in another folder of the same person, and gives its newest commit. Refuses a name that exists. Files and the branch this one is on stay as they are. */
  takeBranch(from: Pick<GitPlace, "folder">, name: string): Promise<string>;
  /** Newest work first. */
  branches(): Promise<{ name: string; local: boolean }[]>;
  /**
   * Moves the workspace to a branch, or with `make` to a new one made where it is now. Nothing that is only in this workspace is lost by it.
   * With `from` the branch is one that follows somebody else's: it is made at `commit`, or moved there when it has no commits of its own. `known` is
   * the commit it was given the time before.
   */
  switchTo(name: string, make: boolean, from?: { commit: string; known: string | null }): Promise<void>;
  /** Single files that differ from the last commit. Ignored ones and repositories inside the workspace are left out. */
  status(): Promise<GitFile[]>;
  commitOf(ref: string): Promise<string | undefined>;
  /** `to` null: the files now. `fromAncestor`: from the last commit both have, as `a...b` does. */
  diff(from: string, to: string | null, o?: { fromAncestor?: boolean }): Promise<FileChange[]>;
  /** The newest first. */
  log(limit: number): Promise<GitCommit[]>;
  /** Exactly these paths, new, changed or deleted, as `status` names them. Gives the commit. An empty list is refused. */
  commit(o: { message: string; author: GitAuthor; paths: string[] }): Promise<string>;
}

/** `ofHost`: saved for every repository of the host, and used at exactly the address that is asked. */
export type Credential = { username: string; password: string; ofHost?: true };

/** What git is told about the workspace it works on. */
export type GitPlace = {
  userId: string; workspaceId: string; folder: string; /** Null when it was not cloned. */ origin: URL | null;
  /** Asked at each request, and answered for the stored `origin`, so a sign-in belongs to one scheme, host and port. */
  credential: () => Credential | null;
  /**
   * Around `work` that uses the origin or the sign-in: refuses when the config is not as the clone left it, marks the workspace as busy, and opens the
   * origin's host until the work ends. `doing` is the word for a busy workspace, such as "fetching".
   */
  guarded: <T>(doing: string, work: () => Promise<T>) => Promise<T>;
  /** Around `work` that puts the files of another commit there: the instruction files are looked at before and after. */
  minding: <T>(work: () => Promise<T>) => Promise<T>;
};

export { isBranchName };
/** One that can also stand in a sentence to a model, or be given to a new branch. */
export const isPlainName = (name: string) => isBranchName(name) && !/["'`$<>|;&(){}]/.test(name);
export const branchOf = (place: string | undefined): string | null => { const name = /^refs\/heads\/(.+)$/.exec(place ?? "")?.[1]; return name && isBranchName(name) ? name : null; };
export const shownBranch = (place: string): string | null => { const name = branchOf(place); return name && isPlainName(name) ? name : null; };
/**
 * Where a workspace's git stands. `place`: `refs/heads/<name>`, `detached:<commit>`, or "" without git. `move`: the last time git put the files of
 * another commit there, so that a new branch made on the spot, whose files are the same, is not taken for a move.
 */
export type Stand = { place: string; move: string };
/** Whether what was seen at `then` are still the files of the same work: git moved to no other commit since, or it is on the same branch again. */
export const sameWork = (then: Stand, now: Stand): boolean => then.place === now.place || then.move === now.move || then.place === "";

/** What is in the folder may have been written by a model, so links are not followed and only a plain file of a sensible size is read. */
export function readSmall(root: string, path: string, most: number): Uint8Array | undefined {
  const size = lstatSync(join(root, path), { throwIfNoEntry: false })?.size;
  return size === undefined || size > most ? undefined : readInside(root, join(root, path));
}
export function configHash(root: string): string {
  const config = readSmall(root, ".git/config", 10_000_000);
  return config ? createHash("sha256").update(config).digest("hex") : "";
}
/** Read from its files, so that it costs nothing to ask. Undefined when it cannot be told. */
export function standOf(root: string): Stand | undefined {
  try {
    if (!lstatSync(join(root, ".git"), { throwIfNoEntry: false })) return { place: "", move: "" };
    const head = Buffer.from(readSmall(root, ".git/HEAD", 1000) ?? "").toString("utf8").trim();
    // Git writes `.invalid` where the branch is kept in another format, which says nothing.
    const ref = /^ref: (refs\/\S+)$/.exec(head)?.[1];
    const place = ref && !ref.endsWith("/.invalid") ? ref : /^[0-9a-f]{40,64}$/.test(head) ? `detached:${head}` : undefined;
    if (!place) return undefined;
    const log = readSmall(root, ".git/logs/HEAD", 20_000_000);
    // Without its log, any other place counts as a move.
    if (!log) return { place, move: `none:${place}` };
    const moves = Buffer.from(log).toString("utf8").split("\n").filter((line) => line.includes("\tcheckout: moving from ") && line.slice(0, line.indexOf(" ")) !== line.split(" ", 2)[1]);
    return { place, move: moves.length ? sha256(moves.at(-1) as string) : "" };
  } catch { return undefined; }
}

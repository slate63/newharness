import { lstatSync } from "node:fs";
import { join } from "node:path";
import { UserError } from "../../errors.ts";
import { isBranchName, isPlainName, readSmall } from "./git-work.ts";

/** What is looked at before either git is asked for anything. */

/** Names go to git as arguments, and the system takes only so many. */
const mostNameBytes = 1_000_000;
/** In the middle of one of these, a commit of single files would lose what is being put together. */
const unfinishedWork = ["MERGE_HEAD", "CHERRY_PICK_HEAD", "REVERT_HEAD", "rebase-merge", "rebase-apply"];

export const isCommit = (text: string): boolean => /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/.test(text);
/** What may be given to git as the name of a commit. */
export const isCommitName = (text: string): boolean => /^[^-\p{C}][^\p{C}]*$/u.test(text);
export const isRef = (text: string): boolean => text.startsWith("refs/") && isBranchName(text.slice("refs/".length));
export const holds = (folder: string, path: string): boolean => lstatSync(join(folder, path), { throwIfNoEntry: false }) !== undefined;
export const isRepository = (folder: string): boolean => lstatSync(join(folder, ".git"), { throwIfNoEntry: false })?.isDirectory() ?? false;
/** What a person is told about a clone. */
export const cloned = (folder: string): { partial: boolean; lfs: boolean; submodules: boolean } => ({
  partial: holds(folder, ".git/shallow"), lfs: /\bfilter=lfs\b/.test(Buffer.from(readSmall(folder, ".gitattributes", 1_000_000) ?? "").toString("utf8")), submodules: holds(folder, ".gitmodules"),
});
export function needRepository(folder: string): void {
  if (!isRepository(folder)) throw new UserError("unavailable", "This workspace has no git repository, so it has no branches.");
  if (holds(folder, ".git/reftable")) throw new UserError("unavailable", "This repository keeps its branches in a format that is not supported here (reftable).");
}
/** `isNew`: the name can be one that is not there yet. */
export function needBranchName(name: string, isNew: boolean): void {
  if (!(isNew ? isPlainName(name) : isBranchName(name))) throw new UserError("invalid", "That is not a name a branch can have.");
}
export function needCommittable(folder: string, { message, paths }: { message: string; paths: string[] }): void {
  if (!paths.length) throw new UserError("invalid", "Choose at least one file to commit.");
  if (!message.trim() || message.includes("\0")) throw new UserError("invalid", "Write what the commit is about.");
  if (Buffer.byteLength(paths.join("\0") + message) > mostNameBytes) throw new UserError("invalid", "That is too much for one commit. Choose fewer files.");
  needNothingUnfinished(folder);
}
export function needNothingUnfinished(folder: string): void {
  if (unfinishedWork.some((name) => holds(folder, `.git/${name}`))) throw new UserError("conflict", "Git is in the middle of a merge or a rebase here. Finish that first.");
}

import { posix } from "node:path";
import type { FileChange, ReviewSubject } from "@newharness/protocol";
import { notFound, UserError } from "../errors.ts";
import { heldOf } from "../folders/held.ts";
import { isOffered, offeredChanges } from "../folders/undo.ts";
import { pulls } from "../pulls/pulls.ts";
import { checkpointsOf } from "../server/checkpoints.ts";
import type { Services } from "../server/services.ts";
import { baseline } from "../server/session-place.ts";
import type { UserSpace } from "../users/space.ts";
import { FileError } from "../workspace/files.ts";
import { FileTooLarge, isBinary, textIn } from "../workspace/workspace.ts";
import { type ChangedFile, leftOut } from "./pieces.ts";

/** A changed file, how many lines changed, and the hash of the whole of it. */
export type Collected = ChangedFile & { lines: number; hash: string | null };
type FileNow = { text: string; hash: string } | "gone" | "no-text";

/** Larger ones nobody wrote by hand. */
const largest = 2_000_000;
const inside = (path: string): string => posix.relative("/workspace", posix.resolve("/workspace", path));

/** What a file of the workspace holds now. */
async function fileNow(s: Services, space: UserSpace, workspaceId: string, path: string): Promise<FileNow> {
  try {
    const bytes = await s.workspaceManager.filesFor(space, workspaceId, "person").readBytes(path, largest);
    if (isBinary(bytes)) return "no-text";
    const { text, hash } = textIn(path, Buffer.from(bytes));
    return { text, hash };
  } catch (error) {
    if (error instanceof FileTooLarge || (error instanceof FileError && error.fileCode === "EFBIG")) return "no-text";
    if (error instanceof FileError && ["ENOENT", "ENOTDIR", "EISDIR", "EINVAL"].includes(error.fileCode)) return "gone";
    throw error;
  }
}

/** One change as it was described, with the text the file has now. */
async function withText({ path, status, added, removed, binary, diff }: FileChange, read: (path: string) => Promise<FileNow>): Promise<Collected> {
  const now = binary || status === "deleted" ? "gone" : await read(path), lines = added + removed;
  if (status === "deleted") return { path, before: "", after: null, diff, lines, hash: null };
  // Without text it counts as a file that cannot be read.
  if (typeof now === "string") return { path, before: null, after: null, diff: "", lines, hash: null };
  return { path, before: null, after: now.text, diff, lines, hash: now.hash };
}

/** What a review is about: its changes, the way to the text of a file after them, and where that text is from when it is not simply what lies in the workspace. */
type Source = { changes: FileChange[]; text?: (path: string) => Promise<FileNow>; branch?: string; commit?: string };
/** So many files of a host are asked for at a time. */
const atOnce = 4;

async function sourceOf(s: Services, space: UserSpace, workspaceId: string, of: Exclude<ReviewSubject, { kind: "files" }>): Promise<Source> {
  if (of.kind === "changes") {
    const { conversationId } = of;
    if (space.conversation(conversationId).workspaceId !== workspaceId) throw notFound("conversation");
    const from = baseline(s, space, conversationId)?.snapshot;
    const held = heldOf(s);
    if (held?.isHeld(space, conversationId)) return { changes: (await held.changes(space, conversationId)).changes };
    return { changes: isOffered(s, space, conversationId) ? await offeredChanges(s, space, conversationId) : from ? ((await checkpointsOf(s, space, conversationId)?.changes(from)) ?? []) : [] };
  }
  if (of.kind === "branch") {
    const git = s.workspaceManager.git(space, workspaceId), branch = s.workspaceManager.branch(space, workspaceId);
    // Of a branch that is only at the host, the copy that was fetched last.
    const base = (await git.commitOf(`refs/heads/${of.base}`)) ?? (await git.commitOf(`refs/remotes/origin/${of.base}`));
    if (!branch || !base) throw new UserError("not-found", branch ? `There is no branch ${of.base} here.` : "This workspace stands on no branch.");
    return { changes: await git.diff(base, null, { fromAncestor: true }), branch };
  }
  const { pullId } = of, all = pulls(s);
  if (all.kept(space, pullId).workspaceId !== workspaceId) throw notFound("pull request");
  const { headCommit: commit } = await all.refresh(space, pullId), { files } = await all.changes(space, pullId);
  return {
    changes: files, commit,
    text: async (path) => {
      const bytes = await all.fileAt(space, pullId, commit, path, largest).catch((error: unknown) => {
        // One very large file does not stand in the way of the others.
        if (error instanceof UserError && error.message.includes(" is larger than ")) return "too-large" as const;
        throw error;
      });
      if (!bytes) return "gone";
      if (bytes === "too-large" || isBinary(bytes)) return "no-text";
      const { text, hash } = textIn(path, Buffer.from(bytes));
      return { text, hash };
    },
  };
}

/** Whether the name and the change alone say that it is not reviewed. */
const isLeftOut = ({ path, diff, status, binary }: FileChange): boolean => status === "deleted" || binary || leftOut({ path, before: null, after: "", diff }) !== undefined;
/** The files to choose from, before their texts are read. */
export async function outline(s: Services, space: UserSpace, workspaceId: string, of: ReviewSubject): Promise<{ path: string; lines: number }[]> {
  s.workspaceManager.kind(space, workspaceId);
  if (of.kind === "files") return of.paths.map((path) => ({ path: inside(path), lines: 0 }));
  return (await sourceOf(s, space, workspaceId, of)).changes.filter((change) => !isLeftOut(change)).map(({ path, added, removed }) => ({ path, lines: added + removed }));
}

export const tooMany = (lines: number): UserError => new UserError("invalid", `This change has ${lines.toLocaleString("en")} lines. Choose the files that matter.`);

/** The changes a review is about, each with its text. `branch` and `commit` say where that text is from. */
export async function collect(s: Services, space: UserSpace, workspaceId: string, of: ReviewSubject, { only, mostLines }: { only?: readonly string[] | undefined; mostLines: number }): Promise<{ files: Collected[]; branch?: string; commit?: string }> {
  // Refuses a workspace that is not this person's.
  s.workspaceManager.kind(space, workspaceId);
  if (of.kind === "files") {
    return { files: await Promise.all([...new Set(of.paths.map(inside))].map(async (path) => {
      const now = await fileNow(s, space, workspaceId, path);
      if (now === "gone") throw new UserError("not-found", `${path} does not exist.`);
      return now === "no-text" ? { path, before: null, after: null, diff: "", lines: 0, hash: null } : { path, before: null, after: now.text, diff: "", lines: now.text.split("\n").length, hash: now.hash };
    })) };
  }
  const { changes: all, text, ...from } = await sourceOf(s, space, workspaceId, of), changes = only ? all.filter(({ path }) => only.includes(path)) : all;
  const read = text ?? ((path: string) => fileNow(s, space, workspaceId, path)), files: Collected[] = [];
  if (text) {
    // Each text is a request to the host, so what is too large anyway is refused before.
    const lines = changes.filter((change) => !isLeftOut(change)).reduce((sum, { added, removed }) => sum + added + removed, 0);
    if (lines > mostLines) throw tooMany(lines);
  }
  for (let at = 0; at < changes.length; at += atOnce) files.push(...(await Promise.all(changes.slice(at, at + atOnce).map((change) => withText(change, text && isLeftOut(change) ? async () => ({ text: "", hash: "" }) : read)))));
  return { files, ...from };
}

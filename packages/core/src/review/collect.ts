import { posix } from "node:path";
import type { FileChange, ReviewSubject } from "@newharness/protocol";
import { notFound, UserError } from "../errors.ts";
import { isOffered, offeredChanges } from "../folders/undo.ts";
import { checkpointsOf } from "../server/checkpoints.ts";
import type { Services } from "../server/services.ts";
import { baseline } from "../server/session-place.ts";
import type { UserSpace } from "../users/space.ts";
import { FileError } from "../workspace/files.ts";
import { FileTooLarge, isBinary, textIn } from "../workspace/workspace.ts";
import type { ChangedFile } from "./pieces.ts";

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
    const { text, hash } = textIn(path, bytes);
    return { text, hash };
  } catch (error) {
    if (error instanceof FileTooLarge || (error instanceof FileError && error.fileCode === "EFBIG")) return "no-text";
    if (error instanceof FileError && ["ENOENT", "ENOTDIR", "EISDIR", "EINVAL"].includes(error.fileCode)) return "gone";
    throw error;
  }
}

/** One change as it was described, with the text the file has now. */
async function withText(s: Services, space: UserSpace, workspaceId: string, { path, status, added, removed, binary, diff }: FileChange): Promise<Collected> {
  const now = binary || status === "deleted" ? "gone" : await fileNow(s, space, workspaceId, path), lines = added + removed;
  if (status === "deleted") return { path, before: "", after: null, diff, lines, hash: null };
  // Without text it counts as a file that cannot be read.
  if (typeof now === "string") return { path, before: null, after: null, diff: "", lines, hash: null };
  return { path, before: null, after: now.text, diff, lines, hash: now.hash };
}

/** The changes a review is about, each with its text. */
export async function collect(s: Services, space: UserSpace, workspaceId: string, of: ReviewSubject): Promise<Collected[]> {
  // Refuses a workspace that is not this person's.
  s.workspaceManager.kind(space, workspaceId);
  if (of.kind === "changes") {
    const { conversationId } = of;
    if (space.conversation(conversationId).workspaceId !== workspaceId) throw notFound("conversation");
    const from = baseline(s, space, conversationId)?.snapshot;
    const changes = isOffered(s, space, conversationId) ? await offeredChanges(s, space, conversationId) : from ? ((await checkpointsOf(s, space, conversationId)?.changes(from)) ?? []) : [];
    return Promise.all(changes.map((change) => withText(s, space, workspaceId, change)));
  }
  if (of.kind === "files") {
    return Promise.all([...new Set(of.paths.map(inside))].map(async (path) => {
      const now = await fileNow(s, space, workspaceId, path);
      if (now === "gone") throw new UserError("not-found", `${path} does not exist.`);
      return now === "no-text" ? { path, before: null, after: null, diff: "", lines: 0, hash: null } : { path, before: null, after: now.text, diff: "", lines: now.text.split("\n").length, hash: now.hash };
    }));
  }
  throw new UserError("invalid", "This cannot be reviewed yet.");
}

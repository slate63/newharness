import { posix } from "node:path";
import { pictureLimits, type Result } from "@newharness/protocol";
import { pictureIn, pictureOf } from "../pictures/header.ts";
import type { UserSpace } from "../users/space.ts";
import { isProtected, repositoryOf } from "../workspace/files.ts";
import type { WorkspaceManager } from "../workspace/manager.ts";
import { FileTooLarge, isBinary, textIn } from "../workspace/workspace.ts";

export type Looked = Result<"workspaces.file">;

/** Bytes of a text that is shown, and characters of one that is edited. */
const longestShown = 3_000_000;
export const longestEdited = 1_000_000;
const mark = "\uFEFF";

function lineEndsOf(text: string): "lf" | "crlf" | "mixed" {
  const windows = text.split("\r\n").length - 1;
  return windows === 0 ? "lf" : windows === text.split("\n").length - 1 ? "crlf" : "mixed";
}
/** An edited text with the line ends and the byte order mark of the one it began from. Where both kinds of line ends were, all become the commoner one. */
export function asItWas(text: string, before: string): string {
  const windows = before.split("\r\n").length - 1;
  const plain = text.replace(new RegExp(`^${mark}`), "").replaceAll("\r\n", "\n");
  return (before.startsWith(mark) ? mark : "") + (windows * 2 > before.split("\n").length - 1 ? plain.replaceAll("\n", "\r\n") : plain);
}

/** What a file holds, for the person who looks at it, and why it cannot be edited if it cannot. The hash is there when the whole file was read. */
export async function look(manager: WorkspaceManager, space: UserSpace, id: string, path: string): Promise<Looked> {
  const inner = posix.relative("/workspace", posix.resolve("/workspace", path));
  const base = { picture: null, ...(isProtected(inner) ? { actsLater: true } : {}) };
  const only = (why: string) => ({ editable: false, why });
  const tooLong = (bytes: number): Looked => ({ ...base, text: null, bytes, kind: "text", ...only("This file is too long to show. You can download it.") });
  const isThere = manager.heldOf(space, id) !== undefined;
  // From a computer the file comes whole, and only once: each time could be a question to the person there.
  const file = isThere ? undefined : await manager.open(space, id, path);
  if (file) {
    // Of a picture only the size is asked here, so it may be larger than a text.
    try {
      const { size } = await file.stat();
      const { start, picture } = await pictureIn(file);
      if (picture && picture.mediaType !== "image/svg+xml") return { ...base, text: null, bytes: size, picture, kind: "picture", ...only("This file is a picture. You can view and download it, not edit it.") };
      if (isBinary(start)) return { ...base, text: null, bytes: size, kind: "binary", ...only("This file is not text. You can download it.") };
    } finally { await file.close(); }
  }
  let bytes: Buffer;
  // Says what it is when it is no file.
  try { bytes = await manager.files(space, id).readBytes(path, isThere ? pictureLimits.bytes : longestShown); } catch (error) { if (error instanceof FileTooLarge) return tooLong(error.bytes); throw error; }
  const shown = isThere ? pictureOf(bytes) : undefined;
  if (shown && shown.mediaType !== "image/svg+xml") return { ...base, text: null, bytes: bytes.length, picture: shown, kind: "picture", ...only("This file is a picture. You can view and download it, not edit it.") };
  if (isBinary(bytes)) return { ...base, text: null, bytes: bytes.length, kind: "binary", ...only("This file is not text. You can download it.") };
  if (bytes.length > longestShown) return tooLong(bytes.length);
  const { text, hash, utf8 } = textIn(path, bytes);
  const found = { ...base, bytes: bytes.length, hash, kind: "text" as const, picture: pictureOf(bytes) ?? null };
  if (!utf8) return { ...found, text: new TextDecoder("windows-1252").decode(bytes), ...only("This file is not UTF-8 text. You can view and download it, not edit it.") };
  if (isThere) return { ...found, text, lineEnds: lineEndsOf(text), byteOrderMark: text.startsWith(mark), ...only("This file lies on a computer of yours. You can view and download it here, and change it there.") };
  const root = manager.rootFor(space, id);
  const why = repositoryOf(inner) !== undefined ? "Git keeps its own data here. It cannot be changed by hand."
    : !root.writable ? `This file cannot be changed: ${root.refusal ?? "this workspace is only for reading"}.`
    : text.length > longestEdited ? "This file is too long to edit here. You can view and download it." : undefined;
  return { ...found, text, lineEnds: lineEndsOf(text), byteOrderMark: text.startsWith(mark), ...(why === undefined ? { editable: true } : only(why)) };
}

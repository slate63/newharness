import { posix } from "node:path";
import { type EngineCode, type EngineStat, type FileAsk, largestPart } from "@newharness/protocol/engine";
import { mayWrite } from "../../helpers/scope.ts";
import { FileError, type FileCode, type FilesCaller, type FileStat, openFiles, type WorkspaceFiles } from "../files.ts";
import type { Root } from "../workspace.ts";
import type { EnginePlace } from "./engine.ts";
import { isMounted } from "./sandbox.ts";

export type Answer = { value: unknown; bytes?: Uint8Array };

const codes: Partial<Record<FileCode, EngineCode>> = { EBUSY: "EACCES", ECHANGED: "EINVAL" };
/** What the program is told when something is refused. */
export const codeOf = (error: FileError): EngineCode => codes[error.fileCode] ?? (error.fileCode as EngineCode);

const statOf = ({ kind, bytes, modifiedMs, changedMs, inode, executable }: FileStat): EngineStat => ({ kind, bytes, modifiedMs, changedMs, inode, executable });
/** A folder that is not on the disk: it only leads to the ones that can be used. */
const leading: EngineStat = { kind: "folder", bytes: 0, modifiedMs: 0, changedMs: 0, inode: 0, executable: false };
const notThere = (path: string) => new FileError("ENOENT", `${path} does not exist.`);

/** What is told when a command tries to change something where commands only read. */
const onlyReads = "Commands cannot write in this folder. Use edit or write.";

/** `caller`: for whom the files are opened, when it is not a command of the model. */
export type AnswerPlace = Pick<EnginePlace, "folder" | "files" | "roots"> & { caller?: FilesCaller };

/** The files of a folder as a command may use them: the same names are closed to it as to the model's other tools. */
function filesOf(place: AnswerPlace, root: Root): WorkspaceFiles {
  const own = root.inside === place.folder;
  const { files } = place;
  return openFiles(root.host, {
    caller: place.caller ?? (own ? "model" : "unpack"), writable: root.writable && root.commands !== "read", ...(root.refusal ? { refusal: root.refusal } : {}),
    ...(own && files ? { mayWrite: (path: string) => mayWrite(files, path) } : {}), ...(root.temporary ? { temporary: root.temporary } : {}), inPlace: (path) => isMounted(posix.join(root.host, path)),
  });
}

/** Carries out one request for files. Whatever the path is, only the folders of the conversation can be reached; anything else does not exist. */
export async function answerFile(ask: FileAsk, bytes: Uint8Array, place: AnswerPlace, largestFile: number): Promise<Answer> {
  const { path } = ask;
  if (!path.startsWith("/") || posix.normalize(path) !== path || (path !== "/" && path.endsWith("/"))) throw new FileError("EINVAL", "That path cannot be used here.");
  const holds = (root: Root, inner: string) => inner === root.inside || inner.startsWith(`${root.inside}/`);
  const roots = place.roots(path).toSorted((a, b) => b.inside.length - a.inside.length);
  const root = roots.find((each) => holds(each, path));
  if (!root) {
    const below = path === "/" ? "/" : `${path}/`;
    const names = new Set(place.roots().flatMap(({ inside }) => (inside.startsWith(below) ? [inside.slice(below.length).split("/")[0] as string] : [])));
    if (ask.what === "stat") return { value: names.size ? leading : null };
    if (!names.size) throw notThere(path);
    if (ask.what === "list") return { value: [...names].sort().map((name) => ({ name, ...leading })) };
    throw ask.what === "read" ? new FileError("EISDIR", `${path} is a folder.`) : ask.what === "readlink" ? new FileError("EINVAL", `${path} is not a link.`) : new FileError("EACCES", `${path} cannot be changed.`);
  }
  const files = filesOf(place, root);
  const inner = posix.relative(root.inside, path);
  try {
    switch (ask.what) {
      case "stat": { const stat = await files.stat(inner); return { value: stat ? statOf(stat) : null }; }
      case "list": return { value: (await files.list(inner)).map(({ name, ...stat }) => ({ name, ...statOf(stat) })) };
      case "read": return { value: null, bytes: await files.readPart(inner, ask.from ?? 0, Math.min(ask.length ?? largestPart, largestPart)) };
      case "readlink": return { value: await files.readLink(inner) };
      case "write": {
        if (bytes.length > largestFile) throw new FileError("EFBIG", `A file can hold at most ${Math.round(largestFile / 1024 / 1024)} MB.`);
        const { created } = await files.writeBytes(inner, bytes, ask.executable === undefined ? {} : { executable: ask.executable });
        return { value: { created } };
      }
      case "mkdir": await files.makeFolder(inner); break;
      case "remove": await files.remove(inner, { everything: ask.everything === true }); break;
      case "link": await files.link(inner, ask.to ?? ""); break;
      case "mode": await files.setExecutable(inner, ask.executable === true); break;
      case "move": {
        const { to = "" } = ask;
        if (posix.normalize(to) !== to || !holds(root, to) || roots.some((each) => each.inside.length > root.inside.length && holds(each, to))) throw new FileError("EINVAL", `${path} cannot be moved there.`);
        await files.move(inner, posix.relative(root.inside, to));
      }
    }
    return { value: null };
  } catch (error) {
    if (!(error instanceof FileError)) throw error;
    if (root.commands === "read" && error.fileCode === "EROFS") throw new FileError("EROFS", onlyReads);
    // The files name a path from their own folder; the model knows it by its whole path.
    throw inner && error.message.startsWith(`${inner} `) ? new FileError(error.fileCode, path + error.message.slice(inner.length)) : error;
  }
}

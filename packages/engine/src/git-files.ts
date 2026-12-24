import { type EngineStat, largestPart } from "@newharness/protocol/engine";
import { AskError, type Asks } from "./wire.ts";

/** A sentence for the person, and what kind of refusal it is. */
export class Refusal extends Error {
  readonly code: "not-found" | "invalid" | "conflict" | "unavailable";
  constructor(code: Refusal["code"], message: string) { super(message); this.code = code; }
}

export const above = (path: string): string => path.slice(0, Math.max(0, path.lastIndexOf("/")));
export const nameOf = (path: string): string => path.slice(path.lastIndexOf("/") + 1);
export const below = (folder: string, name: string): string => (folder ? `${folder}/${name}` : name);
/** The folders that lead to it, the topmost first. */
export const waysTo = (path: string): string[] => { const steps = path.split("/"); return steps.slice(1).map((_, index) => steps.slice(0, index + 1).join("/")); };
export const textOf = (bytes: Uint8Array): string => new TextDecoder("utf-8", { ignoreBOM: true }).decode(bytes);
export const bytesOf = (text: string): Uint8Array => new TextEncoder().encode(text);

/** Whether some disk takes this name for `.git`: without regard to case, invisible characters, dots and spaces at the end, or what follows a colon. */
function isGitName(step: string): boolean {
  const name = step.toLowerCase().replace(/[\u200c-\u200f\u202a-\u202e\u206a-\u206f\ufeff]/g, "").replace(/:.*$/, "").replace(/[. ]+$/, "");
  return name === ".git" || name === "git~1";
}
/** A path that a commit may put into the workspace. */
export const isSafePath = (path: string): boolean => path !== "" && !/[\0\ufffd\\]/.test(path) && path.split("/").every((step) => step !== "" && step !== "." && step !== ".." && !isGitName(step));

/** The files of the workspace, named from its folder. What a folder holds is asked for once and kept until this program changes something there. */
export class GitFiles {
  readonly #asks: Asks;
  readonly #root: string;
  readonly #seen = new Map<string, Map<string, EngineStat> | undefined>();
  constructor(asks: Asks, root: string) { this.#asks = asks; this.#root = root; }

  #at(path: string): string { return path ? `${this.#root}/${path}` : this.#root; }
  /** Undefined when it is no folder, or is not there. */
  list(folder: string): Map<string, EngineStat> | undefined {
    if (this.#seen.has(folder)) return this.#seen.get(folder);
    let found: Map<string, EngineStat> | undefined;
    // A folder that the one above does not show is not asked for: git looks for many that are not there.
    if (folder === "" || this.stat(folder)?.kind === "folder") {
      try { found = new Map(this.#asks({ type: "ask", what: "list", path: this.#at(folder) }).value.map(({ name, ...stat }) => [name, stat])); }
      catch (error) { if (!(error instanceof AskError) || !["ENOENT", "ENOTDIR"].includes(error.code)) throw error; }
    }
    this.#seen.set(folder, found);
    return found;
  }
  stat(path: string): EngineStat | undefined { return this.list(above(path))?.get(nameOf(path)); }
  #forget(path: string): void {
    for (const folder of ["", path, ...waysTo(path)]) this.#seen.delete(folder);
    for (const folder of this.#seen.keys()) if (folder.startsWith(`${path}/`)) this.#seen.delete(folder);
  }

  /** Undefined when there is no such file. */
  read(path: string): Uint8Array | undefined {
    const stat = this.stat(path);
    if (stat?.kind !== "file") return undefined;
    const parts: Uint8Array[] = [];
    let length = 0;
    // Until nothing more comes, because the file may have grown.
    for (;;) {
      const { bytes } = this.#asks({ type: "ask", what: "read", path: this.#at(path), from: length, length: largestPart });
      parts.push(bytes);
      length += bytes.length;
      if (bytes.length < largestPart) break;
    }
    if (parts.length === 1) return parts[0];
    const whole = new Uint8Array(length);
    let at = 0;
    for (const part of parts) { whole.set(part, at); at += part.length; }
    return whole;
  }
  readText(path: string): string | undefined { const bytes = this.read(path); return bytes && textOf(bytes); }
  readLink(path: string): string { return this.#asks({ type: "ask", what: "readlink", path: this.#at(path) }).value; }

  write(path: string, bytes: Uint8Array, executable?: boolean): void { this.#forget(path); this.#asks({ type: "ask", what: "write", path: this.#at(path), ...(executable === undefined ? {} : { executable }) }, bytes); }
  link(path: string, to: string): void { this.#forget(path); this.#asks({ type: "ask", what: "link", path: this.#at(path), to }); }
  makeFolder(path: string): void { this.#forget(path); this.#asks({ type: "ask", what: "mkdir", path: this.#at(path) }); }
  remove(path: string): void { this.#forget(path); this.#asks({ type: "ask", what: "remove", path: this.#at(path) }); }
  /** Removes the folders above it that hold nothing any more, up to but not with `until`. */
  removeEmptyAbove(path: string, until = ""): void {
    for (const folder of waysTo(path).reverse()) {
      if (folder === until || this.list(folder)?.size !== 0) return;
      this.remove(folder);
    }
  }
}

const notThere = (path: string) => Object.assign(new Error(`ENOENT: ${path}`), { code: "ENOENT" });
/** The same files as the library wants them, below `/`. */
export function filesFor(files: GitFiles) {
  const plain = (path: string) => path.split("/").filter((step) => step && step !== ".").join("/");
  const stat = async (given: string) => {
    const found = files.stat(plain(given)) ?? (plain(given) === "" ? { kind: "folder", bytes: 0, modifiedMs: 0, changedMs: 0, inode: 0, executable: false } as const : undefined);
    if (!found) throw notThere(given);
    const { kind, bytes: size, modifiedMs: mtimeMs, changedMs: ctimeMs, inode: ino, executable } = found;
    return { size, mtimeMs, ctimeMs, ino, dev: 0, uid: 0, gid: 0, mode: kind === "folder" ? 0o40000 : executable ? 0o100755 : 0o100644, isFile: () => kind === "file", isDirectory: () => kind === "folder", isSymbolicLink: () => kind === "link" };
  };
  const readFile = async (path: string, options?: { encoding?: string } | string) => {
    const bytes = files.read(plain(path));
    if (!bytes) throw notThere(path);
    return (typeof options === "string" ? options : options?.encoding) ? textOf(bytes) : bytes;
  };
  return { promises: {
    stat, lstat: stat, readFile,
    readdir: async (path: string) => { const found = files.list(plain(path)); if (!found) throw notThere(path); return [...found.keys()]; },
    writeFile: async (path: string, content: Uint8Array | string) => files.write(plain(path), typeof content === "string" ? bytesOf(content) : content),
    mkdir: async (path: string) => files.makeFolder(plain(path)),
    unlink: async (path: string) => files.remove(plain(path)), rmdir: async (path: string) => files.remove(plain(path)), rm: async (path: string) => files.remove(plain(path)),
    readlink: async (path: string) => files.readLink(plain(path)), symlink: async (to: string, path: string) => files.link(plain(path), to), chmod: async () => undefined,
  } };
}

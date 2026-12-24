import { type EngineStat, largestPart } from "@newharness/protocol/engine";
import type { BufferEncoding, CpOptions, CreateExclusiveOptions, FileContent, FsStat, IFileSystem, MkdirOptions, RmOptions } from "just-bash/browser";
import { InMemoryFs } from "just-bash/browser";
import { AskError, type Asks } from "./wire.ts";

/** What the shell itself lays out: its commands, and the devices and descriptions that scripts expect. They exist only in this program's memory. */
const own = /^\/(?:bin|usr|dev|proc)(?:\/|$)/;
const mostLinks = 40;

/** `a/../b` and the like, as text. Always begins with `/` and never ends with one. */
export function plainPath(path: string): string {
  const steps: string[] = [];
  for (const step of path.split("/")) if (step === "..") steps.pop(); else if (step && step !== ".") steps.push(step);
  return `/${steps.join("/")}`;
}
const above = (path: string): string => path.slice(0, path.lastIndexOf("/")) || "/";
const inside = (folder: string, name: string): string => `${folder === "/" ? "" : folder}/${name}`;
const topOf = (path: string): string => path.split("/", 2)[1] ?? "";

type Name = "ENOENT" | "EEXIST" | "ENOTDIR" | "EISDIR" | "ELOOP" | "EPERM" | "EINVAL" | "EFBIG";
const words: Record<Name, string> = {
  ENOENT: "no such file or directory", EEXIST: "file already exists", ENOTDIR: "not a directory", EISDIR: "illegal operation on a directory",
  ELOOP: "too many levels of symbolic links", EPERM: "operation not permitted", EINVAL: "invalid argument", EFBIG: "file too large",
};
const failure = (code: Name, path: string) => Object.assign(new Error(`${code}: ${words[code]}, '${path}'`), { code });

const encodingOf = (options?: { encoding?: BufferEncoding | null } | BufferEncoding): BufferEncoding => (typeof options === "string" ? options : options?.encoding) ?? "utf8";
function bytesOf(content: FileContent, encoding: BufferEncoding): Uint8Array {
  if (typeof content !== "string") return content;
  if (encoding === "utf8" || encoding === "utf-8") return new TextEncoder().encode(content);
  if (encoding === "base64") return bytesOf(atob(content), "binary");
  if (encoding === "hex") return Uint8Array.from(content.match(/../g) ?? [], (pair) => Number.parseInt(pair, 16));
  return Uint8Array.from(content, (letter) => letter.charCodeAt(0));
}
function textOf(bytes: Uint8Array, encoding: BufferEncoding): string {
  if (encoding === "utf8" || encoding === "utf-8") return new TextDecoder().decode(bytes);
  if (encoding === "base64") return btoa(byteText(bytes));
  if (encoding === "hex") return Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");
  return byteText(bytes);
}
/** Each byte as the character with its number. */
export function byteText(bytes: Uint8Array): string {
  let text = "";
  for (let at = 0; at < bytes.length; at += 32_768) text += String.fromCharCode(...bytes.subarray(at, at + 32_768));
  return text;
}

const shown = (stat: EngineStat): FsStat => ({
  isFile: stat.kind === "file" || stat.kind === "other", isDirectory: stat.kind === "folder", isSymbolicLink: stat.kind === "link",
  mode: stat.kind === "folder" || stat.executable ? 0o755 : stat.kind === "link" ? 0o777 : 0o644, size: stat.bytes, mtime: new Date(stat.modifiedMs), dev: 1, ino: stat.inode,
});

/**
 * The files of a command. Each one is asked for when it is used, and the core decides about every request. The core never follows a link, so
 * links are followed here, by asking for the place they lead to as for any other.
 */
export class AskedFiles implements IFileSystem {
  readonly #asks: Asks;
  readonly #largest: number;
  /** For what is `own`, which the shell also writes without waiting. */
  readonly #memory = new InMemoryFs();
  /** The core's sentences about what it refused. Many commands swallow the words of an error. */
  readonly refusals = new Set<string>();

  constructor(asks: Asks, largestFile: number) {
    this.#largest = largestFile;
    this.#asks = (ask, bytes) => {
      try { return asks(ask, bytes); } catch (error) {
        if (error instanceof AskError && error.refusal && this.refusals.size < 10) this.refusals.add(error.refusal);
        throw error;
      }
    };
  }
  // The shell lays out its commands before it runs, and finds these two by their names.
  mkdirSync(path: string, options?: MkdirOptions): void { if (own.test(path)) this.#memory.mkdirSync(path, options); }
  writeFileSync(path: string, content: FileContent): void { if (own.test(path)) this.#memory.writeFileSync(path, content); }

  resolvePath(base: string, path: string): string { return plainPath(path.startsWith("/") ? path : `${base}/${path}`); }
  getAllPaths(): string[] { return []; }

  /** Undefined when nothing is there. ENOTDIR when the way leads through a link or a file. */
  #stat(path: string): EngineStat | undefined { return this.#asks({ type: "ask", what: "stat", path }).value ?? undefined; }
  #led(path: string, link: string): string { return plainPath(link.startsWith("/") ? link : `${above(path)}/${link}`); }
  #linkAt(path: string): string { return this.#asks({ type: "ask", what: "readlink", path }).value; }

  /** The place itself, with every link on the way followed; the last one only if `last`. What is not there stays as it is named. */
  #place(given: string, last = true): { path: string; stat: EngineStat | undefined } {
    let path = plainPath(given);
    let links = 0;
    const follow = (link: string, rest: string) => {
      if (++links > mostLinks) throw failure("ELOOP", given);
      path = plainPath(`${this.#led(link, this.#linkAt(link))}/${rest}`);
    };
    for (;;) {
      if (own.test(path)) return { path, stat: undefined };
      let stat: EngineStat | undefined;
      try { stat = this.#stat(path); } catch (error) {
        if (!(error instanceof AskError) || error.code !== "ENOTDIR") throw error;
        const steps = path.split("/").slice(1);
        const at = steps.findIndex((_, index) => index < steps.length - 1 && this.#stat(`/${steps.slice(0, index + 1).join("/")}`)?.kind !== "folder");
        const link = `/${steps.slice(0, at + 1).join("/")}`;
        if (at < 0 || this.#stat(link)?.kind !== "link") throw failure("ENOTDIR", given);
        follow(link, steps.slice(at + 1).join("/"));
        continue;
      }
      if (stat?.kind !== "link" || !last) return { path, stat };
      follow(path, "");
    }
  }
  #there(given: string, last = true): { path: string; stat: EngineStat } {
    const { path, stat } = this.#place(given, last);
    if (!stat) throw failure("ENOENT", given);
    return { path, stat };
  }

  async exists(path: string): Promise<boolean> {
    if (own.test(plainPath(path))) return this.#memory.exists(path);
    try { const at = this.#place(path); return at.stat !== undefined || (own.test(at.path) && this.#memory.exists(at.path)); } catch { return false; }
  }
  async #seen(given: string, last: boolean): Promise<FsStat> {
    const { path, stat } = this.#place(given, last);
    if (own.test(path)) return last ? this.#memory.stat(path) : this.#memory.lstat(path);
    if (!stat) throw failure("ENOENT", given);
    return shown(stat);
  }
  stat(path: string): Promise<FsStat> { return this.#seen(path, true); }
  lstat(path: string): Promise<FsStat> { return this.#seen(path, false); }
  async realpath(given: string): Promise<string> {
    const { path, stat } = this.#place(given);
    if (own.test(path)) return this.#memory.realpath(path);
    if (!stat) throw failure("ENOENT", given);
    return path;
  }

  async readFileBuffer(given: string): Promise<Uint8Array> {
    const { path, stat } = this.#place(given);
    if (own.test(path)) return this.#memory.readFileBuffer(path);
    if (!stat) throw failure("ENOENT", given);
    if (stat.kind === "folder") throw failure("EISDIR", given);
    if (stat.bytes > this.#largest) throw failure("EFBIG", given);
    const parts: Uint8Array[] = [];
    let length = 0;
    // Until nothing more comes, because the file may have grown.
    for (;;) {
      const { bytes } = this.#asks({ type: "ask", what: "read", path, from: length, length: largestPart });
      length += bytes.length;
      if (length > this.#largest) throw failure("EFBIG", given);
      if (bytes.length) parts.push(bytes);
      if (bytes.length < largestPart) break;
    }
    if (parts.length === 1) return parts[0] as Uint8Array;
    const whole = new Uint8Array(length);
    let at = 0;
    for (const part of parts) { whole.set(part, at); at += part.length; }
    return whole;
  }
  async readFile(path: string, options?: { encoding?: BufferEncoding | null } | BufferEncoding): Promise<string> { return textOf(await this.readFileBuffer(path), encodingOf(options)); }
  async readFileBytes(path: string): ReturnType<NonNullable<IFileSystem["readFileBytes"]>> { return byteText(await this.readFileBuffer(path)) as unknown as Awaited<ReturnType<NonNullable<IFileSystem["readFileBytes"]>>>; }

  /** The core makes missing folders above a file. A shell does not. */
  #needsFolder(path: string, given: string): void {
    const folder = this.#place(above(path)).stat;
    if (!folder) throw failure("ENOENT", given);
    if (folder.kind !== "folder") throw failure("ENOTDIR", given);
  }
  #put(path: string, bytes: Uint8Array, executable?: boolean): void {
    if (bytes.length > this.#largest) throw failure("EFBIG", path);
    this.#asks({ type: "ask", what: "write", path, ...(executable === undefined ? {} : { executable }) }, bytes);
  }
  async writeFile(given: string, content: FileContent, options?: { encoding?: BufferEncoding } | BufferEncoding): Promise<void> {
    const { path, stat } = this.#place(given);
    if (own.test(path)) return this.#memory.writeFile(path, content, options);
    if (stat?.kind === "folder") throw failure("EISDIR", given);
    if (!stat) this.#needsFolder(path, given);
    this.#put(path, bytesOf(content, encodingOf(options)));
  }
  async appendFile(given: string, content: FileContent, options?: { encoding?: BufferEncoding } | BufferEncoding): Promise<void> {
    const { path, stat } = this.#place(given);
    if (own.test(path)) return this.#memory.appendFile(path, content, options);
    const [before, more] = [stat ? await this.readFileBuffer(path) : new Uint8Array(), bytesOf(content, encodingOf(options))];
    if (!stat) this.#needsFolder(path, given);
    const whole = new Uint8Array(before.length + more.length);
    whole.set(before);
    whole.set(more, before.length);
    this.#put(path, whole);
  }

  async mkdir(given: string, options?: MkdirOptions): Promise<void> {
    const { path, stat } = this.#place(given);
    if (own.test(path)) return this.#memory.mkdir(path, options);
    if (stat) {
      if (options?.recursive && stat.kind === "folder") return;
      throw failure("EEXIST", given);
    }
    if (!options?.recursive) this.#needsFolder(path, given);
    this.#asks({ type: "ask", what: "mkdir", path });
  }
  async createExclusive(given: string, options: CreateExclusiveOptions): Promise<void> {
    const { path, stat } = this.#place(given, false);
    if (own.test(path)) throw failure("EPERM", given);
    if (stat) throw failure("EEXIST", given);
    this.#needsFolder(path, given);
    if (options.directory) this.#asks({ type: "ask", what: "mkdir", path });
    else this.#put(path, new Uint8Array(), (options.mode & 0o100) !== 0);
  }

  #entries(path: string) { return this.#asks({ type: "ask", what: "list", path }).value; }
  async readdirWithFileTypes(given: string) {
    const { path, stat } = this.#place(given);
    const inMemory = async () => (await this.#memory.readdir(path)).map((name) => ({ name, isFile: false, isDirectory: true, isSymbolicLink: false }));
    if (own.test(path)) return this.#memory.readdirWithFileTypes(path);
    if (!stat) throw failure("ENOENT", given);
    if (stat.kind !== "folder") throw failure("ENOTDIR", given);
    const found = this.#entries(path).map(({ name, kind }) => ({ name, isFile: kind === "file" || kind === "other", isDirectory: kind === "folder", isSymbolicLink: kind === "link" }));
    return (path === "/" ? [...found, ...await inMemory()] : found).sort((a, b) => (a.name < b.name ? -1 : 1));
  }
  async readdir(path: string): Promise<string[]> { return (await this.readdirWithFileTypes(path)).map((entry) => entry.name); }

  async rm(given: string, options?: RmOptions): Promise<void> {
    const { path, stat } = this.#place(given, false);
    if (own.test(path)) return this.#memory.rm(path, options);
    if (!stat) { if (options?.force) return; throw failure("ENOENT", given); }
    this.#asks({ type: "ask", what: "remove", path, everything: options?.recursive === true });
  }
  async cp(from: string, to: string, options?: CpOptions): Promise<void> {
    const source = this.#place(from);
    if (own.test(source.path)) return this.writeFile(to, await this.#memory.readFileBuffer(source.path));
    if (!source.stat) throw failure("ENOENT", from);
    if (source.stat.kind === "folder" && !options?.recursive) throw failure("EISDIR", from);
    const target = this.#place(to);
    if (own.test(target.path)) return this.#memory.writeFile(target.path, await this.readFileBuffer(source.path));
    if (!target.stat) this.#needsFolder(target.path, to);
    if (inside(target.path, "").startsWith(inside(source.path, ""))) throw failure("EINVAL", to);
    await this.#copy(source.path, source.stat, target.path);
  }
  async #copy(from: string, stat: EngineStat, to: string): Promise<void> {
    if (stat.kind === "link") {
      if (this.#stat(to)) this.#asks({ type: "ask", what: "remove", path: to });
      this.#asks({ type: "ask", what: "link", path: to, to: this.#linkAt(from) });
    } else if (stat.kind === "folder") {
      this.#asks({ type: "ask", what: "mkdir", path: to });
      for (const entry of this.#entries(from)) await this.#copy(inside(from, entry.name), entry, inside(to, entry.name));
    } else this.#put(to, await this.readFileBuffer(from), stat.executable);
  }
  /** The core never puts anything over something else. So what stands there goes only once what is moved has arrived beside it. */
  async mv(given: string, to: string): Promise<void> {
    const source = this.#there(given, false);
    const target = this.#place(to, false);
    if (own.test(target.path)) throw failure("EPERM", to);
    if (source.path === target.path) return;
    if (!target.stat) this.#needsFolder(target.path, to);
    if (topOf(source.path) !== topOf(target.path)) {
      await this.#copy(source.path, source.stat, target.path);
      this.#asks({ type: "ask", what: "remove", path: source.path, everything: true });
      return;
    }
    const move = (path: string, place: string) => void this.#asks({ type: "ask", what: "move", path, to: place });
    if (!target.stat) return move(source.path, target.path);
    if ((target.stat.kind === "folder") !== (source.stat.kind === "folder")) throw failure(target.stat.kind === "folder" ? "EISDIR" : "ENOTDIR", to);
    const beside = inside(above(target.path), `.moving-${Math.random().toString(36).slice(2, 10)}`);
    move(source.path, beside);
    try { this.#asks({ type: "ask", what: "remove", path: target.path }); } catch (error) { move(beside, source.path); throw error; }
    move(beside, target.path);
  }

  async chmod(given: string, mode: number): Promise<void> {
    const { path, stat } = this.#place(given);
    if (own.test(path)) return this.#memory.chmod(path, mode);
    if (!stat) throw failure("ENOENT", given);
    if (stat.kind === "file") this.#asks({ type: "ask", what: "mode", path, executable: (mode & 0o111) !== 0 });
  }
  async symlink(target: string, given: string): Promise<void> {
    const { path, stat } = this.#place(given, false);
    if (own.test(path)) return this.#memory.symlink(target, path);
    if (stat) throw failure("EEXIST", given);
    this.#needsFolder(path, given);
    this.#asks({ type: "ask", what: "link", path, to: target });
  }
  async link(_from: string, to: string): Promise<void> { throw failure("EPERM", to); }
  async readlink(given: string): Promise<string> {
    const { path, stat } = this.#place(given, false);
    if (own.test(path)) return this.#memory.readlink(path);
    if (!stat) throw failure("ENOENT", given);
    if (stat.kind !== "link") throw failure("EINVAL", given);
    return this.#linkAt(path);
  }
  /** The core keeps no time that somebody wishes for. */
  async utimes(given: string): Promise<void> { if (!own.test(plainPath(given))) this.#there(given); }
}

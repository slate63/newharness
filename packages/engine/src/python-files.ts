import { type EngineCode, type EngineStat, type FileAsk, largestPart } from "@newharness/protocol/engine";
import { AskError, type Asks } from "./wire.ts";

/** The parts of Emscripten's file system that this one is hung into. A `mode` is that of Linux, and an error a number of WASI. */
type Node = { name: string; parent: Node; mode: number; mount: { opts: { root: string } }; node_ops: object; stream_ops: object; held?: Held | undefined; open?: number; gone?: boolean };
type Stream = { node: Node; flags: number; position: number; seen?: { from: number; bytes: Uint8Array } | undefined; shared: { count?: number } };
export type EmscriptenFiles = {
  ErrnoError: new (errno: number) => Error;
  createNode(parent: Node | null, name: string, mode: number): Node;
  lookupNode(parent: Node, name: string): Node;
  hashRemoveNode(node: Node): void;
  mount(type: object, options: { root: string }, path: string): unknown;
  unmount(path: string): void;
  mkdirTree(path: string): void;
  chdir(path: string): void;
  streams: (Stream | null | undefined)[];
};
/** The whole content of a file that is being changed. `bytes` has room to grow. */
type Held = { bytes: Uint8Array; size: number; dirty: boolean };

const errno: Record<EngineCode, number> = { ENOENT: 44, EACCES: 2, EROFS: 69, EEXIST: 20, ENOTDIR: 54, EISDIR: 31, ENOTEMPTY: 55, EFBIG: 22, ENOSPC: 51, EINVAL: 28 };
const otherDevice = 75;
const [ofFolder, ofFile, ofLink] = [0o040755, 0o100644, 0o120777];
const modeOf = ({ kind, executable }: EngineStat) => (kind === "folder" ? ofFolder : kind === "link" ? ofLink : executable ? ofFile | 0o111 : ofFile);
/** Only these are worth a sentence to the model. Programs look for things that are not there all the time. */
const told = new Set<EngineCode>(["EACCES", "EROFS", "EFBIG", "ENOSPC"]);

/**
 * The person's folders for Python, by asking the core for everything. A file is read in parts when it is used, and written whole when it is
 * closed or synchronised. Python waits for each answer, so this needs no second thread.
 */
export class PythonFiles {
  readonly #fs: EmscriptenFiles;
  readonly #asks: Asks;
  readonly #largest: number;
  readonly #mounted: string[] = [];
  /** The core's sentences about what it refused, of which Python knows only the number. */
  readonly refusals = new Set<string>();
  constructor(fs: EmscriptenFiles, asks: Asks, largestFile: number) { this.#fs = fs; this.#asks = asks; this.#largest = largestFile; }

  /** Anew before each program, so that nothing is remembered of files that the shell has changed since. Gives the names of the folders. */
  mount(): string[] {
    this.leave();
    this.refusals.clear();
    for (const { name } of this.#ask({ what: "list", path: "/" }).value as { name: string }[]) {
      const path = `/${name}`;
      this.#fs.mkdirTree(path);
      this.#fs.mount({ mount: () => this.#node(null, "/", ofFolder) }, { root: path }, path);
      this.#mounted.push(path);
    }
    return this.#mounted;
  }
  /** Saves what a program has left open, and lets go of the folders. */
  leave(): void {
    for (const stream of this.#fs.streams) if (stream?.node.held && "open" in stream.node) try { this.#save(stream.node); } catch { /* Its sentence is kept. */ }
    this.#fs.chdir("/");
    for (const path of this.#mounted.splice(0)) this.#fs.unmount(path);
  }

  #ask(ask: Omit<FileAsk, "type">, bytes?: Uint8Array) {
    try { return this.#asks({ type: "ask", ...ask }, bytes); } catch (error) {
      if (!(error instanceof AskError)) throw error;
      if (error.refusal && told.has(error.code) && this.refusals.size < 10) this.refusals.add(error.refusal);
      throw new this.#fs.ErrnoError(ask.what === "move" && error.code === "EINVAL" ? otherDevice : errno[error.code]);
    }
  }
  #path(node: Node): string {
    const parts: string[] = [];
    let at = node;
    for (; at.parent !== at; at = at.parent) parts.unshift(at.name);
    return [at.mount.opts.root, ...parts].join("/");
  }
  #at = (parent: Node, name: string) => `${this.#path(parent)}/${name}`;
  #stat(path: string): EngineStat {
    const { value } = this.#ask({ what: "stat", path }) as { value: EngineStat | null };
    if (!value) throw new this.#fs.ErrnoError(errno.ENOENT);
    return value;
  }
  #node(parent: Node | null, name: string, mode: number): Node {
    return Object.assign(this.#fs.createNode(parent, name, mode), { node_ops: this.#nodeOps, stream_ops: this.#streamOps, open: 0 });
  }

  #part(node: Node, from: number, length: number): Uint8Array { return this.#ask({ what: "read", path: this.#path(node), from, length }).bytes; }
  /** Brings the whole file here, because it is to be changed. */
  #hold(node: Node): Held {
    if (node.held) return node.held;
    const { bytes: size } = this.#stat(this.#path(node));
    if (size > this.#largest) throw new this.#fs.ErrnoError(errno.EFBIG);
    const held: Held = { bytes: new Uint8Array(size), size: 0, dirty: false };
    while (held.size < size) {
      const part = this.#part(node, held.size, Math.min(largestPart, size - held.size));
      if (!part.length) break;
      held.bytes.set(part, held.size);
      held.size += part.length;
    }
    return (node.held = held);
  }
  #resize(held: Held, size: number): void {
    if (size > this.#largest) {
      this.refusals.add(`A file can hold at most ${Math.round(this.#largest / 1024 / 1024)} MB.`);
      throw new this.#fs.ErrnoError(errno.EFBIG);
    }
    if (size > held.bytes.length) {
      const grown = new Uint8Array(Math.min(this.#largest, Math.max(size, held.bytes.length * 2, 4096)));
      grown.set(held.bytes.subarray(0, held.size));
      held.bytes = grown;
    } else if (size < held.size) held.bytes.fill(0, size, held.size);
    held.size = size;
    held.dirty = true;
  }
  #save(node: Node): void {
    const { held } = node;
    if (!held?.dirty || node.gone) return;
    held.dirty = false;
    this.#ask({ what: "write", path: this.#path(node) }, held.bytes.subarray(0, held.size));
  }

  readonly #nodeOps = {
    getattr: (node: Node) => {
      const stat = node.gone ? { ...nowhere, bytes: 0 } : this.#stat(this.#path(node));
      const size = node.held ? node.held.size : stat.kind === "folder" ? 4096 : stat.bytes;
      const time = new Date(stat.modifiedMs);
      return { dev: 1, ino: stat.inode, mode: node.gone ? node.mode : modeOf(stat), nlink: 1, uid: 0, gid: 0, rdev: 0, size, atime: time, mtime: time, ctime: new Date(stat.changedMs), blksize: 4096, blocks: Math.ceil(size / 512) };
    },
    /** Nobody can set a time here, which is no reason for a program to fail. */
    setattr: (node: Node, { mode, size }: { mode?: number; size?: number }) => {
      if (mode !== undefined && (node.mode & 0o170000) === (ofFile & 0o170000) && !node.gone && (mode & 0o100) !== (node.mode & 0o100)) {
        this.#ask({ what: "mode", path: this.#path(node), executable: (mode & 0o100) !== 0 });
        node.mode = mode & 0o100 ? node.mode | 0o111 : node.mode & ~0o111;
      }
      if (size === undefined) return;
      const held = size === 0 ? (node.held ??= { bytes: new Uint8Array(), size: 0, dirty: true }) : this.#hold(node);
      this.#resize(held, size);
      // Now, so that a file which may not be changed is refused when it is opened.
      this.#save(node);
      if (!node.open) node.held = undefined;
    },
    lookup: (parent: Node, name: string) => this.#node(parent, name, modeOf(this.#stat(this.#at(parent, name)))),
    mknod: (parent: Node, name: string, mode: number) => {
      const path = this.#at(parent, name);
      const folder = (mode & 0o170000) === (ofFolder & 0o170000);
      if (folder) this.#ask({ what: "mkdir", path });
      else this.#ask({ what: "write", path }, new Uint8Array());
      return this.#node(parent, name, folder ? ofFolder : ofFile);
    },
    /** The core never puts anything over something else, so what stands there goes only once what is moved lies beside it. */
    rename: (node: Node, folder: Node, name: string) => {
      const [from, to] = [this.#path(node), this.#at(folder, name)];
      this.#save(node);
      const move = (path: string, place: string) => void this.#ask({ what: "move", path, to: place });
      if (this.#ask({ what: "stat", path: to }).value) {
        const beside = this.#at(folder, `.moving-${Math.random().toString(36).slice(2, 10)}`);
        move(from, beside);
        try { this.#ask({ what: "remove", path: to }); } catch (error) { move(beside, from); throw error; }
        move(beside, to);
        this.#fs.hashRemoveNode(this.#fs.lookupNode(folder, name));
      } else move(from, to);
      node.name = name;
    },
    unlink: (parent: Node, name: string) => {
      const node = this.#fs.lookupNode(parent, name);
      // A program may go on with a file that it has opened before it removed it.
      if (node.open) this.#hold(node);
      this.#ask({ what: "remove", path: this.#at(parent, name) });
      node.gone = true;
    },
    rmdir: (parent: Node, name: string) => { this.#ask({ what: "remove", path: this.#at(parent, name) }); },
    readdir: (node: Node) => [".", "..", ...(this.#ask({ what: "list", path: this.#path(node) }).value as { name: string }[]).map(({ name }) => name)],
    symlink: (parent: Node, name: string, target: string) => { this.#ask({ what: "link", path: this.#at(parent, name), to: target }); },
    readlink: (node: Node) => this.#ask({ what: "readlink", path: this.#path(node) }).value as string,
  };

  readonly #streamOps = {
    open: ({ node, shared }: Stream) => { node.open = (node.open ?? 0) + 1; shared.count = 1; },
    dup: ({ shared }: Stream) => { shared.count = (shared.count ?? 1) + 1; },
    close: ({ node, shared }: Stream) => {
      shared.count = (shared.count ?? 1) - 1;
      if (shared.count > 0) return;
      node.open = (node.open ?? 1) - 1;
      try { this.#save(node); } finally { if (!node.open && !node.gone) node.held = undefined; }
    },
    fsync: ({ node }: Stream) => { this.#save(node); return 0; },
    read: (stream: Stream, buffer: Uint8Array, offset: number, length: number, position: number): number => {
      const { held } = stream.node;
      if (held) {
        const part = held.bytes.subarray(position, Math.min(held.size, position + length));
        buffer.set(part, offset);
        return part.length;
      }
      const { seen } = stream;
      let at = seen ? position - seen.from : -1;
      // The end of what was seen may not be the end of the file.
      if (!stream.seen || at < 0 || at >= stream.seen.bytes.length) {
        stream.seen = { from: position, bytes: this.#part(stream.node, position, Math.min(largestPart, Math.max(length, 512 * 1024))) };
        at = 0;
      }
      const part = stream.seen.bytes.subarray(at, at + length);
      buffer.set(part, offset);
      return part.length;
    },
    write: (stream: Stream, buffer: Uint8Array, offset: number, length: number, position: number): number => {
      if (!length) return 0;
      const held = this.#hold(stream.node);
      const end = position + length;
      if (end > held.size) this.#resize(held, end);
      held.bytes.set(buffer.subarray(offset, offset + length), position);
      held.dirty = true;
      return length;
    },
    llseek: ({ node, position }: Stream, offset: number, whence: number): number => {
      const to = offset + (whence === 1 ? position : whence === 2 ? node.held?.size ?? this.#stat(this.#path(node)).bytes : 0);
      if (to < 0) throw new this.#fs.ErrnoError(errno.EINVAL);
      return to;
    },
  };
}
const nowhere: EngineStat = { kind: "file", bytes: 0, modifiedMs: 0, changedMs: 0, inode: 0, executable: false };

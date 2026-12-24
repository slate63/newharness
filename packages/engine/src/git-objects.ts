import { createHash } from "node:crypto";
import { expandOid, getConfig, readObject, writeObject } from "isomorphic-git";
import { below, bytesOf, filesFor, type GitFiles, Refusal, textOf, waysTo } from "./git-files.ts";
import { byPath } from "./git-index.ts";

export type TreeEntry = { oid: string; mode: number };
/** Every file of a commit, by its path. */
export type Tree = Map<string, TreeEntry>;
export type Commit = { tree: string; parents: string[]; author: string; email: string; at: number; zone: string; committedAt: number; message: string };

const gitdir = "/.git";
const isOid = (text: string) => /^[0-9a-f]{40}$/.test(text);
export const oidOf = (type: string, bytes: Uint8Array): string => createHash("sha1").update(`${type} ${bytes.length}\0`).update(bytes).digest("hex");
export const letters = (bytes: Uint8Array): string => { let text = ""; for (let at = 0; at < bytes.length; at += 32_768) text += String.fromCharCode(...bytes.subarray(at, at + 32_768)); return text; };
export const bytesOfLetters = (text: string): Uint8Array => Uint8Array.from(text, (letter) => letter.charCodeAt(0));

function commitFrom(bytes: Uint8Array, id: string, isEnd: boolean): Commit {
  const text = letters(bytes);
  const end = text.indexOf("\n\n");
  const head = end < 0 ? text : text.slice(0, end);
  const encoding = /^encoding (\S+)$/m.exec(head)?.[1];
  let decoder: TextDecoder;
  try { decoder = new TextDecoder(encoding, { ignoreBOM: true }); } catch { decoder = new TextDecoder(); }
  const read = (part: string) => decoder.decode(bytesOfLetters(part));
  const who = (kind: string) => new RegExp(`^${kind} (.*?) ?<([^>\\n]*)> ?(\\d+) ([+-]\\d{4})`, "m").exec(head);
  const [author, committer] = [who("author"), who("committer")];
  const tree = /^tree ([0-9a-f]{40})/.exec(head)?.[1];
  if (!tree) throw new Refusal("unavailable", `The commit ${id} cannot be read.`);
  return {
    tree, parents: isEnd ? [] : Array.from(head.matchAll(/^parent ([0-9a-f]{40})$/gm), ([, parent]) => parent as string),
    author: read(author?.[1] ?? ""), email: read(author?.[2] ?? ""), at: Number(author?.[3] ?? 0), zone: author?.[4] ?? "+0000", committedAt: Number(committer?.[3] ?? 0), message: end < 0 ? "" : read(text.slice(end + 2)),
  };
}

/** What git keeps in `.git`: contents, trees and commits by their hash, and names for commits. */
export class GitObjects {
  readonly files: GitFiles;
  readonly #fs: ReturnType<typeof filesFor>;
  readonly #cache = {};
  readonly #commits = new Map<string, Commit>();
  #ends: Set<string>;
  #packed: Map<string, string> | undefined;
  constructor(files: GitFiles) {
    this.files = files;
    this.#fs = filesFor(files);
    this.#ends = new Set(files.readText(".git/shallow")?.split("\n").filter(Boolean));
  }
  /** Commits whose parents were not fetched. */
  get ends(): ReadonlySet<string> { return this.#ends; }
  set ends(ends: ReadonlySet<string>) {
    this.#ends = new Set(ends);
    this.#commits.clear();
    if (ends.size) this.files.write(".git/shallow", bytesOf([...ends].sort().map((oid) => `${oid}\n`).join("")));
    else if (this.isPartial) this.files.remove(".git/shallow");
  }
  get isPartial(): boolean { return this.files.stat(".git/shallow") !== undefined; }
  /** Yes and no as git understands them. */
  async setting(path: string): Promise<string | boolean | undefined> {
    const value: unknown = await getConfig({ fs: this.#fs, gitdir, path });
    if (value === undefined || value === null) return undefined;
    const word = String(value).toLowerCase();
    return ["true", "yes", "on", "1"].includes(word) ? true : ["false", "no", "off", "0", ""].includes(word) ? false : word;
  }

  async read(oid: string): Promise<{ type: string; bytes: Uint8Array }> {
    const found = await readObject({ fs: this.#fs, gitdir, oid, format: "content", cache: this.#cache });
    return { type: found.type as string, bytes: found.object as Uint8Array };
  }
  async has(oid: string): Promise<boolean> {
    try { await this.read(oid); return true; } catch (error) { if ((error as { code?: string }).code === "NotFoundError") return false; throw error; }
  }
  async blob(oid: string): Promise<Uint8Array> { return (await this.read(oid)).bytes; }
  async write(type: "blob" | "tree" | "commit", bytes: Uint8Array): Promise<string> { return writeObject({ fs: this.#fs, gitdir, type, object: bytes, format: "content" }); }
  async commit(oid: string): Promise<Commit> {
    let commit = this.#commits.get(oid);
    if (!commit) this.#commits.set(oid, commit = commitFrom((await this.read(oid)).bytes, oid, this.#ends.has(oid)));
    return commit;
  }
  /** What one folder of a commit holds. */
  *entriesOf(bytes: Uint8Array): Iterable<TreeEntry & { name: string }> {
    for (let at = 0; at < bytes.length;) {
      const [space, end] = [bytes.indexOf(32, at), bytes.indexOf(0, at)];
      if (space < 0 || end < space) throw new Refusal("unavailable", "A folder in this repository cannot be read.");
      yield { mode: Number.parseInt(textOf(bytes.subarray(at, space)), 8), name: textOf(bytes.subarray(space + 1, end)), oid: Array.from(bytes.subarray(end + 1, end + 21), (byte) => byte.toString(16).padStart(2, "0")).join("") };
      at = end + 21;
    }
  }
  /** All files below a tree. */
  async tree(oid: string, folder = "", found: Tree = new Map()): Promise<Tree> {
    for (const { mode, name, oid: its } of this.entriesOf((await this.read(oid)).bytes)) {
      const path = below(folder, name);
      if (mode === 0o40000) await this.tree(its, path, found);
      else {
        if (found.has(path)) throw new Refusal("unavailable", `This commit names ${path} twice, so it is not used here.`);
        found.set(path, { oid: its, mode: mode >> 12 === 8 ? (mode & 0o100 ? 0o100755 : 0o100644) : mode });
      }
    }
    return found;
  }
  async treeOf(commit: string | undefined): Promise<Tree> { return commit ? this.tree((await this.commit(commit)).tree) : new Map(); }
  /** Keeps these files as a tree and gives its hash. */
  async writeTree(files: Tree): Promise<string> {
    type Folder = Map<string, TreeEntry | Folder>;
    const top: Folder = new Map();
    for (const [path, entry] of files) {
      const steps = path.split("/");
      const name = steps.pop() as string;
      let folder = top;
      for (const step of steps) {
        let next = folder.get(step);
        if (!next) folder.set(step, next = new Map());
        if (!(next instanceof Map)) throw new Refusal("unavailable", `Git said: ${path} is below a file. Choose both, or neither.`);
        folder = next;
      }
      if (folder.has(name)) throw new Refusal("unavailable", `Git said: ${path} is both a file and a folder. Choose both, or neither.`);
      folder.set(name, entry);
    }
    const write = async (folder: Folder): Promise<string> => {
      // A folder has its place as if its name ended in a slash.
      const names = [...folder].map(([name, entry]) => ({ name, entry, place: entry instanceof Map ? `${name}/` : name })).sort((a, b) => byPath(a.place, b.place));
      const parts: Uint8Array[] = [];
      for (const { name, entry } of names) {
        const [mode, oid] = entry instanceof Map ? ["40000", await write(entry)] : [entry.mode.toString(8), entry.oid];
        parts.push(bytesOf(`${mode} ${name}\0`), Uint8Array.from(oid.match(/../g) ?? [], (pair) => Number.parseInt(pair, 16)));
      }
      const whole = new Uint8Array(parts.reduce((sum, part) => sum + part.length, 0));
      let at = 0;
      for (const part of parts) { whole.set(part, at); at += part.length; }
      return this.write("tree", whole);
    };
    return write(top);
  }

  #inPack(): Map<string, string> {
    return this.#packed ??= new Map((this.files.readText(".git/packed-refs") ?? "").split("\n").flatMap((line) => { const [, oid, name] = /^([0-9a-f]{40}) (refs\/\S+)$/.exec(line) ?? []; return oid && name ? [[name, oid] as const] : []; }));
  }
  /** The branch that `HEAD` names, as `refs/heads/...`; undefined on no branch. */
  get head(): string | undefined { return /^ref: (refs\/\S+)\s*$/.exec(this.files.readText(".git/HEAD") ?? "")?.[1]; }
  /** What a name stands for: the hash of an object. */
  ref(name: string, depth = 5): string | undefined {
    const text = this.files.readText(`.git/${name}`)?.trim();
    const other = text && /^ref: (.+)$/.exec(text)?.[1];
    if (other) return depth > 0 && other.startsWith("refs/") && !other.includes("..") ? this.ref(other, depth - 1) : undefined;
    return text && isOid(text) ? text : this.#inPack().get(name);
  }
  refs(folder: string): Map<string, string> {
    const names = new Set([...this.#inPack().keys()].filter((name) => name.startsWith(`${folder}/`)));
    const look = (path: string) => { for (const [name, { kind }] of this.files.list(`.git/${path}`) ?? []) if (kind === "folder") look(`${path}/${name}`); else if (kind === "file" && !name.endsWith(".lock")) names.add(`${path}/${name}`); };
    look(folder);
    const found = new Map<string, string>();
    for (const name of [...names].sort(byPath)) { const oid = this.ref(name); if (oid) found.set(name, oid); }
    return found;
  }
  /** Whether a name cannot be had because another needs its place: a/b beside a. */
  blocking(name: string): string | undefined {
    const all = this.refs("refs/heads");
    return waysTo(name).find((folder) => all.has(folder)) ?? [...all.keys()].find((other) => other.startsWith(`${name}/`));
  }
  /** Notes in git's log where a name went. The log of `HEAD` tells the server when the files were changed as a whole. */
  note(name: string, from: string | undefined, to: string, why: string): void {
    const path = `.git/logs/${name}`;
    const line = `${from ?? "0".repeat(40)} ${to} NewHarness <> ${Math.floor(Date.now() / 1000)} +0000\t${why.replace(/\s+/g, " ").trim()}\n`;
    const [old, more] = [this.files.read(path) ?? new Uint8Array(), bytesOf(line)];
    const whole = new Uint8Array(old.length + more.length);
    whole.set(old);
    whole.set(more, old.length);
    this.files.write(path, whole);
  }
  putRef(name: string, to: string): void { this.files.write(`.git/${name}`, bytesOf(`${to}\n`)); }
  setRef(name: string, to: string, why: string): void {
    const from = this.ref(name);
    this.putRef(name, to);
    this.note(name, from, to, why);
  }
  dropRef(name: string): void {
    if (this.#inPack().has(name)) {
      // A line that begins with ^ belongs to the one before it.
      this.files.write(".git/packed-refs", bytesOf((this.files.readText(".git/packed-refs") ?? "").replace(/^[0-9a-f]{40} (.+)\n(?:\^.*\n)?/gm, (all, its) => (its === name ? "" : all))));
      this.#packed = undefined;
    }
    for (const path of [`.git/${name}`, `.git/logs/${name}`]) if (this.files.stat(path)) { this.files.remove(path); this.files.removeEmptyAbove(path, path.slice(0, path.indexOf("refs/") + "refs/heads".length)); }
  }
  setHead(branch: string): void { this.files.write(".git/HEAD", bytesOf(`ref: refs/heads/${branch}\n`)); }

  /** The commit that a name, a hash, the beginning of one, or one of these with `~2` or `^` stands for. */
  async commitOf(text: string): Promise<string | undefined> {
    const [, base = "", steps = ""] = /^(.*?)((?:~\d*|\^\d*)*)$/s.exec(text) ?? [];
    if (!base || base.startsWith("-") || base.split("/").includes("..")) return undefined;
    const name = base === "@" ? "HEAD" : base;
    let oid: string | undefined = isOid(name) ? name : undefined;
    for (const place of oid ? [] : ["", "refs/", "refs/tags/", "refs/heads/", "refs/remotes/"]) if ((oid = this.ref(place + name))) break;
    oid ??= this.ref(`refs/remotes/${name}/HEAD`);
    try {
      if (!oid && /^[0-9a-f]{4,39}$/.test(name)) oid = await expandOid({ fs: this.#fs, gitdir, oid: name, cache: this.#cache });
      for (let left = 10; oid && left > 0; left--) {
        const { type, bytes } = await this.read(oid);
        if (type === "commit") break;
        oid = type === "tag" ? /^object ([0-9a-f]{40})/.exec(letters(bytes))?.[1] : undefined;
      }
      for (const [, sign, digits] of steps.matchAll(/([~^])(\d*)/g)) {
        const count = digits ? Number(digits) : 1;
        if (sign === "^") oid = oid && (count ? (await this.commit(oid)).parents[count - 1] : oid);
        else for (let left = count; oid && left > 0; left--) oid = (await this.commit(oid)).parents[0];
      }
      return oid;
    } catch (error) {
      if (["NotFoundError", "AmbiguousError"].includes((error as { code?: string }).code ?? "")) return undefined;
      throw error;
    }
  }
}

const [left, right, old] = [1, 2, 4] as const;
/** Goes back from both sides, the newest commit first, until everything that is left was reached from both. */
export async function compare(objects: GitObjects, ours: string[], theirs: string[]): Promise<{ onlyOurs: number; onlyTheirs: number; reaches: (commit: string) => boolean; common: string[] }> {
  const marks = new Map<string, number>();
  const queue: { oid: string; at: number }[] = [];
  const add = async (oid: string, mark: number) => {
    const before = marks.get(oid) ?? 0;
    if ((before & mark) === mark) return;
    marks.set(oid, before | mark);
    if (queue.some((each) => each.oid === oid)) return;
    const { committedAt: at } = await objects.commit(oid);
    let place = queue.length;
    while (place > 0 && (queue[place - 1] as { at: number }).at < at) place--;
    queue.splice(place, 0, { oid, at });
  };
  for (const oid of ours) await add(oid, left);
  for (const oid of theirs) await add(oid, right);
  const common = new Set<string>();
  while (queue.some(({ oid }) => !((marks.get(oid) as number) & old))) {
    const { oid } = queue.shift() as { oid: string };
    let mark = marks.get(oid) as number;
    if ((mark & (left | right)) === (left | right)) { if (!(mark & old)) common.add(oid); mark |= old; }
    for (const parent of (await objects.commit(oid)).parents) await add(parent, mark);
  }
  const all = [...marks.values()];
  return {
    onlyOurs: all.filter((mark) => (mark & (left | right)) === left).length, onlyTheirs: all.filter((mark) => (mark & (left | right)) === right).length,
    reaches: (commit) => ((marks.get(commit) ?? 0) & right) !== 0, common: [...common].filter((oid) => !((marks.get(oid) as number) & old)),
  };
}

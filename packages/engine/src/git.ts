/** The server's own git where there is no command sandbox: one job on one workspace, with its files asked for one by one. No program is started, and no hook. */
import type { EngineStart, GitJob, GitResult } from "@newharness/protocol/engine";
import { gitSays } from "@newharness/protocol/engine";
import { textDiff } from "./git-diff.ts";
import { above, below, bytesOf, GitFiles, isSafePath, Refusal, textOf, waysTo } from "./git-files.ts";
import { byPath, entryOf, type IndexEntry, isFile, isLink, isRepository, isUntouched, modeOf, notHere, onlyAnnounced, parseIndex, writeIndex } from "./git-index.ts";
import { bytesOfLetters, type Commit, compare, GitObjects, letters, oidOf, type Tree, type TreeEntry } from "./git-objects.ts";
import { Remote } from "./git-remote.ts";
import { Attributes, Ignored } from "./git-rules.ts";
import { needKnown, runWords } from "./git-words.ts";
import { AskError, type Asks } from "./wire.ts";

const longestDiff = 400_000;
const mostDiffs = 64 * 1024 * 1024;
const temporary = /(^|\/)\.nh-[0-9a-f]{12}\.tmp$/;
const known = new Set(["noop", "partialclone", "worktreeconfig", "preciousobjects", "objectformat"]);

type Seen = {
  /** What stands in the place of each file that git knows. */
  tracked: Map<string, ReturnType<GitFiles["stat"]>>;
  /** Files and links that git does not know and that are not ignored. */
  fresh: string[];
  /** How many lines git would write for them: one for a folder that is new as a whole. */
  freshLines: number;
};

/** `head`: the lines above the differences, where these are not shown. The core does not take it over. */
export type Change = GitResult<"diff">[number] & { head: string };

export class Repository {
  readonly files: GitFiles;
  readonly objects: GitObjects;
  readonly #ignored: Ignored;
  readonly #ends: string | boolean | undefined;
  readonly #modes: boolean;
  readonly #here: Attributes;
  #entries: IndexEntry[] | undefined;
  /** Names in the folder that may not change now, with everything below them. The core refuses them as well, but only one by one. */
  closed: readonly string[] = [];
  private constructor(files: GitFiles, objects: GitObjects, ends: string | boolean | undefined, modes: boolean) {
    this.files = files; this.objects = objects; this.#ends = ends; this.#modes = modes; this.#ignored = new Ignored(files);
    this.#here = this.#attributes((path) => files.readText(path));
  }
  static async open(files: GitFiles): Promise<Repository> {
    const objects = new GitObjects(files);
    const config = files.readText(".git/config") ?? "";
    // What a repository says it needs, a program that does not know it must not touch.
    const needs = /^\s*\[extensions\]\s*$([^[]*)/im.exec(config)?.[1]?.match(/^\s*[a-z]+/gim)?.map((name) => name.trim().toLowerCase()) ?? [];
    if (needs.some((name) => !known.has(name)) || /^\s*objectformat\s*=\s*(?!sha1\s*$)/im.test(config)) throw new Refusal("unavailable", "This repository is kept in a form that the built-in git does not know.");
    return new Repository(files, objects, await objects.setting("core.autocrlf"), await objects.setting("core.filemode") !== false);
  }
  #attributes(read: (path: string) => string | undefined): Attributes { return new Attributes(read, this.#ends); }
  isShown(path: string): boolean { return this.#here.isShown(path); }

  get entries(): IndexEntry[] {
    if (!this.#entries) { const bytes = this.files.read(".git/index"); this.#entries = bytes ? parseIndex(bytes) : []; }
    return this.#entries;
  }
  set entries(entries: IndexEntry[]) { this.#entries = entries; this.files.write(".git/index", writeIndex(entries)); }

  /** Looks through the folder. Repositories inside it are passed over. */
  look(): Seen {
    const known = new Map(this.entries.map(({ path, mode }) => [path, mode]));
    const folders = new Set([...known.keys()].flatMap(waysTo));
    const seen: Seen = { tracked: new Map(), fresh: [], freshLines: 0 };
    /** `outside`: git knows nothing in this folder. */
    const visit = (folder: string, isIgnored: boolean, outside: boolean) => {
      for (const [name, stat] of this.files.list(folder) ?? []) {
        if (name === ".git") continue;
        const path = below(folder, name);
        const mode = known.get(path);
        if (mode === isRepository) continue;
        if (stat.kind !== "folder") {
          if (mode !== undefined) seen.tracked.set(path, stat);
          else if (!isIgnored && stat.kind !== "other" && !temporary.test(path) && !this.#ignored.has(path, false)) { seen.fresh.push(path); if (!outside) seen.freshLines++; }
          continue;
        }
        const left = isIgnored || this.#ignored.has(path, true);
        if (folders.has(path)) { visit(path, left, false); continue; }
        if (left) continue;
        if (this.files.list(path)?.has(".git")) { if (!outside) seen.freshLines++; continue; }
        const before = seen.fresh.length;
        visit(path, false, true);
        // Git does not count a folder that stands where it knows a file.
        if (!outside && mode === undefined && (seen.fresh.length > before || this.#holdsRepository(path))) seen.freshLines++;
      }
    };
    visit("", false, false);
    seen.fresh.sort(byPath);
    return seen;
  }
  #holdsRepository(folder: string): boolean {
    for (const [name, { kind }] of this.files.list(folder) ?? []) if (kind === "folder") { const path = below(folder, name); if (!this.#ignored.has(path, true) && (this.files.list(path)?.has(".git") || this.#holdsRepository(path))) return true; }
    return false;
  }

  /** A file or link as git would keep it. */
  async content(path: string, stat: NonNullable<ReturnType<GitFiles["stat"]>>, before?: string): Promise<Uint8Array> {
    if (stat.kind === "link") return bytesOf(this.files.readLink(path));
    const bytes = this.files.read(path);
    if (!bytes) throw new Refusal("conflict", `${path} changed meanwhile. Try again.`);
    const old = before && /\r\n/.test(letters(bytes)) ? await this.objects.blob(before).catch(() => undefined) : undefined;
    return this.#here.kept(path, bytes, () => old);
  }
  #modeOf(path: string, stat: NonNullable<ReturnType<GitFiles["stat"]>>, before?: number): number { const mode = modeOf(stat); return !this.#modes && mode !== isLink && before !== undefined && before !== isLink ? before : mode; }
  /** What a file that git knows is now, without reading it when it is surely the same. */
  async now(entry: IndexEntry, stat: NonNullable<ReturnType<GitFiles["stat"]>>): Promise<TreeEntry> {
    const mode = this.#modeOf(entry.path, stat, entry.mode);
    const written = this.files.stat(".git/index")?.modifiedMs ?? 0;
    if (!(entry.extended & onlyAnnounced) && (mode === isLink) === (entry.mode === isLink) && isUntouched(entry, stat, written)) return { oid: entry.oid, mode };
    return { oid: oidOf("blob", await this.content(entry.path, stat, entry.oid)), mode };
  }

  /** Each file that differs from the last commit, as git's two letters: in the list, and in the folder. */
  async letters(seen: Seen): Promise<{ path: string; staged: string; now: string }[]> {
    const last = await this.objects.treeOf(await this.objects.commitOf("HEAD"));
    const found = new Map<string, { staged: string; now: string }>();
    const paths = new Set<string>();
    for (const entry of this.entries) {
      const { path } = entry;
      paths.add(path);
      if (entry.stage) { found.set(path, { staged: "U", now: "U" }); continue; }
      if (entry.mode === isRepository) continue;
      const [before, stat] = [last.get(path), seen.tracked.get(path)];
      const isAnnounced = (entry.extended & onlyAnnounced) !== 0;
      const staged = isAnnounced ? " " : !before ? "A" : before.oid !== entry.oid || before.mode !== entry.mode ? "M" : " ";
      let now = " ";
      if (entry.assumed || (!stat && entry.extended & notHere)) now = " ";
      else if (!stat) now = "D";
      else if (isAnnounced) now = "A";
      // Git takes another length for a change, also where only the ends of lines differ.
      else if (entry.bytes && entry.bytes !== stat.bytes % 2 ** 32) now = "M";
      else { const its = await this.now(entry, stat); if (its.oid !== entry.oid || its.mode !== entry.mode) now = "M"; }
      if (staged !== " " || now !== " ") found.set(path, { staged, now });
    }
    for (const [path, { mode }] of last) if (!paths.has(path) && mode !== isRepository) found.set(path, { staged: "D", now: " " });
    return [...found].map(([path, both]) => ({ path, ...both })).sort((a, b) => byPath(a.path, b.path));
  }
  async status(): Promise<GitResult<"status">> {
    const seen = this.look();
    const found = new Map<string, "new" | "changed" | "deleted">();
    for (const { path, staged, now } of await this.letters(seen)) {
      if (staged === "A" && now === "D") continue;
      found.set(path, staged === "U" ? "changed" : now === "D" || (staged === "D" && now === " ") ? "deleted" : staged === "A" || now === "A" ? "new" : "changed");
    }
    // Taken out of git's list, and there all the same.
    for (const path of seen.fresh) found.set(path, found.has(path) ? "changed" : "new");
    return [...found].map(([path, state]) => ({ path, state }));
  }

  async state(hosted: boolean): Promise<GitResult<"state">> {
    const seen = this.look();
    const { objects } = this;
    const { head } = objects;
    const branch = head?.replace(/^refs\/heads\//, "") ?? "(detached)";
    const changed = (await this.letters(seen)).length + seen.freshLines;
    const commit = await objects.commitOf("HEAD");
    let [ahead, behind] = [0, 0];
    if (hosted && head && commit) {
      const theirs = objects.ref(`refs/remotes/origin/${branch}`);
      // One the host does not have is all to push.
      const { onlyOurs, onlyTheirs } = await compare(objects, [commit], theirs ? [theirs] : [...objects.refs("refs/remotes/origin").values()]);
      [ahead, behind] = [onlyOurs, theirs ? onlyTheirs : 0];
    }
    return { branch, changed, ahead, behind, partial: objects.isPartial };
  }
  async branches(): Promise<GitResult<"branches">> {
    const all: { ref: string; at: number }[] = [];
    for (const [ref, oid] of [...this.objects.refs("refs/heads"), ...this.objects.refs("refs/remotes/origin")]) all.push({ ref, at: (await this.objects.commit(oid)).committedAt });
    const found = new Map<string, boolean>();
    for (const { ref } of all.toSorted((a, b) => b.at - a.at || byPath(a.ref, b.ref))) {
      const local = ref.startsWith("refs/heads/");
      const name = ref.slice(local ? "refs/heads/".length : "refs/remotes/origin/".length);
      if (local || !found.has(name)) found.set(name, local);
    }
    return [...found].map(([name, local]) => ({ name, local }));
  }
  /** The commits that lead to the present one, the newest first. */
  async *history(): AsyncGenerator<{ id: string; commit: Commit }> {
    const head = await this.objects.commitOf("HEAD");
    const queue = head ? [{ id: head, commit: await this.objects.commit(head) }] : [];
    const met = new Set([head]);
    while (queue.length) {
      const { id, commit } = queue.shift() as (typeof queue)[number];
      yield { id, commit };
      for (const parent of commit.parents) if (!met.has(parent)) {
        met.add(parent);
        const its = await this.objects.commit(parent);
        let place = queue.length;
        while (place > 0 && (queue[place - 1] as (typeof queue)[number]).commit.committedAt < its.committedAt) place--;
        queue.splice(place, 0, { id: parent, commit: its });
      }
    }
  }
  async log(limit: number): Promise<GitResult<"log">> {
    const found: GitResult<"log"> = [];
    if (limit) for await (const { id, commit } of this.history()) {
      const { author, at, zone, message } = commit;
      const minutes = (zone.startsWith("-") ? -1 : 1) * (Number(zone.slice(1, 3)) * 60 + Number(zone.slice(3)));
      const here = new Date((at + minutes * 60) * 1000).toISOString().slice(0, 19);
      found.push({ id, author, at: here + (minutes === 0 ? "Z" : `${zone.slice(0, 3)}:${zone.slice(3)}`), subject: subjectOf(message) });
      if (found.length === limit) break;
    }
    return found;
  }

  async needCommit(ref: string): Promise<string> {
    const commit = await this.objects.commitOf(ref);
    if (!commit) throw new Refusal("not-found", gitSays.noCommit);
    return commit;
  }
  async diff(from: string, to: string | null, fromAncestor: boolean): Promise<GitResult<"diff">> {
    let start = await this.needCommit(from);
    const end = to === null ? null : await this.needCommit(to);
    if (fromAncestor) {
      const [common] = (await compare(this.objects, [start], [end ?? await this.needCommit("HEAD")])).common;
      if (!common) throw new Refusal("not-found", gitSays.noneInCommon);
      start = common;
    }
    const before = await this.objects.treeOf(start);
    if (end) return this.changes(before, await this.objects.treeOf(end));
    const { tree, fresh } = await this.folder(true);
    return this.changes(before, tree, fresh);
  }
  /** What git has put forward for the next commit. Of a file in conflict, our side. */
  get forward(): Tree { return new Map(this.entries.filter(({ stage, extended }) => (stage === 0 || stage === 2) && !(extended & onlyAnnounced)).map(({ path, oid, mode }) => [path, { oid, mode }])); }
  /** The files as they are now. `fresh`: what is in those that git does not know, if they are wanted. */
  async folder(withFresh: boolean): Promise<{ tree: Tree; fresh: Map<string, Uint8Array> }> {
    const tree: Tree = new Map();
    const fresh = new Map<string, Uint8Array>();
    const seen = this.look();
    for (const entry of this.entries) {
      const stat = seen.tracked.get(entry.path);
      if (entry.mode === isRepository || (!stat && entry.extended & notHere) || entry.assumed) tree.set(entry.path, entry);
      else if (stat) tree.set(entry.path, await this.now(entry, stat));
    }
    if (withFresh) for (const path of seen.fresh) { const stat = this.files.stat(path); if (stat) { const bytes = await this.content(path, stat); fresh.set(path, bytes); tree.set(path, { oid: oidOf("blob", bytes), mode: modeOf(stat) }); } }
    return { tree, fresh };
  }
  /** What differs between two states. `fresh`: given when the second is what stands in the folder. */
  async changes(before: Tree, after: Tree, fresh?: ReadonlyMap<string, Uint8Array>): Promise<Change[]> {
    const read = async (path: string, entry: TreeEntry | undefined, isNow: boolean): Promise<Uint8Array> => {
      if (!entry) return new Uint8Array();
      if (entry.mode === isRepository) return bytesOf(`Subproject commit ${entry.oid}\n`);
      const stat = isNow && fresh ? this.files.stat(path) : undefined;
      return fresh?.get(path) ?? (stat ? this.content(path, stat, this.entries.find((each) => each.path === path)?.oid) : this.objects.blob(entry.oid));
    };
    const changes: Change[] = [];
    let shown = 0;
    for (const path of [...new Set([...before.keys(), ...after.keys()])].sort(byPath)) {
      const [old, now] = [before.get(path), after.get(path)];
      if (old && now && old.oid === now.oid && old.mode === now.mode) continue;
      const [was, is] = [await read(path, old, false), await read(path, now, true)];
      const binary = !this.isShown(path) || [was, is].some((bytes) => bytes.subarray(0, 8000).includes(0));
      // A file that became a link, or the other way round, is shown as one that went and one that came.
      const parts = old && now && old.mode >> 12 !== now.mode >> 12 ? [patch(path, old, undefined, was, new Uint8Array()), patch(path, undefined, now, new Uint8Array(), is)] : [binary ? { text: "", added: 0, removed: 0 } : patch(path, old, now, was, is)];
      const diff = binary || shown > mostDiffs ? "" : textOf(bytesOfLetters(parts.map(({ text }) => text).join(""))).slice(0, longestDiff);
      shown += diff.length;
      const sum = (what: "added" | "removed") => (binary ? 0 : parts.reduce((total, part) => total + part[what], 0));
      changes.push({ path, status: !old ? "added" : !now ? "deleted" : "modified", added: sum("added"), removed: sum("removed"), binary, diff, head: diff ? "" : patch(path, old, now, new Uint8Array(), new Uint8Array()).text });
    }
    return changes;
  }

  async commit({ message, author, paths }: Extract<GitJob, { do: "commit" }>): Promise<string> {
    const states = new Map((await this.status()).map(({ path, state }) => [path, state]));
    const unknown = paths.find((path) => !states.has(path));
    if (unknown !== undefined) throw new Refusal("conflict", gitSays.unchanged(unknown));
    const parent = await this.objects.commitOf("HEAD");
    const files = await this.objects.treeOf(parent);
    const entries = new Map(this.entries.map((entry) => [entry.path, entry]));
    const chosen = [...new Set(paths)];
    // What is gone goes first: a file can stand where a folder was.
    for (const path of chosen) if (states.get(path) === "deleted") { files.delete(path); entries.delete(path); }
    for (const path of chosen) {
      if (states.get(path) === "deleted") continue;
      const stat = this.files.stat(path);
      if (!stat) throw new Refusal("conflict", gitSays.unchanged(path));
      const oid = await this.objects.write("blob", await this.content(path, stat, entries.get(path)?.oid));
      const mode = this.#modeOf(path, stat, entries.get(path)?.mode);
      files.set(path, { oid, mode });
      entries.set(path, entryOf(path, oid, mode, stat));
    }
    return this.record(files, message, author, [...entries.values()]);
  }
  /** Makes a commit of these files on the present branch. `entries`: git's list as it is afterwards, when it changes. */
  async record(files: Tree, message: string, author: { name: string; email: string }, entries?: IndexEntry[]): Promise<string> {
    const parent = await this.objects.commitOf("HEAD");
    const tree = await this.objects.writeTree(files);
    if (parent && (await this.objects.commit(parent)).tree === tree) throw new Refusal("unavailable", gitSays.git("nothing to commit, working tree clean"));
    const text = message.split("\n").map((line) => line.trimEnd()).join("\n").replace(/\n{3,}/g, "\n\n").replace(/^\n+|\n+$/g, "");
    const plain = (part: string) => part.replace(/[<>\n\0]/g, "").trim();
    const who = `${plain(author.name)} <${plain(author.email)}> ${Math.floor(Date.now() / 1000)} +0000`;
    const commit = await this.objects.write("commit", bytesOf(`tree ${tree}\n${parent ? `parent ${parent}\n` : ""}author ${who}\ncommitter ${who}\n\n${text}\n`));
    if (entries) this.entries = entries;
    const why = `commit${parent ? "" : " (initial)"}: ${text.split("\n")[0]}`;
    const { head } = this.objects;
    if (head) this.objects.setRef(head, commit, why); else this.files.write(".git/HEAD", bytesOf(`${commit}\n`));
    this.objects.note("HEAD", parent, commit, why);
    return commit;
  }

  /** Puts these files forward for the next commit as they are now, also those that are gone. */
  async stage(paths: readonly string[]): Promise<void> {
    const old = new Map(this.entries.map((entry) => [entry.path, entry]));
    const next: IndexEntry[] = [];
    for (const path of paths) {
      const stat = this.files.stat(path);
      if (!stat || stat.kind === "folder") continue;
      const before = old.get(path);
      next.push(entryOf(path, await this.objects.write("blob", await this.content(path, stat, before?.oid)), this.#modeOf(path, stat, before?.mode), stat));
    }
    const [chosen, files, folders] = [new Set(paths), new Set(next.map(({ path }) => path)), new Set(next.flatMap(({ path }) => waysTo(path)))];
    // A file cannot stand where a folder does.
    this.entries = [...this.entries.filter(({ path }) => !chosen.has(path) && !folders.has(path) && !waysTo(path).some((folder) => files.has(folder))), ...next];
  }
  /** Takes back what was put forward. The files stay as they are. */
  async unstage(paths: readonly string[]): Promise<void> {
    const last = await this.objects.treeOf(await this.objects.commitOf("HEAD"));
    const chosen = new Set(paths);
    const next = paths.flatMap((path) => { const before = last.get(path); return before ? [this.entries.find((entry) => entry.path === path && entry.stage === 0 && entry.oid === before.oid && entry.mode === before.mode) ?? entryOf(path, before.oid, before.mode)] : []; });
    this.entries = [...this.entries.filter(({ path }) => !chosen.has(path)), ...next];
  }
  /** Gives files the content that git's list has for them. */
  async restore(paths: readonly string[]): Promise<void> {
    const { forward } = this;
    const wanted = paths.flatMap((path) => { const entry = forward.get(path); return entry && entry.mode !== isRepository ? [{ path, entry }] : []; });
    this.#needOpen(paths);
    for (const { path } of wanted) {
      const inTheWay = [...waysTo(path).filter((folder) => { const stat = this.files.stat(folder); return stat && stat.kind !== "folder"; }), ...(this.files.stat(path)?.kind === "folder" ? [path] : [])][0];
      if (inTheWay !== undefined) throw new Refusal("conflict", `${inTheWay} is in the way of ${path}. Move or remove it first.`);
    }
    for (const { path, entry: { oid, mode } } of wanted) {
      const stat = this.files.stat(path);
      const bytes = await this.objects.blob(oid);
      if (stat && (stat.kind === "link" || mode === isLink)) this.files.remove(path);
      if (mode === isLink) this.files.link(path, textOf(bytes)); else this.files.write(path, this.#here.shown(path, bytes), mode !== isFile);
    }
  }
  ignores(path: string): boolean { return waysTo(path).some((folder) => this.#ignored.has(folder, true)) || this.#ignored.has(path, this.files.stat(path)?.kind === "folder"); }
  #needOpen(paths: Iterable<string>): void {
    for (const path of paths) if (this.closed.some((name) => path === name || path.startsWith(`${name}/`))) throw new Refusal("unavailable", `This would change ${path}, which is protected. Ask the user to do it.`);
  }

  /** Copies a branch out of another repository. Nothing names what was copied until all of it is there. */
  async takeBranch(name: string, from: GitObjects): Promise<string> {
    const { objects } = this;
    const ref = `refs/heads/${name}`;
    if (objects.ref(ref) || objects.ref(`refs/remotes/origin/${name}`)) throw new Refusal("conflict", gitSays.taken(name));
    const other = objects.blocking(ref);
    if (other) throw new Refusal("conflict", gitSays.taken(other.replace(/^refs\/heads\//, "")));
    const tip = from.ref(ref);
    if (!tip) throw new Refusal("not-found", gitSays.noBranch(name));
    const wanted: string[] = [], met = new Set<string>(), ends = new Set(objects.ends);
    for (const queue = [tip]; queue.length;) {
      const commit = queue.pop() as string;
      if (met.has(commit) || await objects.has(commit)) continue;
      met.add(commit);
      wanted.push(commit);
      // What came before it was not fetched there either.
      if (from.ends.has(commit)) ends.add(commit);
      queue.push(...(await from.commit(commit)).parents);
    }
    const taken = new Set<string>();
    const take = async (oid: string): Promise<void> => {
      if (taken.has(oid) || await objects.has(oid)) return;
      const { type, bytes } = await from.read(oid);
      if (type === "tree") for (const { mode, oid: its } of from.entriesOf(bytes)) if (mode !== 0o160000) await take(its);
      if (type !== "tree" && type !== "blob") throw new Refusal("unavailable", "A folder in this repository cannot be read.");
      await objects.write(type, bytes);
      taken.add(oid);
    };
    // The oldest first, and each after its files, so that whatever is there is whole.
    for (const commit of wanted.reverse()) { await take((await from.commit(commit)).tree); await objects.write("commit", (await from.read(commit)).bytes); }
    if (ends.size > objects.ends.size) objects.ends = ends;
    objects.setRef(ref, tip, "branch: Taken from a copy");
    return tip;
  }
  async switchTo(name: string, make: boolean, from?: { commit: string; known: string | null }): Promise<null> {
    const { objects } = this;
    const own = objects.ref(`refs/heads/${name}`);
    const start = await objects.commitOf("HEAD");
    const place = objects.head?.replace(/^refs\/heads\//, "") ?? start ?? "HEAD";
    const blocked = own ? undefined : objects.blocking(`refs/heads/${name}`);
    const needRoom = () => { if (blocked) throw new Refusal("unavailable", gitSays.git(`fatal: cannot lock ref 'refs/heads/${name}': '${blocked}' exists; cannot create 'refs/heads/${name}'`)); };
    if (!from) {
      const onHost = objects.ref(`refs/remotes/origin/${name}`);
      if (make && (own || onHost)) throw new Refusal("conflict", gitSays.taken(name));
      if (!make && !own && !onHost) throw new Refusal("not-found", gitSays.noBranch(name));
      if (make) {
        needRoom();
        if (start) objects.setRef(`refs/heads/${name}`, start, "branch: Created from HEAD");
        objects.setHead(name);
        if (start) objects.note("HEAD", start, start, `checkout: moving from ${place} to ${name}`);
        return null;
      }
      from = { commit: await this.needCommit(own ?? onHost as string), known: own ?? null };
    } else if ((await objects.commitOf(from.commit)) !== from.commit) throw new Refusal("not-found", gitSays.notFetched);
    const { commit, known } = from;
    await this.#needCommitted(start);
    if (own && own !== commit && own !== known && !(await compare(objects, [own], [commit])).reaches(own)) throw new Refusal("conflict", gitSays.ownCommits(name));
    needRoom();
    await this.replace(await objects.treeOf(start), await objects.treeOf(commit), name, "switch");
    // The branch moves only once the files are there, so a refusal leaves both as they were.
    if (own !== commit) {
      objects.setRef(`refs/heads/${name}`, commit, own ? `branch: Reset to ${commit}` : `branch: Created from ${commit}`);
      if (place === name) objects.note("HEAD", own, commit, `branch: Reset to ${commit}`);
    }
    objects.setHead(name);
    objects.note("HEAD", start, commit, `checkout: moving from ${place} to ${name}`);
    return null;
  }
  async #needCommitted(start: string | undefined): Promise<void> {
    const changed = (await this.letters(this.look())).length;
    if (changed) throw new Refusal("conflict", gitSays.uncommitted(changed));
    // Between branches, commits that no branch holds would be out of reach afterwards.
    if (this.objects.head || !start) return;
    const tips: string[] = [];
    for (const folder of ["refs/heads", "refs/remotes", "refs/tags"]) for (const oid of this.objects.refs(folder).values()) { const tip = await this.objects.commitOf(oid); if (tip) tips.push(tip); }
    if (!(await compare(this.objects, [start], tips)).reaches(start)) throw new Refusal("conflict", gitSays.onNoBranch);
  }
  /** Everything below a folder, also what is ignored. */
  *#all(folder: string): Iterable<string> {
    for (const [name, { kind }] of this.files.list(folder) ?? []) if (kind === "folder") yield* this.#all(below(folder, name)); else yield below(folder, name);
  }
  /**
   * Puts the files of another commit there. Everything that could stand in the way is looked at before the first of them is touched.
   * Before a switch all is committed; a merge leaves alone what the other commit does not change.
   */
  async replace(old: Tree, next: Tree, name: string, why: "switch" | "merge" | "clone"): Promise<void> {
    if (this.entries.some(({ extended }) => extended & notHere)) throw new Refusal("unavailable", "This workspace shows only a part of its files (sparse checkout), which the built-in git cannot change as a whole.");
    for (const path of next.keys()) if (!isSafePath(path) || waysTo(path).some((folder) => next.has(folder))) throw new Refusal("unavailable", gitSays.git(`error: invalid path '${path}'`));
    const kept = new Map(this.entries.map((entry) => [entry.path, entry]));
    for (const { path, mode } of this.entries) {
      if (mode !== isRepository || !this.files.list(path)?.size) continue;
      if ([...waysTo(path), path].some((each) => { const there = next.get(each); return there && there.mode !== isRepository; })) throw new Refusal("conflict", gitSays.repositoryInside(path, name));
    }
    const gone = [...old].filter(([path, { mode }]) => mode !== isRepository && !next.has(path)).map(([path]) => path);
    const leaving = new Set(gone);
    const changed = [...next].filter(([path, { oid, mode }]) => { const before = old.get(path); return !before || before.oid !== oid || before.mode !== mode; });
    const touched = new Set([...changed.map(([path]) => path), ...gone]);
    this.#needOpen(touched);
    const [inTheWay, folders] = [new Set<string>(), new Set<string>()];
    for (const path of next.keys()) {
      if (old.has(path)) continue;
      const other = waysTo(path).find((folder) => { const stat = this.files.stat(folder); return stat && stat.kind !== "folder"; });
      if (other) { if (!leaving.has(other)) inTheWay.add(other); continue; }
      const stat = this.files.stat(path);
      if (stat && stat.kind !== "folder") inTheWay.add(path);
      else if (stat && next.get(path)?.mode !== isRepository) for (const each of this.#all(path)) if (!leaving.has(each)) { folders.add(path); break; }
    }
    const list = (paths: Set<string>) => [...paths].sort(byPath).map((path) => `\t${path}\n`).join("");
    if (why === "merge") {
      const own = new Set((await this.letters(this.look())).filter(({ path }) => touched.has(path) && old.has(path)).map(({ path }) => path));
      if (own.size) throw new Refusal("unavailable", gitSays.git(`error: Your local changes to the following files would be overwritten by merge:\n${list(own)}Please commit your changes or stash them before you merge.\nAborting`));
    }
    if (inTheWay.size) throw new Refusal("unavailable", gitSays.git(`error: The following untracked working tree files would be overwritten by checkout:\n${list(inTheWay)}Please move or remove them before you ${why === "merge" ? "merge" : "switch branches"}.\nAborting`));
    if (folders.size) throw new Refusal("unavailable", gitSays.git(`error: Updating the following directories would lose untracked files in them:\n${list(folders)}\nAborting`));

    // Read before anything is written, so that a content that is not here stops it in time. A clone that fails leaves nothing anyway.
    if (why !== "clone") for (const [, { oid, mode }] of changed) if (mode !== isRepository) await this.objects.blob(oid);
    const rules = new Map<string, string>();
    for (const [path, { oid, mode }] of next) if (/(^|\/)\.gitattributes$/.test(path) && mode !== isLink) rules.set(path, textOf(await this.objects.blob(oid)));
    const attributes = this.#attributes((path) => rules.get(path));
    for (const path of gone) if (this.files.stat(path)) { this.files.remove(path); this.files.removeEmptyAbove(path); }
    for (const [path, { oid, mode }] of changed) {
      const stat = this.files.stat(path);
      if (stat?.kind === "folder" && mode !== isRepository) this.#clear(path);
      else if (stat && (stat.kind === "link" || mode === isLink || mode === isRepository)) this.files.remove(path);
      if (mode === isRepository) this.files.makeFolder(path);
      else if (mode === isLink) this.files.link(path, textOf(await this.objects.blob(oid)));
      else this.files.write(path, attributes.shown(path, await this.objects.blob(oid)), mode !== isFile);
    }
    this.entries = [...changed.map(([path, { oid, mode }]) => entryOf(path, oid, mode, this.files.stat(path))), ...[...kept.values()].filter(({ path }) => !touched.has(path))];
  }
  /** Folders that hold nothing. */
  #clear(folder: string): void { for (const name of this.files.list(folder)?.keys() ?? []) this.#clear(below(folder, name)); this.files.remove(folder); }

  async run(job: Exclude<GitJob, { do: "words" }>, asks: Asks): Promise<unknown> {
    switch (job.do) {
      case "state": return this.state(job.hosted);
      case "branches": return this.branches();
      case "takeBranch": return this.takeBranch(job.name, new GitObjects(new GitFiles(asks, job.from)));
      case "switchTo": return this.switchTo(job.name, job.make, job.from);
      case "status": return this.status();
      case "commitOf": return (await this.objects.commitOf(job.ref)) ?? null;
      case "diff": return this.diff(job.from, job.to, job.fromAncestor);
      case "log": return this.log(job.limit);
      case "commit": return this.commit(job);
      default: return new Remote(this, asks).run(job);
    }
  }
}

const marks: Record<string, string> = { "\n": "n", "\t": "t", "\r": "r", '"': '"', "\\": "\\", "\x07": "a", "\b": "b", "\v": "v", "\f": "f" };
/** The first part of a message, in one line. */
export const subjectOf = (message: string): string => (message.replace(/^(?:[^\S\n]*\n)+/, "").split(/\n[ \t]*\n/)[0] as string).split("\n").map((line) => line.trimEnd()).join(" ").trimEnd();
/** A name in quotes when git would write it so. */
export function quoted(path: string): string {
  const name = letters(bytesOf(path));
  const written = Array.from(name, (letter) => {
    const code = letter.charCodeAt(0);
    return marks[letter] ? `\\${marks[letter]}` : code < 32 || code === 127 ? `\\${code.toString(8).padStart(3, "0")}` : letter;
  }).join("");
  return written === name ? name : `"${written}"`;
}
/** One file's part of a diff, in letters that each stand for a byte. */
function patch(path: string, old: TreeEntry | undefined, now: TreeEntry | undefined, was: Uint8Array, is: Uint8Array): { text: string; added: number; removed: number } {
  const [a, b] = [quoted(`a/${path}`), quoted(`b/${path}`)];
  const { hunks, added, removed } = textDiff(letters(was), letters(is));
  const nothing = "0".repeat(40);
  const isSame = old?.oid === now?.oid;
  const modes = !old ? `new file mode ${now?.mode.toString(8)}\n` : !now ? `deleted file mode ${old.mode.toString(8)}\n` : old.mode !== now.mode ? `old mode ${old.mode.toString(8)}\nnew mode ${now.mode.toString(8)}\n` : "";
  const index = isSame ? "" : `index ${old?.oid ?? nothing}..${now?.oid ?? nothing}${old && now && old.mode === now.mode ? ` ${old.mode.toString(8)}` : ""}\n`;
  const named = (name: string) => (path.includes(" ") ? `${name}\t` : name);
  return { text: `diff --git ${a} ${b}\n${modes}${index}${hunks && `--- ${old ? named(a) : "/dev/null"}\n+++ ${now ? named(b) : "/dev/null"}\n${hunks}`}`, added, removed };
}

/** The folder of the repository that a command stands in: this one, or the nearest above it. */
function repositoryAt(ask: Asks, folder: string): string {
  for (let at = folder; at !== ""; at = above(at)) {
    try { if (ask({ type: "ask", what: "stat", path: `${at}/.git` }).value?.kind === "folder") return at; } catch (error) { if (!(error instanceof AskError)) throw error; }
  }
  throw new Refusal("not-found", "fatal: not a git repository (or any of the parent directories): .git");
}
type Outcome = { value: unknown } | { value: null; refusal: { code: Refusal["code"]; message: string } };
export async function runGit({ git: job, folder }: Pick<EngineStart, "git" | "folder">, ask: Asks): Promise<Outcome> {
  if (!job) return { value: null, refusal: { code: "invalid", message: "There is nothing to do." } };
  try {
    if (job.do !== "words") return { value: await (await Repository.open(new GitFiles(ask, folder))).run(job, ask) };
    needKnown(job.args);
    const root = repositoryAt(ask, folder);
    const repository = await Repository.open(new GitFiles(ask, root));
    repository.closed = job.closed.flatMap((path) => (path.startsWith(`${root}/`) ? [path.slice(root.length + 1)] : []));
    return { value: await runWords(repository, job.args, folder.slice(root.length + 1), job.author) };
  }
  catch (error) {
    if (error instanceof Refusal) return { value: null, refusal: { code: error.code, message: error.message.slice(0, 2000) } };
    if (error instanceof AskError) return { value: null, refusal: { code: "unavailable", message: error.refusal ?? gitSays.git(error.message) } };
    // The library names what it cannot read.
    if (typeof (error as { code?: unknown }).code === "string") return { value: null, refusal: { code: "unavailable", message: `The built-in git cannot read this repository. ${(error as Error).message}`.slice(0, 500) } };
    throw error;
  }
}

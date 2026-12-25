import { randomBytes } from "node:crypto";
import { existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { rm } from "node:fs/promises";
import { join } from "node:path";
import { contentsIn, differences, isSameEntry, missingOf, Snapshots, type TreeEntry } from "@newharness/core/snapshots";
import { FileError, openFiles, type WorkspaceFiles } from "@newharness/core/workspace/files";
import { broughtSince, type ProtectedGuard, protectedNow } from "@newharness/core/workspace/protected";
import { copyTooLarge, folderHash, type HolderCall, type HolderResult, largestContent, readContents, writeContent } from "@newharness/protocol/holder";
import { type CommandPlace, keyOf, Problem } from "./commands.ts";

type Roots = ReturnType<CommandPlace["roots"]>;
/** Whose copy it is, and the conversation the call is for. */
export type MirrorOf = { ownerId: string; folderId: string; conversationId: string | null };
type Place = Extract<HolderCall, { do: "mirror.offer" }>["place"];
type Entry = TreeEntry | undefined;
type Changed = HolderResult<"mirror.result">["changed"][number];

const mostMissing = 5000;
const mostChanged = 5000;
/** The names in one part of a result. A message holds up to 4 MB, and a name can take several bytes for a letter. */
const mostBytes = 2_000_000;
const cleanEvery = 3_600_000;
/** What is written at once, by number and by size. */
const atOnce = { files: 8, bytes: 16 * 1024 * 1024 };
const readPlaces = ["attachments", "skills", "spill"] as const;

/**
 * What both sides last spoke of. `root` is a state in the store, and `except` names the paths where something else was agreed on: what a command changed
 * before an offer came, or what the server has taken since. `offered` is the state the server gave last. `applying` is one that was being written when
 * this process may have ended: a file that has its content already was not changed by a command.
 */
type Agreed = { root?: string; offered?: string; applying?: string; except: [string, TreeEntry | null][] };
type Pending = { n: number; state: string; entries: Changed[]; from: number; to: number; isLast: boolean };
type Copy = {
  key: string; folder: string; store: Snapshots; agreed: Agreed; inTurn: Promise<unknown>; whole: Set<string>; cleanedAt: number;
  /** What a result that was asked from 0 found, for its later parts. */
  result?: { state: string; entries: Changed[]; known: Set<string> } | undefined;
  /** Parts that were sent, until the server says that it has them. */
  sent: Map<number, Pending>;
  /** What the server brought of protected files, for each thing there that may not make any. */
  guards: Set<Map<string, string>>;
  given?: { root: string; contents: Set<string> } | undefined;
};

const entryOf = (entry: TreeEntry | null | undefined): Entry => (entry ? { kind: entry.kind, hash: entry.hash } : undefined);
const hashOf = (entry: Entry): string | null => (entry ? (entry.kind === "folder" ? folderHash : entry.hash) : null);
function saveIn(path: string, value: unknown): void {
  const making = `${path}.new`;
  writeFileSync(making, JSON.stringify(value), { mode: 0o600 });
  renameSync(making, path);
}
function readFrom<T>(path: string): T | undefined { try { return JSON.parse(readFileSync(path, "utf8")) as T; } catch { return undefined; } }

/**
 * The copies of folders that live on the server. Each has a store of contents of its own, so that nothing in one can be asked for by its name from another.
 * A copy is brought to a state of the server, and what commands change in it since is told, until the server says that it has heard it.
 */
export class Mirrors {
  readonly #folder: string;
  readonly #copies = new Map<string, Copy>();
  constructor(folder: string) {
    this.#folder = folder;
    mkdirSync(folder, { recursive: true, mode: 0o700 });
    // What was being deleted when this process ended.
    for (const name of readdirSync(folder)) if (name.startsWith("gone-")) rmSync(join(folder, name), { recursive: true, force: true });
  }

  #copy({ ownerId, folderId }: MirrorOf): Copy {
    const key = keyOf(ownerId, folderId);
    let copy = this.#copies.get(key);
    if (!copy) {
      const folder = join(this.#folder, key);
      mkdirSync(join(folder, "workspace"), { recursive: true, mode: 0o700 });
      const agreed = readFrom<Agreed>(join(folder, "agreed.json"));
      this.#copies.set(key, (copy = { key, folder, store: new Snapshots(join(folder, "snapshots")), agreed: agreed ?? { except: [] }, inTurn: Promise.resolve(), whole: new Set(), cleanedAt: 0, sent: new Map(), guards: new Set() }));
    }
    return copy;
  }
  /** One thing at a time is done with a copy. */
  #inTurn<T>(copy: Copy, work: () => Promise<T>): Promise<T> {
    const next = copy.inTurn.then(work);
    copy.inTurn = next.catch(() => undefined);
    return next;
  }
  #save(copy: Copy, agreed: Agreed): void { saveIn(join(copy.folder, "agreed.json"), agreed); copy.agreed = agreed; }
  #placesOf(copy: Copy, conversationId: string | null): string {
    const folder = join(copy.folder, "conversations", keyOf(conversationId ?? ""));
    for (const name of [...readPlaces, "tmp"]) mkdirSync(join(folder, name), { recursive: true, mode: 0o700 });
    return folder;
  }

  /** What a command of this conversation sees. */
  roots(of: MirrorOf): Roots {
    const copy = this.#copy(of);
    const places = this.#placesOf(copy, of.conversationId);
    return [
      { inside: "/workspace", host: join(copy.folder, "workspace"), writable: true }, { inside: "/tmp", host: join(places, "tmp"), writable: true },
      ...readPlaces.map((name) => ({ inside: `/${name}`, host: join(places, name), writable: false })),
    ];
  }

  /** Remembers from now on which protected files the server brings, until `end`. */
  guard(of: MirrorOf): ProtectedGuard {
    const copy = this.#copy(of), remembered = new Map<string, string>();
    copy.guards.add(remembered);
    return { remembered, settled: async () => { await copy.inTurn; }, keep: async () => {}, end: () => { copy.guards.delete(remembered); } };
  }

  async offer(of: MirrorOf, { place, root }: { place: Place; root: string }): Promise<HolderResult<"mirror.offer">> {
    const copy = this.#copy(of);
    if (place === "bundle") return this.#inTurn(copy, () => this.#offerBundle(copy, root));
    return this.#inTurn(copy, () => (place === "workspace" ? this.#offerWorkspace(copy, root) : this.#offerPlace(copy, of.conversationId, place, root)));
  }
  async #offerWorkspace(copy: Copy, root: string): Promise<HolderResult<"mirror.offer">> {
    const { missing, more } = await missingOf(copy.store, root, mostMissing, copy.whole);
    if (missing.length) return { missing, more };
    const host = join(copy.folder, "workspace"), files = openFiles(host, { caller: "git" });
    const now = await this.#take(copy);
    const agreed = await this.#agreement(copy, now);
    const except: Agreed["except"] = [];
    const before = copy.guards.size ? await protectedNow(host) : undefined;
    // Said before the first file is written, so that a new start does not take what was written for the work of a command.
    this.#save(copy, { ...copy.agreed, applying: root });
    await bring(files, copy.store, await differences(copy.store, now, root), {
      mayChange: (path, found) => { const known = agreed(path, found); if (isSameEntry(known, found)) return true; except.push([path, known ?? null]); return false; },
      changedMeanwhile: (path, found) => { except.push([path, agreed(path, found) ?? null]); },
    });
    this.#save(copy, { root, offered: root, except });
    if (before) for (const [path, content] of await broughtSince(host, before, (each) => except.some(([own]) => own === each))) for (const guard of copy.guards) guard.set(path, content);
    copy.result = undefined;
    await this.#clean(copy);
    return { missing: [], more: false };
  }
  /** These are only read by commands, so they are made equal to the state without a question. */
  async #offerPlace(copy: Copy, conversationId: string | null, place: (typeof readPlaces)[number], root: string): Promise<HolderResult<"mirror.offer">> {
    const folder = this.#placesOf(copy, conversationId);
    const store = new Snapshots(join(folder, "snapshots"));
    const { missing, more } = await missingOf(store, root, mostMissing, new Set());
    if (missing.length) return { missing, more };
    const known = readFrom<Record<string, string>>(join(folder, "given.json")) ?? {};
    if (known[place] !== root) {
      const taken = await store.of(place, join(folder, place)).take();
      if ("missed" in taken) throw new Problem("failed", taken.reason);
      await bring(openFiles(join(folder, place), { caller: "unpack" }), store, await differences(store, taken.snapshot, root), { mayChange: () => true, changedMeanwhile: () => {} });
      saveIn(join(folder, "given.json"), { ...known, [place]: root });
      const roots = Object.values({ ...known, [place]: root });
      await store.clean(new Set(roots));
    }
    return { missing: [], more: false };
  }

  /** Where the home, the installed package and the bundle of an MCP server lie. It is a part of the copy, so it goes with it. */
  programFolder(of: MirrorOf): string {
    const folder = join(this.#copy(of).folder, "program");
    mkdirSync(folder, { recursive: true, mode: 0o700 });
    return folder;
  }
  /** Written anew when it is another one. The program that used the old one has ended, or ends before the next begins. */
  async #offerBundle(copy: Copy, root: string): Promise<HolderResult<"mirror.offer">> {
    const { missing, more } = await missingOf(copy.store, root, mostMissing, copy.whole);
    if (missing.length) return { missing, more };
    const folder = join(copy.folder, "program", "bundle"), given = join(copy.folder, "program", "given.json");
    if (readFrom<string>(given) !== root) {
      rmSync(given, { force: true });
      await rm(folder, { recursive: true, force: true });
      mkdirSync(folder, { recursive: true, mode: 0o700 });
      await bring(openFiles(folder, { caller: "unpack" }), copy.store, await differences(copy.store, undefined, root), { mayChange: () => true, changedMeanwhile: () => {} });
      saveIn(given, root);
      copy.whole.clear();
      await copy.store.clean(new Set([root]));
    }
    return { missing: [], more: false };
  }

  /** Contents for the workspace, or for the places of the conversation that the call names. */
  async objects(of: MirrorOf, count: number, source: AsyncIterable<Uint8Array>): Promise<void> {
    const copy = this.#copy(of);
    const store = of.conversationId === null ? copy.store : new Snapshots(join(this.#placesOf(copy, of.conversationId), "snapshots"));
    let came = 0, bytes = 0;
    let writing: Promise<unknown>[] = [];
    const written = async () => { await Promise.all(writing); writing = []; bytes = 0; };
    for await (const content of readContents(source, 2 * 1024 ** 3)) {
      if (++came > count) throw new Problem("invalid", "More contents came than were said.");
      const put = store.put(content);
      // Awaited below. Until then a failure must not count as one that nobody looks at.
      put.catch(() => undefined);
      writing.push(put);
      bytes += content.length;
      if (writing.length >= atOnce.files || bytes >= atOnce.bytes) await written();
    }
    await written();
    if (came < count) throw new Problem("invalid", "Fewer contents came than were said.");
  }

  /** What commands changed since the last result that the server has. `from` 0 looks at the files anew, and the later parts belong to that look. */
  async result(of: MirrorOf, n: number, from: number): Promise<HolderResult<"mirror.result">> {
    const copy = this.#copy(of);
    return this.#inTurn(copy, async () => {
      if (from === 0) { copy.result = await this.#changes(copy); copy.sent.clear(); }
      const { result } = copy;
      if (!result || from > result.entries.length) throw new Problem("changed", "This result is not there any more. Ask from the start.");
      const part: Changed[] = [];
      let size = 0;
      for (const entry of result.entries.slice(from, from + mostChanged)) {
        size += Buffer.byteLength(JSON.stringify(entry)) + 1;
        if (part.length && size > mostBytes) break;
        part.push(entry);
      }
      const to = from + part.length;
      const more = to < result.entries.length;
      copy.sent.set(n, { n, state: result.state, entries: result.entries, from, to, isLast: !more });
      // The number of the stream is given when the answer is sent.
      return { root: result.state, more, stream: 0, changed: part };
    });
  }
  async #changes(copy: Copy): Promise<NonNullable<Copy["result"]>> {
    const state = await this.#take(copy);
    const found = new Map<string, { before: Entry; after: Entry }>();
    const agreed = await this.#agreement(copy, state);
    for (const [path, { after }] of await differences(copy.store, copy.agreed.root, state)) {
      const before = agreed(path, after);
      if (isSameEntry(before, after)) continue;
      // It is there, but left out of the state now, for example since an ignore rule came. That is not deleted.
      if (!after && lstatSync(join(copy.folder, "workspace", path), { throwIfNoEntry: false })) continue;
      found.set(path, { before, after });
    }
    const entries = [...found].map(([path, { before, after }]): Changed => ({ path: `/workspace/${path}`, kind: (after ?? before)?.kind ?? "file", before: hashOf(before), after: hashOf(after) }));
    return { state, entries: inOrder(entries), known: await this.#given(copy) };
  }
  /** The contents that the server knows this copy has from it. */
  async #given(copy: Copy): Promise<Set<string>> {
    const { offered } = copy.agreed;
    if (offered === undefined) return new Set();
    if (copy.given?.root !== offered) copy.given = { root: offered, contents: (await contentsIn(copy.store, offered)).files };
    return copy.given.contents;
  }
  /** The contents that go with a part of a result, made anew for each time it is sent. Undefined when nothing is known of that result any more. */
  contentsOf({ ownerId, folderId }: Pick<MirrorOf, "ownerId" | "folderId">, n: number): AsyncGenerator<Uint8Array> | undefined {
    const copy = this.#copies.get(keyOf(ownerId, folderId));
    const part = copy?.sent.get(n);
    if (!copy || !part) return undefined;
    const known = copy.result?.known ?? new Set<string>();
    const hashes = new Set(part.entries.slice(part.from, part.to).flatMap(({ kind, after }) => (after === null || kind === "folder" || known.has(after) ? [] : [after])));
    return (async function* () {
      for (const hash of hashes) {
        const bytes = await copy.store.read(hash);
        // The server names a file whose content did not come.
        if (bytes && bytes.length <= largestContent) yield* writeContent(bytes);
      }
    })();
  }
  /** The server has what the call `n` brought, and has taken from it what it wanted. From now on that is what both sides agree on. */
  acked({ ownerId, folderId }: Pick<MirrorOf, "ownerId" | "folderId">, n: number): void {
    const copy = this.#copies.get(keyOf(ownerId, folderId));
    const part = copy?.sent.get(n);
    if (!copy || !part) return;
    copy.sent.delete(n);
    void this.#inTurn(copy, async () => {
      if (!existsSync(copy.folder)) return;
      // A new offer has come since, which began from what was agreed on then.
      if (copy.result?.state !== part.state) return;
      const { offered } = copy.agreed;
      if (part.isLast) { this.#save(copy, { root: part.state, ...(offered === undefined ? {} : { offered }), except: [] }); copy.result = undefined; return; }
      const except = new Map(copy.agreed.except);
      for (const { path, kind, after } of part.entries.slice(part.from, part.to)) except.set(path.slice("/workspace/".length), after === null ? null : { kind, hash: after });
      this.#save(copy, { ...copy.agreed, except: [...except] });
    });
  }

  /** What was agreed on for a path, given what is there now. */
  async #agreement(copy: Copy, now: string): Promise<(path: string, found: Entry) => Entry> {
    const { root, applying, except } = copy.agreed;
    const others = new Map(except);
    const old = await differences(copy.store, root, now);
    const begun = applying === undefined ? undefined : await differences(copy.store, applying, now);
    return (path, found) => {
      if (begun && !begun.has(path)) return found;
      if (others.has(path)) return entryOf(others.get(path));
      const known = old.get(path);
      return known ? entryOf(known.before) : found;
    };
  }
  async #take(copy: Copy): Promise<string> {
    const taken = await copy.store.of(copy.key, join(copy.folder, "workspace")).take({ git: true });
    if (!("missed" in taken)) return taken.snapshot;
    throw taken.missed === "too-large" ? new Problem("refused", copyTooLarge) : new Problem("failed", taken.reason);
  }
  async #clean(copy: Copy): Promise<void> {
    if (Date.now() - copy.cleanedAt < cleanEvery) return;
    copy.cleanedAt = Date.now();
    const { root, offered, applying } = copy.agreed;
    copy.whole.clear();
    await copy.store.clean(new Set([root, offered, applying, copy.result?.state].filter((hash) => hash !== undefined)));
  }

  /** Deletes the copy, or only what belongs to a conversation. Resolves when it is gone. */
  async clear(of: MirrorOf): Promise<void> {
    const key = keyOf(of.ownerId, of.folderId);
    const copy = this.#copies.get(key);
    const folder = of.conversationId === null ? join(this.#folder, key) : join(this.#folder, key, "conversations", keyOf(of.conversationId));
    const work = async () => {
      if (of.conversationId === null) this.#copies.delete(key);
      if (!existsSync(folder)) return;
      const gone = join(this.#folder, `gone-${randomBytes(12).toString("hex")}`);
      renameSync(folder, gone);
      await rm(gone, { recursive: true, force: true });
    };
    await (copy ? this.#inTurn(copy, work) : work());
  }
}

/** What goes comes first, the inner before the outer, so that something else can take its place. Then what is new, and last what in a repository points to the rest of it. */
function inOrder(entries: Changed[]): Changed[] {
  const rank = ({ path, after }: Changed) => (after === null ? 0 : /\/\.git\/(?!objects(\/|$))/.test(path) ? 2 : 1);
  return entries.sort((a, b) => rank(a) - rank(b) || (a.after === null ? (a.path < b.path ? 1 : -1) : a.path < b.path ? -1 : 1));
}

type Judge = {
  /** Whether what is there now may be replaced. */
  mayChange: (path: string, found: Entry) => boolean;
  /** A command wrote to it while it was being replaced, so it was left as it is. */
  changedMeanwhile: (path: string, found: Entry) => void;
};
/** Makes files as a state has them. `found` names what differs, each folder before what is in it. What the ignore rules leave out is in neither state and stays. */
async function bring(files: WorkspaceFiles, store: Snapshots, found: Awaited<ReturnType<typeof differences>>, { mayChange, changedMeanwhile }: Judge): Promise<void> {
  const todo = [...found].filter(([path, { before }]) => mayChange(path, before));
  const codeOf = (error: unknown) => (error instanceof FileError ? error.fileCode : undefined);
  const clear = async (path: string): Promise<void> => {
    try { await files.remove(path); } catch (error) {
      // A folder with something that was left out of the state, or that a command has just put there, stays.
      if (!["ENOENT", "ENOTEMPTY", "ENOTDIR"].includes(codeOf(error) ?? "")) throw error;
    }
  };
  const left = new Set<string>();
  for (const [path, { before, after }] of todo.toReversed()) {
    // A file whose content or right to run is another is written in one step below.
    if (!before || (isFile(before) && isFile(after))) continue;
    // Its hash was taken a moment ago, and a command in the background can have written to it since.
    if (isFile(before) && await files.hash(path).catch(() => null) !== before.hash) { changedMeanwhile(path, before); left.add(path); continue; }
    await clear(path);
  }
  const put = async (path: string, before: Entry, after: TreeEntry): Promise<void> => {
    if (after.kind === "folder") { await files.makeFolder(path); return; }
    if (before && isFile(before) && isFile(after) && before.hash === after.hash) return files.setExecutable(path, after.kind === "run");
    const bytes = await store.read(after.hash);
    if (!bytes) throw new Problem("failed", "A content of this state is not there any more.");
    if (after.kind === "link") return files.link(path, bytes.toString());
    await files.writeBytes(path, bytes, { base: before && isFile(before) ? before.hash : null, executable: after.kind === "run" });
  };
  let some: Promise<void>[] = [];
  for (const [path, { before, after }] of todo) {
    if (!after || left.has(path)) continue;
    const work = put(path, before, after).catch((error: unknown) => {
      if (!["ECHANGED", "EEXIST", "EISDIR", "EINVAL", "ENOENT", "ENOTDIR"].includes(codeOf(error) ?? "")) throw error;
      changedMeanwhile(path, before);
    });
    // A folder is there before anything is put into it.
    if (after.kind === "folder") { await work; continue; }
    work.catch(() => undefined);
    some.push(work);
    if (some.length >= atOnce.files) { await Promise.all(some); some = []; }
  }
  await Promise.all(some);
}
const isFile = (entry: Entry): entry is TreeEntry => entry?.kind === "file" || entry?.kind === "run";

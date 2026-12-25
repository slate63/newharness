import type { FileChange, Result } from "@newharness/protocol";
import { UserError } from "../errors.ts";
import type { Services } from "../server/services.ts";
import { inUse } from "../server/session-place.ts";
import { snapshotsOf } from "../snapshots/service.ts";
import type { WorkspaceSnapshots } from "../snapshots/snapshots.ts";
import { sha256 } from "../storage/ids.ts";
import type { UserSpace } from "../users/space.ts";
import { type KeptRow, stateAt, treeAt } from "../workfiles/kept.ts";
import { workFiles } from "../workfiles/workfiles.ts";
import type { Copies } from "./copies.ts";
import { FileError, isProtected, openFiles, type WorkspaceFiles } from "./files.ts";
import { joinText, textIn } from "./join.ts";

export const mostChanged = 2000;
const mostNamed = 200;
/** All differences of one answer together. */
const mostDiffs = 2 * 1000 * 1000;
/** So long an agent in the way is waited for. */
const patienceMs = 60_000;
const lookedBefore = () => new UserError("conflict", "Something changed since you looked. Look again.");

type Entry = NonNullable<Awaited<ReturnType<WorkspaceSnapshots["entryOf"]>>>;
/** A file or a link; undefined where there is none, also where there is a folder. */
type Side = Entry | undefined;
type Sides = { path: string; held: Side; copy: Side; original: Side };
/** What a file becomes: what one side has, or a text. */
type Outcome = { side: Side } | { text: Buffer; run: boolean };
export type Choice = "copy" | "original" | "both";
type Compared = {
  root: string; stamp: string; held: string; copy: string; original: string;
  /** What changed in the copy and is not the same in the original. */
  files: (Sides & { change: FileChange; state: "only-here" | "joined" | "conflict"; both: boolean })[];
  protected: string[];
};
type Step = { path: string; before: Side; after: Outcome };

const isSame = (a: Side, b: Side) => a?.kind === b?.kind && a?.hash === b?.hash;
const isFile = (side: Side) => side?.kind === "file" || side?.kind === "run";
const depth = (path: string) => path.split("/").length;
const foldersAbove = (path: string) => { const steps = path.split("/"); return steps.slice(1).map((_, at) => steps.slice(0, at + 1).join("/")); };

/** Compares a copy with the workspace it was made of, and carries changes from one to the other. */
export class BringBack {
  readonly #s: Services;
  readonly #copies: Copies;
  constructor(services: Services, copies: Copies) { this.#s = services; this.#copies = copies; }

  #store(space: UserSpace) { return snapshotsOf(this.#s).of(space); }
  #states(space: UserSpace, id: string): WorkspaceSnapshots { return this.#store(space).of(id, this.#s.workspaceManager.folder(space, id)); }
  /** The workspace a copy was made of, and what the copy held when it was last the same. */
  #originOf(space: UserSpace, id: string): { root: string; held: string } {
    const root = this.#s.workspaceManager.rootOf(space, id);
    if (root === id) throw new UserError("invalid", "This workspace is not a copy of another one.");
    const held = this.#copies.held(space, id);
    if (!held) throw new UserError("unavailable", "What this copy held at first is not known any more, so it cannot be compared.");
    return { root, held };
  }
  async #take(space: UserSpace, id: string, also: readonly string[] = []): Promise<string> {
    const doing = this.#s.workspaceManager.doing(id);
    if (doing === "cloning" || doing === "pulling" || doing === "switching branch") throw new UserError("conflict", `This workspace is busy: ${doing}.`);
    const reserved: (() => void)[] = [];
    try {
      const taken = await this.#states(space, id).take({ also, room: async (bytes) => { reserved.push(await this.#s.disk.ensureRoom(space.id, bytes)); } });
      if ("missed" in taken) throw new UserError("unavailable", `The files could not be compared. ${taken.reason}`);
      return taken.snapshot;
    } finally { for (const free of reserved) free(); }
  }
  /** What differs between a state and the files now. A file that is only ignored since then is still there, and has not gone. */
  async #since(space: UserSpace, id: string, held: string, now: string): Promise<{ snapshot: string; changes: FileChange[] }> {
    const states = this.#states(space, id);
    const changes = await states.changes(held, now);
    const gone = changes.filter(({ status }) => status === "deleted").map(({ path }) => path);
    if (!gone.length) return { snapshot: now, changes };
    const snapshot = await this.#take(space, id, gone);
    return snapshot === now ? { snapshot, changes } : { snapshot, changes: await states.changes(held, snapshot) };
  }
  async #leaf(space: UserSpace, id: string, snapshot: string, path: string): Promise<Side> {
    const entry = await this.#states(space, id).entryOf(snapshot, path);
    return entry?.kind === "folder" ? undefined : entry;
  }
  /** How many files changed in a copy and were not brought back. */
  async count(space: UserSpace, id: string): Promise<number> {
    const { held } = this.#originOf(space, id);
    return (await this.#since(space, id, held, await this.#take(space, id))).changes.length;
  }

  /** Both sides as they are now. `from` is the side whose changes are asked for. */
  async #look(space: UserSpace, id: string, from: "copy" | "original"): Promise<Compared> {
    const { root, held } = this.#originOf(space, id);
    const [first, other] = [await this.#take(space, id), await this.#take(space, root)];
    const stamp = sha256([held, first, other].join("\n"));
    const [asked, against, plain] = from === "copy" ? [id, root, { asked: first, against: other }] : [root, id, { asked: other, against: first }];
    const { snapshot, changes } = await this.#since(space, asked, held, plain.asked);
    // A file that the other side ignores is in the way there all the same.
    const opposite = changes.length ? await this.#take(space, against, changes.map(({ path }) => path)) : plain.against;
    const [copy, original] = from === "copy" ? [snapshot, opposite] : [opposite, snapshot];
    const found: Compared = { root, stamp, held, copy, original, files: [], protected: [] };
    for (const change of changes) {
      const { path } = change;
      const sides: Sides = { path, held: await this.#leaf(space, id, held, path), copy: await this.#leaf(space, id, copy, path), original: await this.#leaf(space, root, original, path) };
      if (isSame(sides.copy, sides.original)) continue;
      if (isProtected(path)) { found.protected.push(path); if (from === "copy") continue; }
      if (isSame(from === "copy" ? sides.original : sides.copy, sides.held)) { found.files.push({ ...sides, change, state: "only-here", both: false }); continue; }
      const joined = await this.#join(space, sides, "");
      found.files.push({ ...sides, change, state: joined?.conflicts === 0 ? "joined" : "conflict", both: joined !== undefined });
    }
    return found;
  }

  async #read(space: UserSpace, { hash }: Entry): Promise<Buffer> {
    const bytes = await this.#store(space).read(hash);
    if (!bytes) throw new UserError("unavailable", "The saved state of a file is gone. Look again.");
    return bytes;
  }
  /** Both versions in one text. Undefined where that cannot be: for a link, a file that is not text or is large, and one that a side does not have. */
  async #join(space: UserSpace, { held, copy, original }: Sides, name: string): Promise<{ text: Buffer; run: boolean; conflicts: number } | undefined> {
    if (!copy || !original || !isFile(copy) || !isFile(original) || (held && !isFile(held))) return undefined;
    const run = (copy.kind !== held?.kind ? copy : original).kind === "run";
    if (copy.hash === original.hash) return { text: await this.#read(space, copy), run, conflicts: 0 };
    const [base, ours, theirs] = [held ? textIn(await this.#read(space, held)) : "", textIn(await this.#read(space, copy)), textIn(await this.#read(space, original))];
    if (base === undefined || ours === undefined || theirs === undefined) return undefined;
    const { text, conflicts } = joinText(base, ours, theirs, { ours: "this copy", theirs: name });
    return { text: Buffer.from(text), run, conflicts };
  }

  async compare(space: UserSpace, id: string): Promise<Result<"workspaces.compare">> {
    const found = await this.#look(space, id, "copy");
    let room = mostDiffs;
    const files = found.files.slice(0, mostChanged).map(({ change, state, both }) => {
      const bytes = Buffer.byteLength(change.diff);
      const fits = bytes <= room;
      if (fits) room -= bytes;
      return { ...change, diff: fits ? change.diff : "", state, both };
    });
    return { stamp: found.stamp, more: found.files.length > mostChanged, left: await this.#states(space, id).ignored(mostNamed), protected: found.protected.slice(0, mostNamed), files };
  }

  /** Does something to all files of a workspace, once nobody else is at work there. */
  async #alone<T>(space: UserSpace, id: string, doing: string, work: () => Promise<T>): Promise<T> {
    const manager = this.#s.workspaceManager;
    const until = Date.now() + patienceMs;
    const busy = () => new UserError("conflict", `An agent is working in ${manager.name(space, id)}. Try again when it has finished.`);
    while (inUse(this.#s, space, id) !== undefined || manager.doing(id) !== undefined) {
      if (Date.now() > until) throw busy();
      await new Promise((resolve) => { setTimeout(resolve, 500); });
    }
    try { return await manager.alone(id, doing, () => (inUse(this.#s, space, id) === undefined ? undefined : busy().message), work); }
    finally { this.#s.bus.toUser(space.id, { type: "workspaces.changed" }); }
  }
  /** From here on, this is what changes in the copy are measured from. */
  #hold(space: UserSpace, id: string, snapshot: string): void {
    this.#copies.hold(space, id, snapshot);
    this.#s.workspaceManager.recount(id);
  }

  /** Puts what changed in the copy into the original, uncommitted. The person can undo it there as one action. */
  async files(space: UserSpace, id: string, stamp: string, choices: Record<string, Choice>): Promise<number> {
    const { root } = this.#originOf(space, id);
    const name = this.#s.workspaceManager.name(space, root);
    return this.#alone(space, root, "bringing back", async () => {
      const found = await this.#look(space, id, "copy");
      if (found.stamp !== stamp) throw lookedBefore();
      if (found.files.length > mostChanged) throw new UserError("invalid", "More than 2,000 files changed. Take them over as a branch.");
      const steps: Step[] = [];
      for (const file of found.files) {
        const choice = file.state === "conflict" ? (Object.hasOwn(choices, file.path) ? choices[file.path] : undefined) : file.state === "joined" ? "both" : "copy";
        if (!choice) throw new UserError("invalid", `Choose which version of ${file.path} to keep.`);
        if (choice === "original") continue;
        const joined = choice === "both" ? await this.#join(space, file, name) : undefined;
        if (choice === "both" && !joined) throw new UserError("invalid", `${file.path} cannot hold both versions. Choose one.`);
        steps.push({ path: file.path, before: file.original, after: joined ?? { side: file.copy } });
      }
      await this.#write(space, root, steps, { id, snapshot: found.copy });
      this.#hold(space, id, found.copy);
      return steps.length;
    });
  }

  /** Lets `take` make a branch of everything in the copy, with nobody at work there. */
  async asBranch<T>(space: UserSpace, id: string, stamp: string, take: (files: number) => Promise<T>): Promise<T> {
    this.#originOf(space, id);
    return this.#alone(space, id, "committing", async () => {
      const found = await this.#look(space, id, "copy");
      if (found.stamp !== stamp) throw lookedBefore();
      const files = found.files.length + found.protected.length;
      if (!files) throw new UserError("conflict", "There is nothing to bring back.");
      const done = await take(files);
      this.#hold(space, id, found.copy);
      return done;
    });
  }

  /** Brings what changed in the original into the copy. Where both changed the same, both stand there with marks, and the agents of the copy are told. */
  async refresh(space: UserSpace, id: string, stamp?: string): Promise<{ files: number; conflicts: string[] }> {
    const { root } = this.#originOf(space, id);
    const name = this.#s.workspaceManager.name(space, root);
    return this.#alone(space, id, "bringing up to date", async () => {
      const found = await this.#look(space, id, "original");
      if (stamp !== undefined && found.stamp !== stamp) throw lookedBefore();
      const steps: Step[] = [], conflicts: string[] = [];
      for (const file of found.files) {
        if (file.state === "only-here") { steps.push({ path: file.path, before: file.copy, after: { side: file.original } }); continue; }
        if (file.state === "conflict") conflicts.push(file.path);
        // A protected file is never written with something in it that neither side had.
        const joined = isProtected(file.path) ? undefined : await this.#join(space, file, name);
        if (joined) steps.push({ path: file.path, before: file.copy, after: joined });
        else if (file.state === "joined") conflicts.push(file.path);
      }
      await this.#write(space, id, steps, { id: root, snapshot: found.original });
      this.#hold(space, id, found.original);
      if (steps.length || conflicts.length) this.#tell(space, id, name, conflicts);
      return { files: steps.length, conflicts };
    });
  }
  #tell(space: UserSpace, id: string, name: string, conflicts: readonly string[]): void {
    const plain = (text: string) => text.replace(/[\p{Cc}\u2028\u2029"]/gu, " ");
    const named = conflicts.slice(0, 50).map((path) => `"${plain(path)}"`).join(", ");
    const text = `The newest files of the workspace "${plain(name)}" were brought into this copy. Read files again before you rely on them.${conflicts.length ? ` These changed in both places, and may hold marks of a conflict that must be settled: ${named}${conflicts.length > 50 ? `, and ${conflicts.length - 50} more` : ""}.` : ""}`;
    for (const { id: conversation, workspaceId, parentId } of [...space.conversations.all(), ...space.incognitoConversations()]) {
      if (workspaceId !== id || parentId || !space.storeFor(conversation).path(conversation).length) continue;
      this.#s.engine.append(space, conversation, "notice", { label: "copy", text });
    }
  }

  /**
   * Called only inside `alone`. Everything is looked at before anything is written, and each file is whole at every moment, the old or the new one.
   * `source` is where the changes come from: a folder that it still has stays.
   */
  async #write(space: UserSpace, id: string, steps: readonly Step[], source: { id: string; snapshot: string }): Promise<void> {
    if (!steps.length) return;
    const { host } = this.#s.workspaceManager.rootFor(space, id);
    // Without waiting for the files to stand still, because they do so for this. Only an unchanged protected file is ever among the steps.
    const [files, unlocked] = [openFiles(host, { caller: "copy" }), openFiles(host, { caller: "person" })];
    const at = (path: string) => (isProtected(path) ? unlocked : files);
    const removed = new Set(steps.filter(({ after }) => "side" in after && !after.side).map(({ path }) => path));
    await this.#check(files, steps, removed);
    const size = ({ after }: Step) => ("side" in after ? (after.side?.size ?? 0) : after.text.length);
    const free = await this.#s.disk.ensureRoom(space.id, steps.reduce((sum, step) => sum + size(step), 0));
    const rowOf = ({ path, before }: Step, what: KeptRow["what"], after: string | null, link = false) =>
      ({ path, before: before?.hash ?? null, after, what, executable: before?.kind === "run", link: link || before?.kind === "link" });
    // A link has no content to replace, and nothing is written through one. So it goes first, or what a link comes for, as an action of its own.
    const isReplaced = ({ before, after }: Step) => before !== undefined && "side" in after && after.side !== undefined && (before.kind === "link" || after.side.kind === "link");
    try {
      if (steps.some(isReplaced)) await workFiles(this.#s).together(space, id, async (done) => {
        for (const step of steps.filter(isReplaced)) { await at(step.path).remove(step.path); done(rowOf(step, "removed", null)); }
      });
      await workFiles(this.#s).together(space, id, async (done) => {
        for (const step of steps.filter(({ path }) => removed.has(path)).sort((a, b) => depth(b.path) - depth(a.path))) {
          if (!step.before) continue;
          await at(step.path).remove(step.path);
          done(rowOf(step, "removed", null));
        }
        const emptied = new Set([...removed].flatMap(foldersAbove));
        for (const folder of [...emptied].sort((a, b) => depth(b) - depth(a))) {
          if ((await this.#states(space, source.id).entryOf(source.snapshot, folder))?.kind === "folder") continue;
          try { await at(folder).remove(folder); } catch (error) { if (!(error instanceof FileError) || !["ENOTEMPTY", "ENOENT", "ENOTDIR"].includes(error.fileCode)) throw error; }
        }
        for (const given of steps) {
          if (removed.has(given.path)) continue;
          const step: Step = isReplaced(given) ? { ...given, before: undefined } : given;
          const { path, before, after } = step;
          const to = at(path);
          const side = "side" in after ? (after.side as Entry) : undefined;
          if (side?.kind === "link") {
            const above = path.slice(0, Math.max(0, path.lastIndexOf("/")));
            if (above) await to.makeFolder(above);
            await to.link(path, (await this.#read(space, side)).toString("utf8"));
            done(rowOf(step, "made", side.hash, true));
            continue;
          }
          const [bytes, run] = "side" in after ? [await this.#read(space, side as Entry), side?.kind === "run"] : [after.text, after.run];
          const { hash } = await to.writeBytes(path, bytes, { base: before?.hash ?? null, executable: run });
          done(rowOf(step, before ? "changed" : "made", hash));
        }
      });
    } finally { free(); }
  }
  /** Refuses before anything is written when a file is not the one that was compared, or something stands in the way. */
  async #check(files: WorkspaceFiles, steps: readonly Step[], removed: ReadonlySet<string>): Promise<void> {
    const inTheWay = (path: string) => new UserError("conflict", `${path} is in the way. Nothing was changed.`);
    const stat = async (path: string) => { try { return await files.stat(path); } catch (error) { if (error instanceof FileError && error.fileCode === "ENOTDIR") return undefined; throw error; } };
    for (const { path, before } of steps) {
      if (!removed.has(path)) {
        for (const folder of foldersAbove(path)) { const found = await stat(folder); if (found && found.kind !== "folder" && !removed.has(folder)) throw inTheWay(folder); }
      }
      const there = await stat(path);
      if (before) { if (!there || (await stateAt(files, path))?.hash !== before.hash) throw lookedBefore(); continue; }
      if (!there) continue;
      const tree = there.kind === "folder" ? await treeAt(files, path) : undefined;
      if (!tree?.whole || tree.files.some((file) => !removed.has(file.path))) throw inTheWay(path);
    }
  }
}

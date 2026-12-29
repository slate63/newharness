import { createWriteStream, lstatSync, mkdirSync, readdirSync, renameSync, rmSync } from "node:fs";
import { type FileHandle, open as openFile, rm } from "node:fs/promises";
import { basename, dirname, join, posix, resolve } from "node:path";
import type { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import type { Branches, CommandStatus, FileEntry, Workspace as WorkspaceInfo } from "@newharness/protocol";
import { Agreements } from "../agreements/agreements.ts";
import { Turns } from "../archive/turns.ts";
import { type ArchiveKind, archiveKind, stopped, unpack } from "../archive/unpack.ts";
import { openBelow, passOver } from "../archive/walk.ts";
import { portOf } from "../connectors/config.ts";
import type { Fetch } from "@newharness/runtime";
import { notFound, UserError } from "../errors.ts";
import { type HeldState, type HeldStored, heldWords } from "../folders/held.ts";
import type { OfferedFolders, OfferedPlace } from "../folders/offered.ts";
import { folderBytes } from "../server/upkeep.ts";
import type { Row } from "../storage/database.ts";
import { newId, now, sha256 } from "../storage/ids.ts";
import type { SecretStore } from "../storage/secrets.ts";
import type { UserSpace } from "../users/space.ts";
import type { By } from "../workfiles/kept.ts";
import { copyInside } from "./copy-inside.ts";
import type { SandboxEgress } from "./egress.ts";
import { FileError, type FilesCaller, openFiles, quiet, type WorkspaceFiles } from "./files.ts";
import { isMounted, sandboxSource } from "./engines/sandbox.ts";
import { type Instructions, type InstructionSource, instructionSources, instructionsHash, readInstructions } from "./instruction-files.ts";
import { isRepository } from "./git/checks.ts";
import { branchOf, configHash, type Credential, type GitPlace, type GitState, type GitWork, sameWork, type Stand, standOf } from "./git/git-work.ts";
import { BuiltInGit, type GitRunner } from "./git/built-in.ts";
import { NativeGit } from "./git/native.ts";
import { GitStates } from "./git/states.ts";
import { LocalWorkspace } from "./local.ts";
import { runConfined } from "./programs.ts";
import type { SandboxStatus } from "./sandbox-status.ts";
import { broughtSince, type ProtectedGuard, protectedNow } from "./protected.ts";
import type { Root, Workspace } from "./workspace.ts";

type Stored = { name: string; kind: WorkspaceInfo["kind"]; origin: string; trusted: boolean; bytes: number; hosts: string[]; problem: string; configHash: string;
  /** What a person should know about the clone. */
  notes?: string[];
  /** Where git stood when the instruction files were last compared with what the person agreed to. Null when that has to be done anew, and absent in a workspace from before it was noted. */
  checkedStand?: Stand | null;
  /** For a copy: the workspace it was made of, which is never a copy itself. */
  copyOf?: string;
  /** For a copy: the conversation it was made for, when, and the branch that was made in it. `madeFor`: the thing of a feature that it was made for, which is never sent. */
  copy?: { conversationId: string | null; madeAt: string; branch: string | null; madeFor?: string };
  /** The computer that somebody chose for its commands. Null or absent: this server. */
  commandsOn?: string | null;
  /** Only for the kind `held`: what the computer with the folder said of it last. */
  held?: HeldStored;
};
/** What there is to ask about folders on computers of people. Set by their feature. */
export type HeldSource = { where(space: UserSpace, held: HeldStored): { name: string; state: HeldState }; forPerson(space: UserSpace, id: string): Workspace };
/** The kinds whose folder the server made for the workspace. Only these are ever removed, copied or given to a program. */
const ownKinds: readonly WorkspaceInfo["kind"][] = ["clone", "upload", "scratch"];
/** So many commits the server's own git brings with a clone. */
const newestCommits = 50;
const leftOut = { lfs: "This repository keeps large files elsewhere (Git LFS). They were not fetched.", submodules: "This repository includes others (submodules). Their folders are empty." };
/** The largest file that is fetched from a computer to be shown or downloaded. */
const largestFetched = 64 * 1024 * 1024;
/** Compared without regard to the order in which things were written down. */
const sorted = (_key: string, value: unknown): unknown => (typeof value === "object" && value !== null && !Array.isArray(value) ? Object.fromEntries(Object.entries(value).sort(([a], [b]) => (a < b ? -1 : 1))) : value);
const onlyRead = "this folder is offered for reading only";
/** One file that the server has no right to does not hide the rest of a workspace. */
const cannotRead = (error: unknown): false => { if (error instanceof UserError && error.code === "refused") return false; throw error; };
const isOverLimit = /^This workspace holds [\d.]+ GB, over its limit of /;
/** The kind of agreement to the content of instruction files. */
const agreedInstructions = "instructions";
/** What an uploaded archive may hold and take, beside the size of a workspace. */
const mostEntries = 100_000;
const unpackLimit = 600_000;
/** Each can take half a gigabyte of memory, which a small server does not have many times. */
const mostUnpacking = 2;
/** The folder of an upload that is still being unpacked, beside the workspaces. */
const unfinished = /^(\w+)\.(new|inner)$/;
const holdingName = /^upload-(\w+)$/;
/** Newest first; more than this nobody looks through. */
const mostBranches = 500;
const quote = (text: string) => `'${text.replace(/'/g, "'\\''")}'`;

export type WorkspaceServices = {
  root: string; secrets: SecretStore; egress: SandboxEgress; sandbox: () => SandboxStatus; applyNetwork: () => Promise<void>; limitBytes: () => number;
  /** For the server's own git. Only hosts in `gitHosts` answer. */
  gitFetch: (userId: string) => Fetch; version: string;
  mayReach: (userId: string, host: string, port?: number) => boolean; hostList: () => string[];
  /** Where the commands of agents in this workspace run. */
  commands: (space: UserSpace, id: string) => CommandStatus;
  changed: (userId: string) => void; log: (line: string) => void;
};

/** A person's workspaces: folders on the server, each inside that person's own tree. */
export class WorkspaceManager {
  readonly #s: WorkspaceServices;
  readonly #busy = new Map<string, string>();
  /** Workspaces whose files are being replaced as a whole, until when. */
  readonly #moving = new Map<string, Promise<unknown>>();
  /** What a workspace will do when its turn comes. */
  readonly #waiting = new Map<string, string>();
  readonly #gitHosts = new Map<string, string>();
  /** Only where the server's own git is used: asking the git program is quick. */
  readonly #gitStates = new GitStates();
  /** How many files of each copy were not brought back. Counting them looks through the whole copy. */
  readonly #changes = new GitStates<number>(20_000);
  /** Folders of workspaces whose files were opened for changes. */
  readonly #changed = new Map<string, string>();
  /** Workspaces counted within the last minute, and whether there was agent work since. */
  readonly #counting = new Map<string, { again: boolean }>();
  /** Uploads that are at work, by the id their workspace will have. */
  readonly #unpacking = new Turns(mostUnpacking);
  readonly #uploads = new Map<string, { userId: string; stop: AbortController; over: Promise<void> }>();
  /** For each command that can run for hours in a workspace: the protected files that others brought since it began. */
  readonly #guards = new Map<string, Set<Map<string, string>>>();
  /** The server's own git at work on the files of a workspace. */
  readonly #bringing = new Map<string, Promise<void>>();
  /** Whether a command runs in the sandbox on this workspace now, in any conversation, or a terminal is open there. */
  commandRuns: (workspaceId: string) => boolean = () => false;
  /** How many files changed in a copy and were not brought back. Set by the feature `copies`. */
  changesIn: (space: UserSpace, id: string) => Promise<number | null> = async () => null;
  /** The server's own git, for where there is no sandbox. */
  ownGit: () => GitRunner | undefined = () => undefined;
  /** The folders of the server's machine, and whom they are offered to; set by their feature. Without it none can be reached. */
  offered: OfferedFolders | undefined;
  /** The folders on computers of people. Without it none can be reached. */
  held: HeldSource | undefined;
  /** Told of each temporary file in such a folder before it is made and when it is gone. */
  temporaryIn: (folder: string, path: string, there: boolean) => void = () => {};
  /** Awaited after trust in a workspace was taken back. */
  trustTaken: (userId: string, id: string) => Promise<void> = async () => {};
  /** The sign-in for an address of a git host: the one kept for the workspace, only for the scheme, host and port it was cloned from. Another feature can answer in its place. */
  credentialFor: (space: UserSpace, id: string, address: URL) => Credential | null = (space, id, address) => {
    const { kind, origin } = this.#stored(space, id);
    if (kind !== "clone" || new URL(origin).origin !== address.origin) return null;
    return JSON.parse(this.#s.secrets.get(space.id, `workspace:${this.rootOf(space, id)}:git`) ?? "null") as Credential | null;
  };
  /** Puts what stands at a path into the person's store and notes it as removed, for whoever is about to remove it. Throws when it cannot be kept. Set by the feature `workfiles`. */
  keepBefore: (space: UserSpace, id: string, path: string, by: By) => Promise<void> = async () => { throw new Error("Nothing keeps files here."); };
  /** Asked before anything of a workspace is ended or deleted. The first reason that one gives refuses it. */
  readonly refuseDelete: ((space: UserSpace, id: string) => string | undefined)[] = [];
  readonly #onDelete: ((space: UserSpace, id: string) => Promise<void>)[] = [];
  constructor(services: WorkspaceServices) { this.#s = services; }
  /** Awaited one after the other in `delete`, after its refusals and before the entry and the folder go. An error is logged and stops nothing. */
  onDelete(listener: (space: UserSpace, id: string) => Promise<void>): void { this.#onDelete.push(listener); }

  /** Hosts a clone, fetch or push is using right now, for the network helper. */
  gitHosts(): string[] { return [...new Set(this.#gitHosts.values())]; }
  /** Where its files are. A folder on a computer of the person has no files here: the path is the one it would have, and nothing is ever made there. For an offered folder it is checked anew that this person may use it, and it throws when not. */
  folder(space: UserSpace, id: string): string { return this.#place(space, id)?.host ?? join(this.#s.root, space.id, id); }
  /** Whether there is such a workspace, also while the disk with its files is away. */
  has(space: UserSpace, id: string): boolean { return space.db.get("SELECT 1 AS one FROM workspaces WHERE id = ?", id) !== undefined; }
  /** The person's workspaces whose files are the server's own, the last used first. */
  own(space: UserSpace): { id: string; name: string }[] {
    return space.db.all("SELECT id FROM workspaces ORDER BY last_used_at DESC").map((row) => String(row.id)).filter((id) => ownKinds.includes(this.kind(space, id))).map((id) => ({ id, name: this.name(space, id) }));
  }
  /** What is known of a folder on a computer of this person; undefined for any other workspace, and for one that is not there. */
  heldOf(space: UserSpace, id: string): HeldStored | undefined {
    const row = space.db.get("SELECT body FROM workspaces WHERE id = ?", id);
    return row && (JSON.parse(String(row.body)) as Stored).held;
  }
  allHeld(space: UserSpace): HeldStored[] { return space.db.all("SELECT body FROM workspaces").flatMap((row) => (JSON.parse(String(row.body)) as Stored).held ?? []); }
  /** Writes down what a computer said of a folder of its own. Gives whether anything about it was different. */
  putHeld(space: UserSpace, id: string, change: { name: string; trusted: boolean; held: HeldStored }): boolean {
    // Never absent, because these files are not the server's to judge.
    if (!this.has(space, id)) this.#create(space, { ...change, kind: "held", origin: "", checkedStand: null }, id);
    else {
      const { name, trusted, held } = this.#stored(space, id);
      if (!held || JSON.stringify([name, trusted, held], sorted) === JSON.stringify([change.name, change.trusted, change.held], sorted)) return false;
      this.#write(space, id, change);
    }
    return true;
  }
  /** Refuses what can only be done where the files are. */
  needHere(space: UserSpace, id: string): void {
    const held = this.heldOf(space, id);
    if (held) throw new UserError("refused", heldWords.there(this.#where(space, held).name));
  }
  #where(space: UserSpace, held: HeldStored): { name: string; state: HeldState } { return this.held?.where(space, held) ?? { name: held.deviceName, state: "gone" }; }
  /** The name of the offered folder that this workspace stands for; undefined for one of the server's own. */
  offeredName(space: UserSpace, id: string): string | undefined { const { kind, origin } = this.#stored(space, id); return kind === "offered" ? origin : undefined; }
  /** The offered folder, when this person may use it now. */
  #place(space: UserSpace, id: string): OfferedPlace | undefined {
    const name = this.offeredName(space, id);
    if (name === undefined) return undefined;
    if (!this.offered) throw notFound("folder");
    return this.offered.place(space.id, name);
  }
  /** The only way to a path for whatever opens or mounts a workspace. Checked anew at every call. */
  rootFor(space: UserSpace, id: string): Root {
    this.needHere(space, id);
    const place = this.#place(space, id);
    if (!place) return { inside: "/workspace", host: join(this.#s.root, space.id, id), writable: true };
    return { inside: "/workspace", host: place.host, writable: place.writable, commands: "read", ...(place.writable ? {} : { refusal: onlyRead }), temporary: (path, there) => this.temporaryIn(place.name, path, there) };
  }
  /** Why no copy may be made of it, or undefined. A copy of an offered folder would lead to the real one. */
  copyRefusal(space: UserSpace, id: string): string | undefined {
    const kind = this.kind(space, id);
    return kind === "offered" ? "A folder of the server's machine cannot be copied here." : kind === "held" ? heldWords.noCopy : undefined;
  }
  /** Why it cannot be given to an MCP server that is a program, or undefined. */
  programRefusal(space: UserSpace, id: string): string | undefined {
    const kind = this.kind(space, id);
    return ownKinds.includes(kind) ? undefined : `A folder ${kind === "held" ? "on a computer" : "of the server's machine"} cannot be given to an MCP server.`;
  }
  #row(space: UserSpace, id: string): Row {
    const row = space.db.get("SELECT * FROM workspaces WHERE id = ?", id);
    if (!row) throw notFound("workspace");
    return row;
  }
  #stored(space: UserSpace, id: string): Stored { return JSON.parse(String(this.#row(space, id).body)) as Stored; }
  #write(space: UserSpace, id: string, change: Partial<Stored>): void {
    const body = JSON.stringify({ ...this.#stored(space, id), ...change });
    space.db.run("UPDATE workspaces SET version = version + 1, hash = ?, updated_at = ?, body = ? WHERE id = ?", sha256(body), now(), body, id);
  }
  /**
   * The workspace whose hosts, rules for commands, sign-in for git and agreed instruction files count for this one: for a copy the one it was made of,
   * for any other itself. A copy whose original is gone stands for itself.
   */
  rootOf(space: UserSpace, id: string): string {
    const { copyOf } = this.#stored(space, id);
    return copyOf !== undefined && this.has(space, copyOf) ? copyOf : id;
  }
  /** The copies that were made of a workspace, or of one of its copies; the oldest first. */
  copiesOf(space: UserSpace, id: string): string[] {
    const root = this.rootOf(space, id);
    return space.db.all("SELECT id, body FROM workspaces ORDER BY created_at, id").filter(({ id: other, body }) => String(other) !== root && (JSON.parse(String(body)) as Stored).copyOf === root).map((row) => String(row.id));
  }
  /** The ids of all copies of this person that still have their original. */
  allCopies(space: UserSpace): string[] { return space.db.all("SELECT id FROM workspaces ORDER BY id").map((row) => String(row.id)).filter((id) => this.rootOf(space, id) !== id); }
  /** For whom and when a copy was made, and on which branch. Undefined for what is no copy. */
  copyInfo(space: UserSpace, id: string): Stored["copy"] { return this.#stored(space, id).copy; }
  noteBranch(space: UserSpace, id: string, branch: string): void {
    const { copy } = this.#stored(space, id);
    if (copy) this.#write(space, id, { copy: { ...copy, branch } });
    this.#s.changed(space.id);
  }
  lastUsed(space: UserSpace, id: string): number { return Date.parse(String(this.#row(space, id).last_used_at)); }
  /** What is being done to all of its files now, or undefined. */
  doing(id: string): string | undefined { return this.#busy.get(id) ?? (this.#moving.has(id) ? "cloning" : undefined); }
  /** To look at its files, never to change them. */
  files(space: UserSpace, id: string): Workspace {
    if (this.held && this.heldOf(space, id)) return this.held.forPerson(space, id);
    this.folder(space, id);
    return new LocalWorkspace({ roots: () => [{ ...this.rootFor(space, id), writable: false }], spillFolder: join(space.folder, "tmp"), commands: sandboxSource(this.#s.sandbox) });
  }

  /** The files of a workspace for changes by this caller. Meanwhile somebody may replace all of them: then a person is told, and the work of a model waits. */
  filesFor(space: UserSpace, id: string, caller: FilesCaller): WorkspaceFiles {
    const root = this.rootFor(space, id);
    const { host } = root;
    this.#changed.set(id, host);
    const before = {
      person: async () => { const doing = this.#busy.get(id); if (this.#moving.has(id) || doing === "pulling" || doing === "deleting") throw new FileError("EBUSY", `This workspace is busy: ${doing ?? "cloning"}.`); },
      waits: () => this.still(id),
    };
    const waits = caller === "model" || caller === "copy" || caller === "runner";
    const ready = caller === "person" ? before.person : waits ? before.waits : async () => {};
    return openFiles(host, {
      caller, writable: root.writable, commandRuns: () => this.commandRuns(id), inPlace: (path) => isMounted(join(host, path)),
      before: async () => {
        await ready();
        // The right to an offered folder can have ended since these files were opened.
        const now = root.commands === "read" ? this.rootFor(space, id) : root;
        if (!now.writable) throw new FileError("EROFS", `This cannot be changed: ${onlyRead}.`);
        this.#touched(id, caller);
      },
      ...(root.refusal ? { refusal: root.refusal } : {}), ...(root.temporary ? { temporary: root.temporary } : {}), ...(root.commands === "read" && caller !== "person" && caller !== "model" ? { keepsAll: "Nothing is deleted in this folder." } : {}),
    });
  }

  /** The way out for one terminal: to the hosts of the workspace, asked at each connection. Undefined while the administrator's list is empty. */
  async egressFor(space: UserSpace, id: string, key: string): Promise<string | undefined> {
    if (!this.#s.hostList().length) return undefined;
    return this.#s.egress.socket(key, { user: space.id, purpose: "sandbox", hosts: () => (this.has(space, id) && this.#s.hostList().length ? this.hosts(space, id) : []), evenIfNone: true });
  }
  closeEgress(key: string): void { this.#s.egress.close(key); this.#s.egress.takeRefused(key); }
  /** Remembers from now on which protected files the server's own git brings, until `end`. A person cannot write any while a command runs. */
  guard(space: UserSpace, id: string): ProtectedGuard {
    const remembered = new Map<string, string>();
    const all = this.#guards.get(id) ?? new Set();
    this.#guards.set(id, all.add(remembered));
    return {
      remembered, settled: async () => { await this.#bringing.get(id); },
      // With the workspace goes the history of its files.
      keep: async (path, by) => { if (this.#busy.get(id) !== "deleting") await this.keepBefore(space, id, path, by); },
      end: () => { all.delete(remembered); if (!all.size && this.#guards.get(id) === all) this.#guards.delete(id); },
    };
  }
  /** Around work of the server's own git that puts other files there. */
  async #bringingFiles<T>(space: UserSpace, id: string, work: () => Promise<T>): Promise<T> {
    // Without the sandbox no command outlives the call that started it.
    if (!this.#s.sandbox().available) return work();
    const { promise, resolve: done } = Promise.withResolvers<void>();
    this.#bringing.set(id, promise);
    try {
      const { host } = this.rootFor(space, id);
      const before = await protectedNow(host).catch(() => undefined);
      try { return await work(); } finally {
        try {
          if (before && this.#guards.has(id)) {
            // What git says is changed is somebody's own work and not what it brought.
            const own = new Set((await this.git(space, id).status()).map(({ path }) => path));
            for (const [path, content] of await broughtSince(host, before, (each) => own.has(each))) for (const remembered of this.#guards.get(id) ?? []) remembered.set(path, content);
          }
        } catch (error) { this.#s.log(`Protected files of workspace ${id}: ${String(error)}`); }
      }
    } finally { if (this.#bringing.get(id) === promise) this.#bringing.delete(id); done(); }
  }

  async describe(space: UserSpace, id: string, isListed = false): Promise<WorkspaceInfo> {
    const row = this.#row(space, id);
    const stored = JSON.parse(String(row.body)) as Stored;
    const { configHash: _hash, checkedStand: _checked, copy: _copy, held, ...shown } = stored;
    if (held) {
      // From what the computer said last, so that a list never waits for a computer.
      const { name, state } = this.#where(space, held);
      return {
        id, version: Number(row.version), createdAt: String(row.created_at), lastUsedAt: String(row.last_used_at), ...shown, limitBytes: 0, busy: "", commands: this.#s.commands(space, id), git: held.git, instructionFiles: held.instructionFiles,
        held: { deviceId: held.deviceId, deviceName: name, state, mode: held.mode, undo: held.undo },
      };
    }
    const busy = this.#busy.get(id) ?? "";
    const offered = stored.kind === "offered" ? this.#describeOffered(space, stored.origin) : undefined;
    // What counts for a copy is shown with it. How many files changed in it is not known until they were counted.
    const ofCopy = stored.copyOf !== undefined && stored.copy ? { trusted: this.trusted(space, id), hosts: this.#stored(space, this.rootOf(space, id)).hosts, copy: { ...stored.copy, madeFor: undefined, changed: this.rootOf(space, id) === id ? null : this.#changes.shown(id, () => this.changesIn(space, id), () => this.#s.changed(space.id)) } } : {};
    const looked = { instructionFiles: [] as string[], git: null as WorkspaceInfo["git"] };
    try {
      const files = this.files(space, id);
      for (const name of ["AGENTS.md", "CLAUDE.md", ".mcp.json"]) if (!busy && (await files.exists(name).catch(cannotRead))) looked.instructionFiles.push(name);
      looked.git = busy ? null : await this.#gitState(space, id, isListed);
    } catch (error) {
      if (!offered) throw error;
      // It went away, or was taken from this person. The entry stays and says so, and the other workspaces are listed all the same.
      if (!offered.problem) offered.problem = error instanceof UserError ? error.message : "The folder cannot be read now.";
    }
    return {
      id, version: Number(row.version), createdAt: String(row.created_at), lastUsedAt: String(row.last_used_at), ...shown, limitBytes: offered ? 0 : this.#s.limitBytes(), busy, commands: this.#s.commands(space, id), ...looked, ...(offered ? { offered } : {}), ...ofCopy,
    };
  }
  #describeOffered(space: UserSpace, name: string): NonNullable<WorkspaceInfo["offered"]> {
    const mine = this.offered?.mine(space.id).find((folder) => folder.name === name);
    return { name, writable: mine?.writable ?? false, problem: mine ? mine.problem : notFound("folder").message, undo: true };
  }
  async list(space: UserSpace): Promise<WorkspaceInfo[]> { return Promise.all(space.db.all("SELECT id FROM workspaces ORDER BY last_used_at DESC").map((row) => this.describe(space, String(row.id), true))); }
  name(space: UserSpace, id: string): string { return this.#stored(space, id).name; }
  /** A copy is trusted only while the workspace it was made of is trusted too. */
  trusted(space: UserSpace, id: string): boolean {
    if (!this.#stored(space, id).trusted) return false;
    const root = this.rootOf(space, id);
    return root === id || this.#stored(space, root).trusted;
  }
  kind(space: UserSpace, id: string): WorkspaceInfo["kind"] { return this.#stored(space, id).kind; }
  /** The address it was cloned from, as it was saved then. Null when it was not cloned. */
  clonedFrom(space: UserSpace, id: string): string | null { const { kind, origin } = this.#stored(space, id); return kind === "clone" ? origin : null; }
  hosts(space: UserSpace, id: string): string[] {
    // A host taken off the administrator's list stops working everywhere at once.
    return this.#stored(space, this.rootOf(space, id)).hosts.filter((host) => this.#s.mayReach(space.id, host));
  }
  allHosts(space: UserSpace): string[] { return space.db.all("SELECT id FROM workspaces").flatMap((row) => this.hosts(space, String(row.id))); }
  #touched(id: string, by?: FilesCaller): void { this.#gitStates.changed(id); this.#changes.changed(id); if (by !== "runner") for (const tell of this.onChanging) tell(id); }
  /** Told when files of a workspace are about to change here, by anybody but another computer that brings its own changes. */
  readonly onChanging: ((id: string) => void)[] = [];
  /** What changed in a copy is measured from another state now. The old number says nothing any more, so it is counted at once. */
  recount(id: string): void { this.#changes.forget(id); }
  touch(space: UserSpace, id: string): void { space.db.run("UPDATE workspaces SET last_used_at = ? WHERE id = ?", now(), id); }

  /** With an `id`, its folder is there already. */
  #create(space: UserSpace, stored: Omit<Stored, "bytes" | "hosts" | "problem" | "configHash">, made?: string): string {
    const id = made ?? newId();
    const body = JSON.stringify({ ...stored, bytes: 0, hosts: [], problem: "", configHash: "" });
    space.db.run("INSERT INTO workspaces VALUES (?, 1, ?, ?, ?, ?, ?)", id, sha256(body), now(), now(), now(), body);
    if (stored.kind !== "offered" && made === undefined) mkdirSync(this.folder(space, id), { recursive: true, mode: 0o700 });
    return id;
  }
  /** The workspace that stands for an offered folder. A person has one for each, however often it is asked for. Nothing is made in the folder. */
  async createOffered(space: UserSpace, folder: string, name: string): Promise<WorkspaceInfo> {
    if (!this.offered) throw notFound("folder");
    this.offered.place(space.id, folder);
    let id = this.offeredId(space, folder);
    if (id === undefined) {
      id = this.#create(space, { name, kind: "offered", origin: folder, trusted: false });
      this.#s.changed(space.id);
    }
    return this.describe(space, id);
  }
  offeredId(space: UserSpace, folder: string): string | undefined {
    const row = space.db.all("SELECT id, body FROM workspaces").find(({ body }) => { const { kind, origin } = JSON.parse(String(body)) as Stored; return kind === "offered" && origin === folder; });
    return row && String(row.id);
  }
  /**
   * Makes a workspace with all files of another one of the same person, also what git ignores, and gives its id. Links are copied as links and never followed.
   * `filled` is awaited when the files stand in their folder and before there is an entry. When it fails, or the disk fills, nothing stays behind.
   * `last` is asked just before the entry is made, with nothing in between.
   */
  async copy(space: UserSpace, from: string, { conversationId, madeFor, notes, filled, last }: { conversationId: string | null; madeFor?: string | undefined; notes: readonly string[]; filled: (id: string, folder: string) => Promise<void>; last: () => void }): Promise<string> {
    const source = this.folder(space, from);
    const root = this.rootOf(space, from);
    const id = newId();
    const host = join(this.#s.root, space.id, id);
    // Under this name what a stop of the server leaves is removed when it starts again.
    const half = `${host}.new`;
    try {
      mkdirSync(half, { recursive: true, mode: 0o700 });
      await copyInside(source, half);
      await filled(id, half);
      // Read now: trust can have been taken back while the files were copied.
      const { name, kind, origin, bytes, configHash: config, notes: before = [], checkedStand, commandsOn } = this.#stored(space, from);
      const body: Stored = {
        name: `Copy of ${name}`.slice(0, 120), kind, origin, trusted: this.trusted(space, from), bytes, hosts: [], problem: "", configHash: config, notes: [...before, ...notes],
        // Never absent: only a workspace from before contents were noted is taken at its word.
        checkedStand: checkedStand ?? null, copyOf: root, copy: { conversationId, madeAt: now(), branch: null, ...(madeFor !== undefined && { madeFor }) },
        // Its commands run where those of the original do, on a copy of its own there.
        ...(commandsOn ? { commandsOn } : {}),
      };
      const text = JSON.stringify(body);
      last();
      renameSync(half, host);
      space.db.run("INSERT INTO workspaces VALUES (?, 1, ?, ?, ?, ?, ?)", id, sha256(text), now(), now(), now(), text);
    } catch (error) {
      for (const folder of [half, host]) await rm(folder, { recursive: true, force: true });
      const { code } = error as NodeJS.ErrnoException;
      if (code === "ENOSPC" || code === "EDQUOT") throw new UserError("unavailable", "The disk is full, so no copy was made.");
      throw error;
    }
    this.#s.changed(space.id);
    return id;
  }
  async createScratch(space: UserSpace, name: string): Promise<WorkspaceInfo> {
    const id = this.#create(space, { name, kind: "scratch", origin: "", trusted: true });
    this.#s.changed(space.id);
    return this.describe(space, id);
  }

  #needSandbox(): void { const sandbox = this.#s.sandbox(); if (!sandbox.available) throw new UserError("unavailable", `This needs the command sandbox, which is not available here: ${sandbox.reason}`); }
  #gitAddress(space: UserSpace, address: string): URL {
    // `git@host:path` is common; the same repository is reachable over https.
    const text = address.trim().replace(/^(?:ssh:\/\/)?git@([^:/]+)[:/](.+)$/, "https://$1/$2");
    if (!URL.canParse(text) || !/^https?:$/.test(new URL(text).protocol)) throw new UserError("invalid", "Use the repository's https address, like https://github.com/owner/name.git.");
    const url = new URL(text);
    if (url.username || url.password) throw new UserError("invalid", "Put the username and token in their own fields, not in the address.");
    if (!this.#s.mayReach(space.id, url.hostname, portOf(url))) throw new UserError("refused", `${url.hostname} is not on the administrator's list of hosts. Ask them to add it.`);
    return url;
  }
  async clone(space: UserSpace, input: { name: string; url: string; branch?: string | undefined; credential?: Credential | undefined }): Promise<WorkspaceInfo> {
    this.#needGit();
    const url = this.#gitAddress(space, input.url);
    if (input.branch && !/^[\w./-]+$/.test(input.branch)) throw new UserError("invalid", "That is not a branch name.");
    const id = this.#create(space, { name: input.name, kind: "clone", origin: url.href, trusted: false });
    if (input.credential) this.#s.secrets.set(space.id, `workspace:${id}:git`, JSON.stringify(input.credential));
    // The person sees the workspace at once, with what is happening to it.
    const cloned: Promise<unknown> = this.git(space, id).clone({ ...(input.branch ? { branch: input.branch } : {}), depth: this.#runner() ? newestCommits : null, progress: () => {}, signal: new AbortController().signal })
      .then(({ lfs, submodules }) => this.#write(space, id, { configHash: configHash(this.folder(space, id)), notes: [...(lfs ? [leftOut.lfs] : []), ...(submodules ? [leftOut.submodules] : [])] }), (error: Error) => this.#write(space, id, { problem: error.message }))
      .catch(() => undefined).finally(() => { if (this.#moving.get(id) === cloned) this.#moving.delete(id); });
    // No command may run before the config is known as the clone left it.
    this.#moving.set(id, cloned);
    void cloned.then(() => this.measure(space, id)).catch(() => undefined).finally(() => this.#s.changed(space.id));
    return this.describe(space, id);
  }

  /** Git on this workspace, for whoever has checked that it is this person's. */
  git(space: UserSpace, id: string): GitWork {
    this.needHere(space, id);
    const folder = this.folder(space, id);
    this.#needGit();
    const run = this.#runner();
    const { kind, origin } = this.#stored(space, id);
    const address = kind === "clone" ? new URL(origin) : null;
    const place: GitPlace = {
      userId: space.id, workspaceId: id, folder, origin: address, credential: () => address && this.credentialFor(space, id, address),
      guarded: (doing, work) => this.#guarded(space, id, doing, work), minding: (work) => this.#noteInUse(space, id).then(() => this.#minding(space, id, work)),
    };
    if (run) return new BuiltInGit(place, { run, root: (writable) => {
      if (writable) { this.#needOwn(space, id); this.#touched(id); }
      return this.rootFor(space, id);
    }, fetch: this.#s.gitFetch(space.id), agent: `NewHarness/${this.#s.version}`, mostBytes: this.#s.limitBytes, waits: (isWaiting) => {
      const doing = this.#busy.get(id);
      if (isWaiting && doing) { this.#waiting.set(id, doing); this.#busy.set(id, "waiting for its turn"); }
      else if (!isWaiting) { const before = this.#waiting.get(id); this.#waiting.delete(id); if (before) this.#busy.set(id, before); }
      this.#s.changed(space.id);
    } });
    return new NativeGit(place, {
      mount: (writable) => {
        if (writable) this.#needOwn(space, id);
        const { host, commands } = this.rootFor(space, id);
        return { host, inside: "/workspace", writable, ...(commands === "read" ? { noLink: true } : {}) };
      },
      temporary: join(space.folder, "tmp"),
      egressSocket: () => this.#s.egress.socket(this.#wayOut(space, id), { user: space.id, purpose: "git", hosts: () => [this.#gitHosts.get(id) ?? ""].filter(Boolean) }),
    });
  }
  #needGit(): void { if (!this.#runner()) this.#needSandbox(); }
  /** Whether git works here, in either way. */
  get hasGit(): boolean { return this.#s.sandbox().available || this.#runner() !== undefined; }
  #runner(): GitRunner | undefined { return this.#s.sandbox().available ? undefined : this.ownGit(); }
  #wayOut(space: UserSpace, id: string): string { return `git:${space.id}:${id}`; }
  /** Whether the repository's config is still the one that the server's clone left. */
  hasOwnConfig(space: UserSpace, id: string): boolean { const { configHash: kept } = this.#stored(space, id); return kept !== "" && kept === configHash(this.folder(space, id)); }
  /** The repository's own config decides where credentials go, so it must be the one the server wrote. */
  #needSameConfig(space: UserSpace, id: string): void {
    if (!this.hasOwnConfig(space, id)) throw new UserError("refused", "This repository's git config has changed since it was cloned, so your credentials are not sent. Clone it again.");
  }
  /** Every use of the origin and of the sign-in. */
  async #guarded<T>(space: UserSpace, id: string, doing: string, work: () => Promise<T>): Promise<T> {
    const stored = this.#stored(space, id);
    if (stored.kind !== "clone") throw new UserError("invalid", "Only a cloned workspace has a git host to talk to.");
    const address = this.#gitAddress(space, stored.origin);
    const run = () => this.#withHost(space, id, doing, address, work);
    // Before there is a config, there is none to compare.
    if (doing === "cloning" && !stored.configHash) return run();
    this.#needQuiet(id);
    // First, because reading takes a moment and nothing may come between the look at the config and git.
    await this.#noteInUse(space, id);
    this.#needQuiet(id);
    this.#needSameConfig(space, id);
    // Only a pull changes files here.
    return doing === "pulling" ? this.#minding(space, id, run) : run();
  }
  async #withHost<T>(space: UserSpace, id: string, doing: string, url: URL, work: () => Promise<T>): Promise<T> {
    if (this.#busy.has(id)) throw new UserError("conflict", `This workspace is busy: ${this.#busy.get(id)}.`);
    // With a token for the whole host, no other port is open, not even the one of plain http.
    const place = url.port ? url.host : this.credentialFor(space, id, url)?.ofHost ? `${url.hostname}:${portOf(url)}` : url.hostname;
    this.#busy.set(id, doing);
    this.#gitHosts.set(id, place);
    try {
      this.#s.changed(space.id);
      await this.#s.applyNetwork();
      return await work();
    } finally {
      this.#busy.delete(id);
      this.#gitHosts.delete(id);
      this.#s.egress.close(this.#wayOut(space, id));
      await this.#s.applyNetwork();
      this.#s.changed(space.id);
    }
  }
  /** `commit`: for a push, exactly the commit that goes to the host. Without it, the newest. */
  async gitAction(space: UserSpace, id: string, asked: "fetch" | "fetch-all" | "pull" | "push", credential?: Credential, commit: string | null = null): Promise<WorkspaceInfo> {
    const action = asked === "fetch-all" ? "fetch" : asked;
    const stored = this.#stored(space, id);
    this.#needOwn(space, id);
    this.#needGit();
    if (stored.kind !== "clone") throw new UserError("invalid", "Only a cloned workspace has a git host to talk to.");
    this.#needQuiet(id);
    this.#needSameConfig(space, id);
    if (credential) this.#s.secrets.set(space.id, `workspace:${this.rootOf(space, id)}:git`, JSON.stringify(credential));
    const branch = this.branch(space, id);
    if (action !== "fetch" && branch === null) throw new UserError("conflict", "The workspace is on no branch, so there is nothing to pull or push. Choose or make a branch first.");
    await this.git(space, id).remote(action, { branch: branch ?? "", all: asked === "fetch-all", ...(commit !== null && { commit }), signal: new AbortController().signal });
    if (action !== "push") await this.measure(space, id);
    return this.describe(space, id);
  }

  /** Trust holds for what the instruction files say, so it is asked for again when they came from elsewhere. In a workspace made here it is not asked for, and for a folder on a computer the person says it there. */
  #asksTrust({ kind }: Stored): boolean { return kind !== "scratch" && kind !== "held"; }
  /** A copy shares what was agreed to with the workspace it was made of, so nobody is asked twice about the same files. */
  #agreementOf(space: UserSpace, id: string, hash = ""): string { return `${this.rootOf(space, id)}/${hash}`; }
  #standFor(space: UserSpace, id: string): Stand | null { return this.offeredName(space, id) === undefined ? (this.stand(space, id) ?? null) : null; }
  /** Whether other files can stand there than when they were last looked at. Others write into an offered folder at any time. */
  #mayDiffer(space: UserSpace, id: string): boolean {
    const { kind, checkedStand } = this.#stored(space, id);
    if (kind === "offered" || !checkedStand || this.#busy.get(id) === "pulling") return true;
    const now = this.stand(space, id);
    return !now || !sameWork(checkedStand, now);
  }
  /** Compares what was read with what the person agreed to, and takes trust back when it is something else. True when it did. */
  async #judge(space: UserSpace, id: string, stand: Stand | null, sources: readonly InstructionSource[] | undefined): Promise<boolean> {
    const stored = this.#stored(space, id);
    if (!stored.trusted || !this.#asksTrust(stored)) return false;
    const agreements = new Agreements(space.db);
    const hash = sources && instructionsHash(sources);
    // Trusted before contents were noted: what stands there now is what was in use.
    if (hash && stored.checkedStand === undefined) agreements.agree(agreedInstructions, this.#agreementOf(space, id, hash), hash);
    if (hash && agreements.agreed(agreedInstructions, this.#agreementOf(space, id, hash), hash)) {
      // In the middle of a pull the next file can be another.
      const checkedStand = this.#busy.get(id) === "pulling" ? null : stand;
      if (JSON.stringify(stored.checkedStand) !== JSON.stringify(checkedStand)) this.#write(space, id, { checkedStand });
      return false;
    }
    // A disk that went away while it was read says nothing about its files.
    this.folder(space, id);
    this.#write(space, id, { trusted: false, checkedStand: null });
    this.#s.changed(space.id);
    await this.#tookTrust(space, [id, ...this.#copiesBelow(space, id)]);
    return true;
  }
  /** The copies of a workspace that is none itself. Their trust ends with its own. */
  #copiesBelow(space: UserSpace, id: string): string[] { return this.rootOf(space, id) === id ? this.copiesOf(space, id) : []; }
  async #tookTrust(space: UserSpace, ids: readonly string[]): Promise<void> {
    for (const id of ids) try { await this.trustTaken(space.id, id); } catch (error) { this.#s.log(`Trust taken back in workspace ${id}: ${String(error)}`); }
  }
  /** Takes trust back when the instruction files are not ones that the person agreed to. True when it did. */
  async checkInstructions(space: UserSpace, id: string): Promise<boolean> {
    const stored = this.#stored(space, id);
    if (!stored.trusted || !this.#asksTrust(stored)) return false;
    const stand = this.#standFor(space, id);
    return this.#judge(space, id, stand, (await this.#readable(space, id))?.sources);
  }
  /** Undefined when they are too long. */
  async #readable(space: UserSpace, id: string): Promise<Instructions | undefined> {
    const files = this.files(space, id);
    try { return await readInstructions(files); } catch (error) { if (error instanceof UserError) return undefined; throw error; }
  }
  /** What new work here reads of the instruction files: nothing without trust. When others may stand there than before, trust is looked at first, on the very texts that are given out. */
  async instructionsFor(space: UserSpace, id: string): Promise<Instructions["whole"]> {
    if (!this.trusted(space, id)) return [];
    try {
      const stand = this.#standFor(space, id);
      const found = await this.#readable(space, id);
      if (this.#asksTrust(this.#stored(space, id)) && this.#mayDiffer(space, id)) await this.#judge(space, id, stand, found?.sources);
      return this.trusted(space, id) ? (found?.whole ?? []) : [];
    } catch (error) {
      // A folder of the server's machine can be away. The work goes on and is told so when it needs a file.
      if (error instanceof UserError && this.has(space, id)) return [];
      throw error;
    }
  }
  /** What a person looks at before they trust a workspace. */
  async instructions(space: UserSpace, id: string): Promise<{ files: InstructionSource[]; hash: string; changed: boolean }> {
    this.needHere(space, id);
    const files = await instructionSources(this.files(space, id));
    const hash = instructionsHash(files);
    const agreements = new Agreements(space.db);
    return { files, hash, changed: agreements.anyBelow(agreedInstructions, this.#agreementOf(space, id)) && !agreements.agreed(agreedInstructions, this.#agreementOf(space, id, hash), hash) };
  }
  /** Before the server's own git does anything, or a copy is made: what the person has in use counts as agreed to, unless git moved since it was looked at. */
  noteInUse(space: UserSpace, id: string): Promise<void> { return this.#noteInUse(space, id); }
  async #noteInUse(space: UserSpace, id: string): Promise<void> {
    if (!this.trusted(space, id) || !this.#asksTrust(this.#stored(space, id))) return;
    const found = this.#mayDiffer(space, id) ? undefined : (await this.#readable(space, id))?.sources;
    if (found) { const hash = instructionsHash(found); new Agreements(space.db).agree(agreedInstructions, this.#agreementOf(space, id, hash), hash); }
    else await this.checkInstructions(space, id);
  }
  /** The server's own git at work on the files: what it brings is looked at after. */
  async #minding<T>(space: UserSpace, id: string, work: () => Promise<T>): Promise<T> {
    // Should the server stop in between, the files have to be looked at before anything reads them.
    if (this.trusted(space, id) && this.#asksTrust(this.#stored(space, id))) this.#write(space, id, { checkedStand: null });
    try { return await this.#bringingFiles(space, id, work); } finally {
      await this.checkInstructions(space, id).catch((error: unknown) => this.#s.log(`Instruction files of workspace ${id}: ${String(error)}`));
    }
  }
  /** Workspaces that were trusted before contents were noted: what stands in them when the server starts counts as agreed to. */
  async noteInstructions(space: UserSpace): Promise<void> {
    for (const { id } of space.db.all("SELECT id FROM workspaces")) {
      if (this.#stored(space, String(id)).checkedStand !== undefined) continue;
      // One that is away now is noted when it is used next.
      try { await this.checkInstructions(space, String(id)); } catch (error) { if (!(error instanceof UserError)) this.#s.log(`Instruction files of workspace ${String(id)}: ${String(error)}`); }
    }
  }

  /** Read from its files, so that it costs nothing to ask. Undefined when it cannot be told. */
  stand(space: UserSpace, id: string): Stand | undefined {
    this.#row(space, id);
    const held = this.heldOf(space, id);
    // What its computer said last.
    if (held) return { place: held.place, move: held.move };
    try { return standOf(this.folder(space, id)); } catch { return undefined; }
  }
  /** The branch it is on, or null. */
  branch(space: UserSpace, id: string): string | null { return branchOf(this.stand(space, id)?.place); }

  /** Waits until the files stand still: a clone, a switch, or files being put back. Work that starts meanwhile would mix the two. */
  async still(id: string, signal?: AbortSignal): Promise<void> {
    while (this.#moving.has(id) && !signal?.aborted) {
      await Promise.race([this.#moving.get(id), ...(signal ? [new Promise<void>((resolve) => { signal.addEventListener("abort", () => resolve(), { once: true }); })] : [])]);
    }
  }
  #needQuiet(id: string): void { if (this.#busy.has(id) || this.#moving.has(id)) throw new UserError("conflict", `This workspace is busy: ${this.#busy.get(id) ?? "cloning"}.`); }
  /** Does something to all of a workspace's files, with nobody else at work in it. `inUse` is asked once nothing new can start. */
  async alone<T>(id: string, doing: string, inUse: () => string | undefined, work: () => Promise<T>): Promise<T> {
    this.#needQuiet(id);
    this.#busy.set(id, doing);
    const done = Promise.withResolvers<void>();
    this.#moving.set(id, done.promise);
    try {
      const reason = inUse();
      if (reason) throw new UserError("conflict", reason);
      // A change to a single file that was let through just before is made first.
      const changed = this.#changed.get(id);
      if (changed) await quiet(changed);
      return await work();
    } finally { this.#busy.delete(id); this.#moving.delete(id); done.resolve(); }
  }

  /** Git of the server changes only what is the server's own. */
  #needOwn(space: UserSpace, id: string): void {
    this.needHere(space, id);
    if (this.#place(space, id)) throw new UserError("refused", "Use git on the machine where this folder is kept.");
  }
  async branches(space: UserSpace, id: string): Promise<Branches> {
    const found = await this.git(space, id).branches();
    return { current: this.branch(space, id) ?? "", more: found.length > mostBranches, branches: found.slice(0, mostBranches) };
  }
  /** Moves the workspace to another branch, or to a new one made where it is now. Nothing that is only in this workspace is lost by it. */
  async switchBranch(space: UserSpace, id: string, branch: string, create: boolean, inUse: () => string | undefined): Promise<WorkspaceInfo> {
    this.#needOwn(space, id);
    const git = this.git(space, id);
    try { await this.alone(id, "switching branch", inUse, () => git.switchTo(branch, create)); } finally { this.#s.changed(space.id); }
    await this.measure(space, id);
    return this.describe(space, id);
  }
  async #gitState(space: UserSpace, id: string, isListed: boolean): Promise<WorkspaceInfo["git"]> {
    const look = async (): Promise<GitState | null> => { if (this.#busy.has(id)) throw new UserError("conflict", "This workspace is busy."); return this.git(space, id).state(); };
    let state: GitState | null = null;
    if (this.#s.sandbox().available) state = await look();
    // It starts a process, which takes a moment for each. A list does not wait for that.
    else if (this.#runner() && isRepository(this.folder(space, id))) state = isListed ? this.#gitStates.shown(id, look, () => this.#s.changed(space.id)) : await this.#gitStates.now(id, look);
    return state;
  }

  /**
   * An uploaded archive becomes a workspace once it is unpacked as a whole. Until then there is none, and nothing of it is left when anything fails.
   * `bytes` is the size that was announced. `room` sets that much aside on the disk until its answer is called.
   */
  async upload(space: UserSpace, fileName: string, body: Readable, { bytes = 0, room }: { bytes?: number; room?: (bytes: number) => Promise<() => void> } = {}): Promise<WorkspaceInfo & { leftOut: number }> {
    const kind = archiveKind(fileName);
    if (!kind) throw new UserError("invalid", "Upload a .zip, .tar or .tar.gz file.");
    const inSandbox = kind === "tar.bz2" || kind === "tar.xz";
    if (inSandbox && !this.#s.sandbox().available) throw new UserError("unavailable", `This server cannot open .${kind} files. Upload a .zip or .tar.gz file.`);
    const limit = this.#s.limitBytes();
    const tooLarge = () => new UserError("invalid", `That is larger than a workspace may be (${(limit / 1e9).toFixed(1)} GB).`);
    if (bytes > limit) throw tooLarge();

    const id = newId();
    const stop = new AbortController();
    const { signal } = stop;
    const { promise: over, resolve: end } = Promise.withResolvers<void>();
    this.#uploads.set(id, { userId: space.id, stop, over });
    /** Room that is set aside now. What was written into it counts by itself from then on. */
    const held = new Set<() => void>();
    let ended = false;
    const setAside = async (more: number): Promise<() => void> => {
      const free = await room?.(more) ?? (() => {});
      const once = () => { held.delete(once); free(); };
      // The answer can come after everything is over.
      if (ended) free(); else held.add(once);
      return once;
    };
    const holding = join(space.folder, "tmp", `upload-${id}`);
    const host = join(this.#s.root, space.id, id);
    let endTurn = () => {};
    try {
      mkdirSync(holding, { recursive: true, mode: 0o700 });
      const archive = join(holding, "archive");
      let size = 0;
      const counted = async function* (parts: AsyncIterable<Buffer>) { for await (const part of parts) { size += part.length; if (size > limit) throw tooLarge(); yield part; } };
      await pipeline(body, counted, createWriteStream(archive, { flags: "wx", mode: 0o600 }), { signal });

      endTurn = await this.#unpacking.take(space.id, signal, stopped);
      const [packed, form] = inSandbox ? [await this.#asTar(holding, kind, limit, setAside, signal), "tar" as ArchiveKind] : [archive, kind];
      mkdirSync(dirname(host), { recursive: true, mode: 0o700 });
      let free = () => {};
      const { leftOut } = await unpack(packed, form, `${host}.new`, { entries: mostEntries, bytes: limit, ms: unpackLimit }, { signal, room: async (more) => { free(); free = await setAside(more); } });
      try {
        // Between the last look and the entry nothing else can happen.
        if (signal.aborted) throw stopped();
        renameSync(`${host}.new`, host);
        this.#create(space, { name: basename(fileName).replace(/\.(zip|tar|tgz|tar\.\w+)$/i, "").slice(0, 120) || "Upload", kind: "upload", origin: basename(fileName).slice(0, 200), trusted: false }, id);
      } catch (error) { for (const folder of [`${host}.new`, host]) await rm(folder, { recursive: true, force: true }); throw error; }
      await this.measure(space, id);
      this.#s.changed(space.id);
      return { ...await this.describe(space, id), leftOut };
    } catch (error) {
      const { code } = error as NodeJS.ErrnoException;
      if (error instanceof UserError) throw error;
      if (code === "ENOSPC" || code === "EDQUOT") throw new UserError("unavailable", "There is no room left. Nothing was changed.");
      // Whoever sent it went away, or the server is closing.
      if (signal.aborted || code === "ECONNRESET" || code === "ERR_STREAM_PREMATURE_CLOSE") throw stopped();
      throw error;
    } finally {
      ended = true;
      endTurn();
      await rm(holding, { recursive: true, force: true });
      for (const free of held) free();
      this.#uploads.delete(id);
      end();
    }
  }
  /** What only other programs can open is made an ordinary .tar, confined like any command. Gives the path of that file, which can be as large as a workspace. */
  async #asTar(holding: string, kind: "tar.bz2" | "tar.xz", limit: number, setAside: (bytes: number) => Promise<() => void>, signal: AbortSignal): Promise<string> {
    await setAside(limit);
    const made = join(holding, "made");
    mkdirSync(made, { mode: 0o700 });
    const most = Math.ceil(limit / 1024);
    const script = `import shutil, sys, ${kind === "tar.xz" ? "lzma" : "bz2"} as packed; shutil.copyfileobj(packed.open("/upload/archive"), sys.stdout.buffer, 1048576)`;
    const { exitCode, timedOut } = await runConfined([{ host: made, inside: "/made", writable: true }, { host: join(holding, "archive"), inside: "/upload/archive", writable: false }], ["/bin/bash", "-c", `ulimit -f ${most}; exec python3 -I -c ${quote(script)} > /made/archive.tar`], { timeoutMs: unpackLimit, signal });
    if (signal.aborted) throw stopped();
    const tar = join(made, "archive.tar");
    if (exitCode === 0) return tar;
    if (timedOut) throw new UserError("invalid", "This took too long, so nothing was unpacked. Leave out what can be made again, such as node_modules.");
    if ((lstatSync(tar, { throwIfNoEntry: false })?.size ?? 0) >= most * 1024) throw new UserError("invalid", `Unpacked, that is larger than a workspace may be (${(limit / 1e9).toFixed(1)} GB).`);
    throw new UserError("invalid", "The archive could not be unpacked: it is damaged or not complete.");
  }
  /** Ends the uploads that are at work, of one person or of all, and waits until nothing of them is left. */
  async stopUploads(userId?: string): Promise<void> {
    const theirs = [...this.#uploads.values()].filter((upload) => userId === undefined || upload.userId === userId);
    for (const { stop } of theirs) stop.abort();
    await Promise.all(theirs.map(({ over }) => over));
  }
  /** Removes what uploads left behind when the server was stopped in the middle of them. */
  async removeUnfinished(space: UserSpace): Promise<void> {
    for (const [folder, pattern] of [[join(this.#s.root, space.id), unfinished], [join(space.folder, "tmp"), holdingName]] as const) {
      let names: string[];
      try { names = readdirSync(folder); } catch (error) { if ((error as NodeJS.ErrnoException).code === "ENOENT") continue; throw error; }
      for (const name of names) { const id = pattern.exec(name)?.[1]; if (id !== undefined && !this.#uploads.has(id)) await rm(join(folder, name), { recursive: true, force: true }); }
    }
  }

  /** Counts what a workspace holds; the limit is checked at upload and clone, and after agent work. */
  async measure(space: UserSpace, id: string): Promise<number> {
    // What lies in an offered folder is not the server's to count, and counting changes the rights of folders that cannot be read.
    if (!ownKinds.includes(this.kind(space, id))) return 0;
    const counted = await folderBytes(this.folder(space, id), { once: true });
    const stored = this.#stored(space, id);
    // Hiding a folder from the count does not make the workspace smaller.
    const bytes = counted.whole ? counted.bytes : Math.max(counted.bytes, stored.bytes);
    const limit = this.#s.limitBytes();
    const problem = bytes > limit ? `This workspace holds ${(bytes / 1e9).toFixed(1)} GB, over its limit of ${(limit / 1e9).toFixed(1)} GB. Delete something in it.` : isOverLimit.test(stored.problem) ? "" : stored.problem;
    this.#write(space, id, { bytes, problem });
    return bytes;
  }
  /** The computer that was chosen for its commands, whether it can be used now or not. Null: this server, also for a workspace that is not there. */
  commandsOn(space: UserSpace, id: string): string | null { return this.has(space, id) ? (this.#stored(space, id).commandsOn ?? null) : null; }
  /** The workspaces for whose commands a computer was chosen. */
  onComputers(space: UserSpace): { id: string; deviceId: string }[] {
    return space.db.all("SELECT id FROM workspaces").flatMap((row) => { const id = String(row.id), deviceId = this.commandsOn(space, id); return deviceId === null ? [] : [{ id, deviceId }]; });
  }
  /** Its commands run on this server again, because the computer cannot be used any more or the person said so. */
  commandsBack(space: UserSpace, id: string): void { this.#write(space, id, { commandsOn: null }); this.#s.changed(space.id); }
  /** Counts it now, or a minute after the last count, so that a busy agent does not keep the disk at work and its last change is still counted. */
  measureAfterWork(space: UserSpace, id: string): void {
    this.#touched(id);
    if (!this.has(space, id) || !ownKinds.includes(this.kind(space, id))) return;
    const counting = this.#counting.get(id);
    if (counting) { counting.again = true; return; }
    const work = { again: true };
    this.#counting.set(id, work);
    void (async () => {
      while (work.again) {
        work.again = false;
        // Deleted meanwhile, or the server is closing: there is nothing to count.
        try { await this.measure(space, id); this.#s.changed(space.id); } catch { break; }
        await new Promise<void>((resolve) => { setTimeout(resolve, 60_000).unref(); });
      }
      this.#counting.delete(id);
    })();
  }
  async update(space: UserSpace, id: string, change: { name?: string | undefined; trusted?: boolean | undefined; hosts?: string[] | undefined; instructionsHash?: string | undefined; commandsOn?: string | null | undefined }): Promise<WorkspaceInfo> {
    this.needHere(space, id);
    const { instructionsHash: shown, hosts, ...stored } = change;
    for (const host of hosts ?? []) if (!this.#s.mayReach(space.id, host)) throw new UserError("refused", `${host} is not on the administrator's list of hosts.`);
    const root = this.rootOf(space, id);
    const checked = change.trusted ? await this.#agree(space, id, shown) : {};
    // Without trust, nothing that was agreed to before stands for anything later. What a copy shares with its original stays the original's.
    if (change.trusted === false && root === id) new Agreements(space.db).forgetBelow(agreedInstructions, this.#agreementOf(space, id));
    this.#write(space, id, { ...Object.fromEntries(Object.entries(stored).filter(([, value]) => value !== undefined)), ...checked, ...(hosts !== undefined && root === id ? { hosts } : {}) });
    // The hosts of a copy are those of its original, so a host allowed here is allowed there.
    if (hosts !== undefined && root !== id) this.#write(space, root, { hosts });
    if (change.trusted === false) await this.#tookTrust(space, this.#copiesBelow(space, id));
    await this.#s.applyNetwork();
    this.#s.changed(space.id);
    return this.describe(space, id);
  }
  /** The person agrees to the instruction files as they are now, which must be those they were shown. A program that names none agrees to what is there. */
  async #agree(space: UserSpace, id: string, shown: string | undefined): Promise<Partial<Stored>> {
    // Half a clone is nothing anyone could agree to.
    this.#needQuiet(id);
    const stand = this.#standFor(space, id);
    const asks = this.#asksTrust(this.#stored(space, id));
    if (!asks && shown === undefined) return {};
    const hash = instructionsHash(await instructionSources(this.files(space, id)));
    if (shown !== undefined && shown !== hash) throw new UserError("conflict", "These files changed while you looked. Look again.");
    this.#needQuiet(id);
    this.#row(space, id);
    if (!asks) return {};
    new Agreements(space.db).agree(agreedInstructions, this.#agreementOf(space, id, hash), hash);
    return { checkedStand: stand };
  }
  /** Gives a copy what it shared with its original, which is about to go: from then on it is a workspace of its own. */
  #setFree(space: UserSpace, id: string, copy: string): void {
    const trusted = this.trusted(space, copy);
    const { hosts } = this.#stored(space, id);
    const git = this.#s.secrets.get(space.id, `workspace:${id}:git`);
    if (git) this.#s.secrets.set(space.id, `workspace:${copy}:git`, git);
    space.db.transaction(() => {
      this.#write(space, copy, { hosts, copyOf: undefined, copy: undefined, ...(trusted ? {} : { trusted: false, checkedStand: null }) });
      new Agreements(space.db).copyBelow(agreedInstructions, `${id}/`, `${copy}/`);
      for (const { rule } of space.db.all("SELECT rule FROM approval_rules WHERE workspace_id = ?", id)) {
        space.db.run("INSERT INTO approval_rules (id, version, hash, updated_at, workspace_id, rule) VALUES (?, 1, ?, ?, ?, ?) ON CONFLICT DO NOTHING", newId(), sha256(String(rule)), now(), copy, String(rule));
      }
      space.db.run("DELETE FROM snapshot_pins WHERE workspace_id = ? AND why = ?", copy, `copy:${copy}`);
    });
    this.#changes.forget(copy);
  }
  /**
   * Removes the entry, and the files only when the server made their folder itself, in this person's own place. An offered folder stays as it is.
   * `mayGo` is asked once nobody can save a file here any more. When it says no everything stays, and this gives false.
   */
  async delete(space: UserSpace, id: string, mayGo?: () => Promise<boolean>): Promise<boolean> {
    const kind = this.kind(space, id);
    if (this.#busy.has(id)) throw new UserError("conflict", `This workspace is busy: ${this.#busy.get(id)}.`);
    // Nothing may begin here while the listeners are waited for.
    this.#busy.set(id, "deleting");
    try {
      if (mayGo && !await this.#holding(id, mayGo)) return false;
      for (const listener of this.#onDelete) try { await listener(space, id); } catch (error) { this.#s.log(`Deleting workspace ${id}: ${String(error)}`); }
    } finally { this.#busy.delete(id); }
    // A copy that is left stands for itself from now on, so what the original's lost trust kept from it is written down in the copy first.
    for (const copy of this.#copiesBelow(space, id)) this.#setFree(space, id, copy);
    space.db.run("DELETE FROM workspaces WHERE id = ?", id);
    space.db.run("DELETE FROM approval_rules WHERE workspace_id = ?", id);
    // Under its own id: what a copy shares with its original is kept there and stays.
    new Agreements(space.db).forgetBelow(agreedInstructions, `${id}/`);
    this.#s.secrets.delete(space.id, `workspace:${id}:git`);
    this.#changed.delete(id);
    this.#gitStates.forget(id);
    this.#changes.forget(id);
    const own = resolve(this.#s.root, space.id);
    const folder = resolve(own, id);
    if (ownKinds.includes(kind) && dirname(folder) === own) rmSync(folder, { recursive: true, force: true });
    this.#s.changed(space.id);
    return true;
  }
  /** Holds up the changes of a model too, and first waits for those that were let through just before. */
  async #holding<T>(id: string, work: () => Promise<T>): Promise<T> {
    const done = Promise.withResolvers<void>(), changed = this.#changed.get(id);
    this.#moving.set(id, done.promise);
    try {
      if (changed) await quiet(changed);
      return await work();
    } finally { this.#moving.delete(id); done.resolve(); }
  }
  async removeAll(userId: string): Promise<void> {
    await this.stopUploads(userId);
    rmSync(join(this.#s.root, userId), { recursive: true, force: true });
  }

  async browse(space: UserSpace, id: string, path: string): Promise<FileEntry[]> { return this.files(space, id).list(path || "/workspace"); }
  /** Where a path stands below the workspace's folder, which itself is "". Undefined for one that leads elsewhere. */
  #below(path: string): string | undefined {
    const full = posix.resolve("/workspace", path);
    return full === "/workspace" ? "" : full.startsWith("/workspace/") && !full.includes("\0") ? full.slice("/workspace/".length) : undefined;
  }
  /** One file, opened without following a link; undefined when it is not there or is no file. For an offered folder it is checked anew that this person may use it. The caller closes it. One on a computer of the person is fetched whole, into a file that has no name any more once this gives it. */
  async open(space: UserSpace, id: string, path: string): Promise<FileHandle | undefined> { return this.heldOf(space, id) ? this.#fetched(space, id, path) : this.#opened(this.rootFor(space, id).host, this.#below(path), "file"); }
  async #fetched(space: UserSpace, id: string, path: string): Promise<FileHandle | undefined> {
    let bytes: Buffer;
    try { bytes = await this.files(space, id).readBytes(path, largestFetched); } catch (error) { if (error instanceof UserError && error.code === "not-found") return undefined; throw error; }
    const folder = join(space.folder, "tmp");
    mkdirSync(folder, { recursive: true, mode: 0o700 });
    const at = join(folder, `fetched-${newId()}`);
    const file = await openFile(at, "wx+", 0o600);
    try { await rm(at, { force: true }); await file.write(bytes, 0, bytes.length, 0); return file; } catch (error) { await file.close(); throw error; }
  }
  async #opened(host: string, below: string | undefined, wanted: "file" | "folder"): Promise<FileHandle | undefined> {
    return below ? openBelow(host, below, wanted).catch((error) => passOver(error, new Set(["ENAMETOOLONG"]))) : undefined;
  }
  /** The workspace, or a folder in it, as `walk` wants it. An offered folder can be a whole disk, so only its single files are given out. */
  async toArchive(space: UserSpace, id: string, path = ""): Promise<{ root: string; below: string }> {
    this.needHere(space, id);
    if (this.#place(space, id)) throw new UserError("refused", "A folder of the server's machine cannot be downloaded as a whole. Download single files.");
    const root = this.folder(space, id);
    const below = this.#below(path);
    if (below === "") return { root, below };
    const folder = await this.#opened(root, below, "folder");
    if (!folder || below === undefined) throw new UserError("not-found", "The server finds no file or folder there that it can read. A link is not followed.");
    await folder.close();
    return { root, below };
  }
  hostChoices(): string[] { return this.#s.hostList(); }
}

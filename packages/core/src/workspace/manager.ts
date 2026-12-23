import { createHash } from "node:crypto";
import { chmodSync, createWriteStream, lstatSync, mkdirSync, readdirSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { type FileHandle, rm } from "node:fs/promises";
import { basename, dirname, join, posix, resolve } from "node:path";
import type { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import type { Branches, CommandStatus, FileEntry, Picture, Workspace as WorkspaceInfo } from "@newharness/protocol";
import { Agreements } from "../agreements/agreements.ts";
import { Turns } from "../archive/turns.ts";
import { type ArchiveKind, archiveKind, stopped, unpack } from "../archive/unpack.ts";
import { openBelow, passOver } from "../archive/walk.ts";
import { notFound, UserError } from "../errors.ts";
import type { OfferedFolders, OfferedPlace } from "../folders/offered.ts";
import { pictureIn, pictureOf } from "../pictures/header.ts";
import { folderBytes } from "../server/upkeep.ts";
import type { Row } from "../storage/database.ts";
import { newId, now, sha256 } from "../storage/ids.ts";
import type { SecretStore } from "../storage/secrets.ts";
import type { UserSpace } from "../users/space.ts";
import type { SandboxEgress } from "./egress.ts";
import { FileError, type FilesCaller, openFiles, quiet, type WorkspaceFiles } from "./files.ts";
import { isMounted, sandboxSource } from "./engines/sandbox.ts";
import { type Instructions, type InstructionSource, instructionSources, instructionsHash, readInstructions } from "./instruction-files.ts";
import { LocalWorkspace, readInside } from "./local.ts";
import { runConfined } from "./programs.ts";
import type { SandboxStatus } from "./sandbox-status.ts";
import type { Root } from "./workspace.ts";

type Stored = { name: string; kind: WorkspaceInfo["kind"]; origin: string; trusted: boolean; bytes: number; hosts: string[]; problem: string; configHash: string;
  /** Where git stood when the instruction files were last compared with what the person agreed to. Null when that has to be done anew, and absent in a workspace from before it was noted. */
  checkedStand?: Stand | null;
};
type Credential = { username: string; password: string };
/** The kinds whose folder the server made for the workspace. Only these are ever removed, copied or given to a program. */
const ownKinds: readonly WorkspaceInfo["kind"][] = ["clone", "upload", "scratch"];
const onlyRead = "this folder is offered for reading only";
const keptAll = "Nothing is deleted in this folder, because there is no undo yet.";
/** One file that the server has no right to does not hide the rest of a workspace. */
const cannotRead = (error: unknown): false => { if (error instanceof UserError && error.code === "refused") return false; throw error; };
const isOverLimit = /^This workspace holds [\d.]+ GB, over its limit of /;
/** The kind of agreement to the content of instruction files. */
const agreedInstructions = "instructions";
const gitLimit = 600_000;
/** What an uploaded archive may hold and take, beside the size of a workspace. */
const mostEntries = 100_000;
const unpackLimit = 600_000;
/** Each can take half a gigabyte of memory, which a small server does not have many times. */
const mostUnpacking = 2;
/** The folder of an upload that is still being unpacked, beside the workspaces. */
const unfinished = /^(\w+)\.(new|inner)$/;
const holdingName = /^upload-(\w+)$/;
/** The server's own git: no hooks, no odd transports, no prompts, no submodules. */
const gitOptions = "-c core.hooksPath=/dev/null -c core.fsmonitor=false -c protocol.allow=never -c protocol.https.allow=always -c protocol.http.allow=always -c credential.helper= -c submodule.recurse=false -c core.askPass=/ask/ask.sh";
/** Fixed here, because a file in the repository can point git at another place for its config, where a command could have written one. */
const ownRepository = { GIT_DIR: "/workspace/.git", GIT_COMMON_DIR: "/workspace/.git", GIT_WORK_TREE: "/workspace" };
/** Newest first; more than this nobody looks through. */
const mostBranches = 500;
/** What git itself takes as a branch name. In quotes, and behind `refs/heads/`, it is nothing but a name to the shell and to git. */
const isBranchName = (name: string) => name !== "" && name.length <= 250 && !/[\s\p{C}~^:?*[\\]|\.\.|\/\/|@\{|^[-/.]|\/\.|[/.]$|\.lock(\/|$)/u.test(name) && name !== "@" && name !== "HEAD";
/** One that can also stand in a sentence to a model, or be given to a new branch. */
const isPlainName = (name: string) => isBranchName(name) && !/["'`$<>|;&(){}]/.test(name);
const branchOf = (place: string | undefined): string | null => { const name = /^refs\/heads\/(.+)$/.exec(place ?? "")?.[1]; return name && isBranchName(name) ? name : null; };
export const shownBranch = (place: string): string | null => { const name = branchOf(place); return name && isPlainName(name) ? name : null; };
/**
 * Where a workspace's git stands. `place`: `refs/heads/<name>`, `detached:<commit>`, or "" without git. `move`: the last time git put the files of
 * another commit there, so that a new branch made on the spot, whose files are the same, is not taken for a move.
 */
export type Stand = { place: string; move: string };
/** Whether what was seen at `then` are still the files of the same work: git moved to no other commit since, or it is on the same branch again. */
export const sameWork = (then: Stand, now: Stand): boolean => then.place === now.place || then.move === now.move || then.place === "";
/** Names repositories inside the workspace, or below a folder, where the target has a file. Git would remove them, with everything only they hold. */
const nestedInTheWay = (target: string) => `g ls-files -sz | while IFS= read -r -d '' entry; do case "$entry" in 160000\\ *) ;; *) continue;; esac; path=\${entry#*$'\\t'}; [ -d "$path" ] && [ -n "$(ls -A -- "$path")" ] || continue; at=$path; while :; do case "$(GIT_LITERAL_PATHSPECS=1 g ls-tree ${target} -- "$at")" in 100*|120*) printf '%s\\n' "$path"; break;; esac; case "$at" in */*) at=\${at%/*};; *) break;; esac; done; done`;
const quote = (text: string) => `'${text.replace(/'/g, "'\\''")}'`;

export type WorkspaceServices = {
  root: string; secrets: SecretStore; egress: SandboxEgress; sandbox: () => SandboxStatus; applyNetwork: () => Promise<void>; limitBytes: () => number;
  mayReach: (userId: string, host: string) => boolean; hostList: () => string[];
  /** Where the commands of agents in this workspace run. */
  commands: (space: UserSpace, id: string) => CommandStatus; changed: (userId: string) => void; log: (line: string) => void;
};

/** A person's workspaces: folders on the server, each inside that person's own tree. */
export class WorkspaceManager {
  readonly #s: WorkspaceServices;
  readonly #busy = new Map<string, string>();
  /** Workspaces whose files are being replaced as a whole, until when. */
  readonly #moving = new Map<string, Promise<unknown>>();
  readonly #gitHosts = new Map<string, string>();
  /** Folders of workspaces whose files were opened for changes. */
  readonly #changed = new Map<string, string>();
  /** Workspaces counted within the last minute, and whether there was agent work since. */
  readonly #counting = new Map<string, { again: boolean }>();
  /** Uploads that are at work, by the id their workspace will have. */
  readonly #unpacking = new Turns(mostUnpacking);
  readonly #uploads = new Map<string, { userId: string; stop: AbortController; over: Promise<void> }>();
  /** Whether a command runs in the sandbox on this workspace now, in any conversation. */
  commandRuns: (workspaceId: string) => boolean = () => false;
  /** The folders of the server's machine, and whom they are offered to; set by their feature. Without it none can be reached. */
  offered: OfferedFolders | undefined;
  /** Told of each temporary file in such a folder before it is made and when it is gone. */
  temporaryIn: (folder: string, path: string, there: boolean) => void = () => {};
  /** Awaited after trust in a workspace was taken back. */
  trustTaken: (userId: string, id: string) => Promise<void> = async () => {};
  constructor(services: WorkspaceServices) { this.#s = services; }

  /** Hosts a clone, fetch or push is using right now, for the network helper. */
  gitHosts(): string[] { return [...new Set(this.#gitHosts.values())]; }
  /** Where its files are. For an offered folder it is checked anew that this person may use it, and it throws when not. */
  folder(space: UserSpace, id: string): string { return this.#place(space, id)?.host ?? join(this.#s.root, space.id, id); }
  /** Whether there is such a workspace, also while the disk with its files is away. */
  has(space: UserSpace, id: string): boolean { return space.db.get("SELECT 1 AS one FROM workspaces WHERE id = ?", id) !== undefined; }
  /** The person's workspaces without folders of the server's machine, the last used first. */
  own(space: UserSpace): { id: string; name: string }[] {
    return space.db.all("SELECT id FROM workspaces ORDER BY last_used_at DESC").map((row) => String(row.id)).filter((id) => this.offeredName(space, id) === undefined).map((id) => ({ id, name: this.name(space, id) }));
  }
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
    const place = this.#place(space, id);
    if (!place) return { inside: "/workspace", host: join(this.#s.root, space.id, id), writable: true };
    return { inside: "/workspace", host: place.host, writable: place.writable, commands: "read", ...(place.writable ? {} : { refusal: onlyRead }), temporary: (path, there) => this.temporaryIn(place.name, path, there) };
  }
  /** Why no copy may be made of it, or undefined. A copy of an offered folder would lead to the real one. */
  copyRefusal(space: UserSpace, id: string): string | undefined { return this.offeredName(space, id) === undefined ? undefined : "A folder of the server's machine cannot be copied here."; }
  /** Why it cannot be given to an MCP server that is a program, or undefined. */
  programRefusal(space: UserSpace, id: string): string | undefined { return ownKinds.includes(this.kind(space, id)) ? undefined : "A folder of the server's machine cannot be given to an MCP server."; }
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
  files(space: UserSpace, id: string): LocalWorkspace {
    this.folder(space, id);
    return new LocalWorkspace({ roots: () => [{ ...this.rootFor(space, id), writable: false }], spillFolder: join(space.folder, "tmp"), commands: sandboxSource(this.#s.sandbox) });
  }

  /** The files of a workspace for changes by this caller. Meanwhile somebody may replace all of them: then a person is told, and the work of a model waits. */
  filesFor(space: UserSpace, id: string, caller: FilesCaller): WorkspaceFiles {
    const root = this.rootFor(space, id);
    const { host } = root;
    this.#changed.set(id, host);
    const before = {
      person: async () => { const doing = this.#busy.get(id); if (this.#moving.has(id) || doing === "pulling") throw new FileError("EBUSY", `This workspace is busy: ${doing ?? "cloning"}.`); },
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
      },
      ...(root.refusal ? { refusal: root.refusal } : {}), ...(root.temporary ? { temporary: root.temporary } : {}), ...(root.commands === "read" && caller !== "person" ? { keepsAll: keptAll } : {}),
    });
  }

  async describe(space: UserSpace, id: string): Promise<WorkspaceInfo> {
    const row = this.#row(space, id);
    const stored = JSON.parse(String(row.body)) as Stored;
    const { configHash: _hash, checkedStand: _checked, ...shown } = stored;
    const busy = this.#busy.get(id) ?? "";
    const offered = stored.kind === "offered" ? this.#describeOffered(space, stored.origin) : undefined;
    const looked = { instructionFiles: [] as string[], git: null as WorkspaceInfo["git"] };
    try {
      const files = this.files(space, id);
      for (const name of ["AGENTS.md", "CLAUDE.md", ".mcp.json"]) if (!busy && (await files.exists(name).catch(cannotRead))) looked.instructionFiles.push(name);
      looked.git = busy ? null : await this.#gitState(space, id);
    } catch (error) {
      if (!offered) throw error;
      // It went away, or was taken from this person. The entry stays and says so, and the other workspaces are listed all the same.
      if (!offered.problem) offered.problem = error instanceof UserError ? error.message : "The folder cannot be read now.";
    }
    return {
      id, version: Number(row.version), createdAt: String(row.created_at), lastUsedAt: String(row.last_used_at), ...shown, limitBytes: offered ? 0 : this.#s.limitBytes(), busy, commands: this.#s.commands(space, id), ...looked, ...(offered ? { offered } : {}),
    };
  }
  #describeOffered(space: UserSpace, name: string): NonNullable<WorkspaceInfo["offered"]> {
    const mine = this.offered?.mine(space.id).find((folder) => folder.name === name);
    return { name, writable: mine?.writable ?? false, problem: mine ? mine.problem : notFound("folder").message, undo: false };
  }
  async list(space: UserSpace): Promise<WorkspaceInfo[]> { return Promise.all(space.db.all("SELECT id FROM workspaces ORDER BY last_used_at DESC").map((row) => this.describe(space, String(row.id)))); }
  name(space: UserSpace, id: string): string { return this.#stored(space, id).name; }
  trusted(space: UserSpace, id: string): boolean { return this.#stored(space, id).trusted; }
  kind(space: UserSpace, id: string): WorkspaceInfo["kind"] { return this.#stored(space, id).kind; }
  hosts(space: UserSpace, id: string): string[] {
    // A host taken off the administrator's list stops working everywhere at once.
    return this.#stored(space, id).hosts.filter((host) => this.#s.mayReach(space.id, host));
  }
  allHosts(space: UserSpace): string[] { return space.db.all("SELECT id FROM workspaces").flatMap((row) => this.hosts(space, String(row.id))); }
  touch(space: UserSpace, id: string): void { space.db.run("UPDATE workspaces SET last_used_at = ? WHERE id = ?", now(), id); }

  /** With an `id`, its folder is there already. */
  #create(space: UserSpace, stored: Omit<Stored, "bytes" | "hosts" | "problem" | "configHash" | "checkedStand">, made?: string): string {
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
    if (!this.#s.mayReach(space.id, url.hostname)) throw new UserError("refused", `${url.hostname} is not on the administrator's list of hosts. Ask them to add it.`);
    return url;
  }
  async clone(space: UserSpace, input: { name: string; url: string; branch?: string | undefined; credential?: Credential | undefined }): Promise<WorkspaceInfo> {
    this.#needSandbox();
    const url = this.#gitAddress(space, input.url);
    if (input.branch && !/^[\w./-]+$/.test(input.branch)) throw new UserError("invalid", "That is not a branch name.");
    const id = this.#create(space, { name: input.name, kind: "clone", origin: url.href, trusted: false });
    if (input.credential) this.#s.secrets.set(space.id, `workspace:${id}:git`, JSON.stringify(input.credential));
    // The person sees the workspace at once, with what is happening to it.
    const cloned: Promise<unknown> = this.#git(space, id, "cloning", url, `clone --no-recurse-submodules ${input.branch ? `--branch ${quote(input.branch)}` : ""} -- ${quote(url.href)} .`)
      .then(() => this.#write(space, id, { configHash: this.#configHash(space, id) }), (error: Error) => this.#write(space, id, { problem: error.message }))
      .catch(() => undefined).finally(() => { if (this.#moving.get(id) === cloned) this.#moving.delete(id); });
    // No command may run before the config is known as the clone left it.
    this.#moving.set(id, cloned);
    void cloned.then(() => this.measure(space, id)).catch(() => undefined).finally(() => this.#s.changed(space.id));
    return this.describe(space, id);
  }
  #configHash(space: UserSpace, id: string): string {
    const root = this.folder(space, id);
    const config = this.#small(root, ".git/config", 10_000_000);
    return config ? createHash("sha256").update(config).digest("hex") : "";
  }

  async #git(space: UserSpace, id: string, doing: string, url: URL, command: string): Promise<string> {
    if (this.#busy.has(id)) throw new UserError("conflict", `This workspace is busy: ${this.#busy.get(id)}.`);
    this.#busy.set(id, doing);
    this.#gitHosts.set(id, url.host.includes(":") ? url.host : url.hostname);
    const ask = join(space.folder, "tmp", `ask-${id}`);
    const key = `git:${space.id}:${id}`;
    try {
      this.#s.changed(space.id);
      mkdirSync(ask, { recursive: true, mode: 0o700 });
      writeFileSync(join(ask, "ask.sh"), '#!/bin/sh\ncase "$1" in Username*) printf "%s" "$NH_GIT_USERNAME";; *) printf "%s" "$NH_GIT_PASSWORD";; esac\n');
      chmodSync(join(ask, "ask.sh"), 0o700);
      await this.#s.applyNetwork();
      const egressSocket = await this.#s.egress.socket(key, { user: space.id, purpose: "git", hosts: () => [this.#gitHosts.get(id) ?? ""].filter(Boolean) });
      const credential = JSON.parse(this.#s.secrets.get(space.id, `workspace:${id}:git`) ?? "null") as Credential | null;
      const result = await runConfined([{ host: this.folder(space, id), inside: "/workspace", writable: true }, { host: ask, inside: "/ask", writable: false }], ["/bin/bash", "-c", `git ${gitOptions} ${command} 2>&1`], {
        timeoutMs: gitLimit, ...(egressSocket ? { egressSocket } : {}), environment: { ...(doing === "cloning" ? {} : ownRepository), ...(credential ? { NH_GIT_USERNAME: credential.username, NH_GIT_PASSWORD: credential.password } : {}) },
      });
      if (result.exitCode !== 0) {
        const text = result.output.trim().split("\n").filter((line) => !/^(remote: )?(Enumerating|Counting|Compressing|Receiving|Resolving)/.test(line)).slice(-4).join(" ");
        throw new UserError("unavailable", /Authentication failed|could not read (Username|Password)|403/i.test(text) ? "The git host refused the username or token." : `Git said: ${text.slice(0, 400) || "nothing"}`);
      }
      return result.output;
    } finally {
      this.#busy.delete(id);
      this.#gitHosts.delete(id);
      this.#s.egress.close(key);
      rmSync(ask, { recursive: true, force: true });
      await this.#s.applyNetwork();
      this.#s.changed(space.id);
    }
  }
  async gitAction(space: UserSpace, id: string, action: "fetch" | "pull" | "push", credential?: Credential): Promise<WorkspaceInfo> {
    const stored = this.#stored(space, id);
    this.#needOwn(space, id);
    this.#needSandbox();
    if (stored.kind !== "clone") throw new UserError("invalid", "Only a cloned workspace has a git host to talk to.");
    this.#needQuiet(id);
    // First, because reading takes a moment and nothing may come between the look at the config and git.
    await this.#noteInUse(space, id);
    // The repository's own config decides where credentials go, so it must be the one the server wrote.
    if (!stored.configHash || stored.configHash !== this.#configHash(space, id)) throw new UserError("refused", "This repository's git config has changed since it was cloned, so your credentials are not sent. Clone it again.");
    if (credential) this.#s.secrets.set(space.id, `workspace:${id}:git`, JSON.stringify(credential));
    const branch = this.branch(space, id);
    if (action !== "fetch" && branch === null) throw new UserError("conflict", "The workspace is on no branch, so there is nothing to pull or push. Choose or make a branch first.");
    // Each names both sides, so that nothing has to be noted in the config.
    const command = { fetch: "fetch --prune --no-recurse-submodules origin", pull: `pull --ff-only --no-recurse-submodules origin ${quote(`refs/heads/${branch}`)}`, push: `push --no-recurse-submodules origin ${quote(`HEAD:refs/heads/${branch}`)}` }[action];
    const address = this.#gitAddress(space, stored.origin);
    const work = () => this.#git(space, id, `${action}ing`, address, command);
    // Only a pull changes files here.
    await (action === "pull" ? this.#minding(space, id, work) : work());
    if (action !== "push") await this.measure(space, id);
    return this.describe(space, id);
  }

  /** Trust holds for what the instruction files say, so it is asked for again when they came from elsewhere. In a workspace made here it is not asked for. */
  #asksTrust({ kind }: Stored): boolean { return kind !== "scratch"; }
  #agreementOf(id: string, hash = ""): string { return `${id}/${hash}`; }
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
    if (hash && stored.checkedStand === undefined) agreements.agree(agreedInstructions, this.#agreementOf(id, hash), hash);
    if (hash && agreements.agreed(agreedInstructions, this.#agreementOf(id, hash), hash)) {
      // In the middle of a pull the next file can be another.
      const checkedStand = this.#busy.get(id) === "pulling" ? null : stand;
      if (JSON.stringify(stored.checkedStand) !== JSON.stringify(checkedStand)) this.#write(space, id, { checkedStand });
      return false;
    }
    // A disk that went away while it was read says nothing about its files.
    this.folder(space, id);
    this.#write(space, id, { trusted: false, checkedStand: null });
    this.#s.changed(space.id);
    try { await this.trustTaken(space.id, id); } catch (error) { this.#s.log(`Trust taken back in workspace ${id}: ${String(error)}`); }
    return true;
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
    const files = await instructionSources(this.files(space, id));
    const hash = instructionsHash(files);
    const agreements = new Agreements(space.db);
    return { files, hash, changed: agreements.anyBelow(agreedInstructions, this.#agreementOf(id)) && !agreements.agreed(agreedInstructions, this.#agreementOf(id, hash), hash) };
  }
  /** Before the server's own git does anything: what the person has in use counts as agreed to, unless git moved since it was looked at. */
  async #noteInUse(space: UserSpace, id: string): Promise<void> {
    if (!this.trusted(space, id) || !this.#asksTrust(this.#stored(space, id))) return;
    const found = this.#mayDiffer(space, id) ? undefined : (await this.#readable(space, id))?.sources;
    if (found) { const hash = instructionsHash(found); new Agreements(space.db).agree(agreedInstructions, this.#agreementOf(id, hash), hash); }
    else await this.checkInstructions(space, id);
  }
  /** The server's own git at work on the files: what it brings is looked at after. */
  async #minding<T>(space: UserSpace, id: string, work: () => Promise<T>): Promise<T> {
    // Should the server stop in between, the files have to be looked at before anything reads them.
    if (this.trusted(space, id) && this.#asksTrust(this.#stored(space, id))) this.#write(space, id, { checkedStand: null });
    try { return await work(); } finally {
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
    try {
      const root = this.folder(space, id);
      if (!lstatSync(join(root, ".git"), { throwIfNoEntry: false })) return { place: "", move: "" };
      const head = Buffer.from(this.#small(root, ".git/HEAD", 1000) ?? "").toString("utf8").trim();
      // Git writes `.invalid` where the branch is kept in another format, which says nothing.
      const ref = /^ref: (refs\/\S+)$/.exec(head)?.[1];
      const place = ref && !ref.endsWith("/.invalid") ? ref : /^[0-9a-f]{40,64}$/.test(head) ? `detached:${head}` : undefined;
      if (!place) return undefined;
      const log = this.#small(root, ".git/logs/HEAD", 20_000_000);
      // Without its log, any other place counts as a move.
      if (!log) return { place, move: `none:${place}` };
      const moves = Buffer.from(log).toString("utf8").split("\n").filter((line) => line.includes("\tcheckout: moving from ") && line.slice(0, line.indexOf(" ")) !== line.split(" ", 2)[1]);
      return { place, move: moves.length ? sha256(moves.at(-1) as string) : "" };
    } catch { return undefined; }
  }
  /** What is in the folder may have been written by a model, so links are not followed and only a plain file of a sensible size is read. */
  #small(root: string, path: string, most: number): Uint8Array | undefined {
    const size = lstatSync(join(root, path), { throwIfNoEntry: false })?.size;
    return size === undefined || size > most ? undefined : readInside(root, join(root, path));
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

  /** The server's own git on the files alone, without any network. */
  async #gitHere(space: UserSpace, id: string, script: string, writable = false): Promise<{ exitCode: number | null; output: string }> {
    const { host, commands } = this.rootFor(space, id);
    if (writable) this.#needOwn(space, id);
    // An offered folder can be a whole disk, and nobody waits minutes for the name of its branch.
    return runConfined([{ host, inside: "/workspace", writable, ...(commands === "read" ? { noLink: true } : {}) }], ["/bin/bash", "-c", `g() { git ${gitOptions} "$@"; }; ${script}`], { timeoutMs: commands === "read" ? 10_000 : 120_000, environment: ownRepository });
  }
  /** Git of the server changes only what is the server's own. */
  #needOwn(space: UserSpace, id: string): void {
    if (this.#place(space, id)) throw new UserError("refused", "Use git on the machine where this folder is kept.");
  }
  /** What git answers, without its warnings, which are only for the message when it fails. */
  async #gitSays(space: UserSpace, id: string, command: string, writable = false): Promise<string> {
    const { exitCode, output } = await this.#gitHere(space, id, `{ ${command}; } 2>/tmp/said || { code=$?; cat /tmp/said; exit $code; }`, writable);
    if (exitCode !== 0) throw new UserError("unavailable", `Git said: ${output.trim().slice(-400) || "nothing"}`);
    return output;
  }
  #needGit(space: UserSpace, id: string): void {
    const root = this.folder(space, id);
    this.#needSandbox();
    if (!lstatSync(join(root, ".git"), { throwIfNoEntry: false })?.isDirectory()) throw new UserError("unavailable", "This workspace has no git repository, so it has no branches.");
    if (lstatSync(join(root, ".git/reftable"), { throwIfNoEntry: false })) throw new UserError("unavailable", "This repository keeps its branches in a format that is not supported here (reftable).");
  }
  async branches(space: UserSpace, id: string): Promise<Branches> {
    this.#needGit(space, id);
    const lines = (await this.#gitSays(space, id, "g for-each-ref --sort=-committerdate --format='%(refname)' refs/heads refs/remotes/origin")).split("\n");
    const found = new Map<string, boolean>();
    for (const line of lines) {
      const [, where, name = ""] = /^refs\/(heads|remotes\/origin)\/(.+)$/.exec(line) ?? [];
      if (!isBranchName(name)) continue;
      if (where === "heads") found.set(name, true);
      else if (!found.has(name)) found.set(name, false);
    }
    return { current: this.branch(space, id) ?? "", more: found.size > mostBranches, branches: [...found].slice(0, mostBranches).map(([name, local]) => ({ name, local })) };
  }
  /** Moves the workspace to another branch, or to a new one made where it is now. Nothing that is only in this workspace is lost by it. */
  async switchBranch(space: UserSpace, id: string, branch: string, create: boolean, inUse: () => string | undefined): Promise<WorkspaceInfo> {
    this.#needOwn(space, id);
    this.#needGit(space, id);
    if (!(create ? isPlainName(branch) : isBranchName(branch))) throw new UserError("invalid", "That is not a name a branch can have.");
    try {
      await this.alone(id, "switching branch", inUse, () => this.#noteInUse(space, id).then(() => this.#minding(space, id, async () => {
        const has = async (ref: string) => (await this.#gitHere(space, id, `g show-ref --verify --quiet ${quote(ref)}`)).exitCode === 0;
        const local = await has(`refs/heads/${branch}`);
        const onHost = await has(`refs/remotes/origin/${branch}`);
        if (create && (local || onHost)) throw new UserError("conflict", `There is a branch named ${branch} already.`);
        if (!create && !local && !onHost) throw new UserError("not-found", `There is no branch named ${branch} here. Fetch first if it is new on the git host.`);
        if (!create) {
          const changed = (await this.#gitSays(space, id, "g status --porcelain --untracked-files=no --ignore-submodules=all")).split("\n").filter(Boolean).length;
          if (changed) throw new UserError("conflict", `${changed === 1 ? "1 file has changes that are" : `${changed} files have changes that are`} not committed. Commit them first, or make a new branch, which takes them along.`);
          // Between branches, commits that no branch holds would be out of reach afterwards.
          if (!this.branch(space, id) && !/^refs\//m.test(await this.#gitSays(space, id, "g for-each-ref --count=1 --contains HEAD --format='%(refname)' refs/heads refs/remotes refs/tags"))) {
            throw new UserError("conflict", "The workspace has commits that are on no branch, and switching would lose them. Make a new branch first, which keeps them.");
          }
        }
        const target = quote(local ? `refs/heads/${branch}` : `refs/remotes/origin/${branch}`);
        if (!create) {
          const lost = (await this.#gitSays(space, id, nestedInTheWay(target))).trim();
          if (lost) throw new UserError("conflict", `${lost.split("\n")[0]} is a repository of its own, and ${branch} has a file in its place, so switching would delete it. Move it out of the workspace first.`);
          // Made before any file is touched: git finds out only afterwards that a name cannot be had beside another, such as a/b beside a.
          if (!local) await this.#gitSays(space, id, `g branch --no-track ${quote(branch)} ${target}`, true);
        }
        // Git also takes ignored files for something it may write over, unless told otherwise. And nothing is noted in the config, which must stay as the clone left it.
        try { await this.#gitSays(space, id, create ? `g switch --no-overwrite-ignore --no-track -c ${quote(branch)}` : `g switch --no-overwrite-ignore --no-guess ${quote(branch)}`, true); }
        catch (error) {
          if (!create && !local && this.branch(space, id) !== branch) await this.#gitHere(space, id, `g update-ref -d ${quote(`refs/heads/${branch}`)}`, true);
          throw error;
        }
      })));
    } finally { this.#s.changed(space.id); }
    await this.measure(space, id);
    return this.describe(space, id);
  }
  async #gitState(space: UserSpace, id: string): Promise<WorkspaceInfo["git"]> {
    if (!this.#s.sandbox().available || !lstatSync(join(this.folder(space, id), ".git"), { throwIfNoEntry: false })?.isDirectory()) return null;
    // A branch follows the one of its name on the host. One the host does not have is all to push.
    const script = "g status --porcelain=v2 --branch --ignore-submodules=all || exit 1; b=$(g symbolic-ref -q HEAD) || exit 0; b=${b#refs/heads/}; printf '\\n# between '; g rev-list --left-right --count \"HEAD...refs/remotes/origin/$b\" -- 2>/dev/null || g rev-list --count HEAD --not --remotes=origin -- 2>/dev/null || true";
    const { exitCode, output } = await this.#gitHere(space, id, script);
    if (exitCode !== 0) return null;
    const [, ahead = "0", behind = "0"] = (this.kind(space, id) === "clone" && /^# between (\d+)(?:\s+(\d+))?/m.exec(output)) || [];
    return { branch: /^# branch\.head (.+)$/m.exec(output)?.[1] ?? "", changed: output.split("\n").filter((line) => /^[12u?] /.test(line)).length, ahead: Number(ahead), behind: Number(behind) };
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
    if (this.offeredName(space, id) !== undefined) return 0;
    const counted = await folderBytes(this.folder(space, id), { once: true });
    const stored = this.#stored(space, id);
    // Hiding a folder from the count does not make the workspace smaller.
    const bytes = counted.whole ? counted.bytes : Math.max(counted.bytes, stored.bytes);
    const limit = this.#s.limitBytes();
    const problem = bytes > limit ? `This workspace holds ${(bytes / 1e9).toFixed(1)} GB, over its limit of ${(limit / 1e9).toFixed(1)} GB. Delete something in it.` : isOverLimit.test(stored.problem) ? "" : stored.problem;
    this.#write(space, id, { bytes, problem });
    return bytes;
  }
  /** Counts it now, or a minute after the last count, so that a busy agent does not keep the disk at work and its last change is still counted. */
  measureAfterWork(space: UserSpace, id: string): void {
    if (!this.has(space, id) || this.offeredName(space, id) !== undefined) return;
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
  async update(space: UserSpace, id: string, change: { name?: string | undefined; trusted?: boolean | undefined; hosts?: string[] | undefined; instructionsHash?: string | undefined }): Promise<WorkspaceInfo> {
    const { instructionsHash: shown, ...stored } = change;
    for (const host of change.hosts ?? []) if (!this.#s.mayReach(space.id, host)) throw new UserError("refused", `${host} is not on the administrator's list of hosts.`);
    const checked = change.trusted ? await this.#agree(space, id, shown) : {};
    // Without trust, nothing that was agreed to before stands for anything later.
    if (change.trusted === false) new Agreements(space.db).forgetBelow(agreedInstructions, this.#agreementOf(id));
    this.#write(space, id, { ...Object.fromEntries(Object.entries(stored).filter(([, value]) => value !== undefined)), ...checked });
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
    new Agreements(space.db).agree(agreedInstructions, this.#agreementOf(id, hash), hash);
    return { checkedStand: stand };
  }
  /** Removes the entry, and the files only when the server made their folder itself, in this person's own place. An offered folder stays as it is. */
  async delete(space: UserSpace, id: string): Promise<void> {
    const kind = this.kind(space, id);
    if (this.#busy.has(id)) throw new UserError("conflict", `This workspace is busy: ${this.#busy.get(id)}.`);
    space.db.run("DELETE FROM workspaces WHERE id = ?", id);
    space.db.run("DELETE FROM approval_rules WHERE workspace_id = ?", id);
    new Agreements(space.db).forgetBelow(agreedInstructions, this.#agreementOf(id));
    this.#s.secrets.delete(space.id, `workspace:${id}:git`);
    this.#changed.delete(id);
    const own = resolve(this.#s.root, space.id);
    const folder = resolve(own, id);
    if (ownKinds.includes(kind) && dirname(folder) === own) rmSync(folder, { recursive: true, force: true });
    this.#s.changed(space.id);
  }
  async removeAll(userId: string): Promise<void> {
    await this.stopUploads(userId);
    rmSync(join(this.#s.root, userId), { recursive: true, force: true });
  }

  async browse(space: UserSpace, id: string, path: string): Promise<FileEntry[]> { return this.files(space, id).list(path || "/workspace"); }
  async file(space: UserSpace, id: string, path: string): Promise<{ text: string | null; bytes: number; picture: Picture | null }> {
    const file = await this.open(space, id, path);
    if (file) {
      // The size of a picture is all that is asked here, so it may be larger than a text.
      try { const { picture } = await pictureIn(file); if (picture && picture.mediaType !== "image/svg+xml") return { bytes: (await file.stat()).size, text: null, picture }; }
      finally { await file.close(); }
    }
    const bytes = await this.files(space, id).readBytes(path, 5_000_000);
    return { bytes: bytes.length, text: bytes.subarray(0, 8000).includes(0) ? null : bytes.toString("utf8"), picture: pictureOf(bytes) ?? null };
  }
  /** Where a path stands below the workspace's folder, which itself is "". Undefined for one that leads elsewhere. */
  #below(path: string): string | undefined {
    const full = posix.resolve("/workspace", path);
    return full === "/workspace" ? "" : full.startsWith("/workspace/") && !full.includes("\0") ? full.slice("/workspace/".length) : undefined;
  }
  /** One file, opened without following a link; undefined when it is not there or is no file. For an offered folder it is checked anew that this person may use it. The caller closes it. */
  async open(space: UserSpace, id: string, path: string): Promise<FileHandle | undefined> { return this.#opened(this.rootFor(space, id).host, this.#below(path), "file"); }
  async #opened(host: string, below: string | undefined, wanted: "file" | "folder"): Promise<FileHandle | undefined> {
    return below ? openBelow(host, below, wanted).catch((error) => passOver(error, new Set(["ENAMETOOLONG"]))) : undefined;
  }
  /** The workspace, or a folder in it, as `walk` wants it. An offered folder can be a whole disk, so only its single files are given out. */
  async toArchive(space: UserSpace, id: string, path = ""): Promise<{ root: string; below: string }> {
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

import { createHash } from "node:crypto";
import { chmodSync, createWriteStream, existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import type { IncomingMessage } from "node:http";
import { basename, join } from "node:path";
import type { Branches, FileEntry, Workspace as WorkspaceInfo } from "@newharness/protocol";
import { notFound, UserError } from "../errors.ts";
import type { Row } from "../storage/database.ts";
import { newId, now, sha256 } from "../storage/ids.ts";
import type { SecretStore } from "../storage/secrets.ts";
import type { UserSpace } from "../users/space.ts";
import type { SandboxEgress } from "./egress.ts";
import { LocalWorkspace } from "./local.ts";
import { runConfined, streamConfined } from "./programs.ts";
import type { SandboxStatus } from "./sandbox-status.ts";

type Stored = { name: string; kind: WorkspaceInfo["kind"]; origin: string; trusted: boolean; bytes: number; hosts: string[]; problem: string; configHash: string };
type Credential = { username: string; password: string };
const gitLimit = 600_000;
/** The server's own git: no hooks, no odd transports, no prompts, no submodules. */
const gitOptions = "-c core.hooksPath=/dev/null -c core.fsmonitor=false -c protocol.allow=never -c protocol.https.allow=always -c protocol.http.allow=always -c credential.helper= -c submodule.recurse=false -c core.askPass=/ask/ask.sh";
/** Newest first; more than this nobody looks through. */
const mostBranches = 500;
/** What git takes as a branch name, less what could be read as an option or as anything but a name. */
const isBranchName = (name: string) => name.length <= 200 && /^(?![-/.])[^\s\p{C}~^:?*[\\"'`$<>|;&(){}]+(?<![/.])$/u.test(name) && !/\.\.|\/\/|\/\.|@\{|\.lock(\/|$)/.test(name) && name !== "@" && name !== "HEAD";
const quote = (text: string) => `'${text.replace(/'/g, "'\\''")}'`;

export type WorkspaceServices = {
  root: string; secrets: SecretStore; egress: SandboxEgress; sandbox: () => SandboxStatus; applyNetwork: () => Promise<void>; limitBytes: () => number;
  mayReach: (userId: string, host: string) => boolean; hostList: () => string[]; changed: (userId: string) => void;
};

/** A person's workspaces: folders on the server, each inside that person's own tree. */
export class WorkspaceManager {
  readonly #s: WorkspaceServices;
  readonly #busy = new Map<string, string>();
  readonly #gitHosts = new Map<string, string>();
  constructor(services: WorkspaceServices) { this.#s = services; }

  /** Hosts a clone, fetch or push is using right now, for the network helper. */
  gitHosts(): string[] { return [...new Set(this.#gitHosts.values())]; }
  folder(space: UserSpace, id: string): string { this.#row(space, id); return join(this.#s.root, space.id, id); }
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
    const host = this.folder(space, id);
    return new LocalWorkspace({ roots: () => [{ inside: "/workspace", host, writable: false }], spillFolder: host, sandbox: this.#s.sandbox() });
  }

  async describe(space: UserSpace, id: string): Promise<WorkspaceInfo> {
    const row = this.#row(space, id);
    const stored = JSON.parse(String(row.body)) as Stored;
    const { configHash: _hash, ...shown } = stored;
    const busy = this.#busy.get(id) ?? "";
    const files = this.files(space, id);
    const instructionFiles: string[] = [];
    for (const name of ["AGENTS.md", "CLAUDE.md", ".mcp.json"]) if (!busy && (await files.exists(name))) instructionFiles.push(name);
    return { id, version: Number(row.version), createdAt: String(row.created_at), lastUsedAt: String(row.last_used_at), ...shown, limitBytes: this.#s.limitBytes(), busy, instructionFiles, git: busy ? null : await this.#gitState(space, id) };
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

  #create(space: UserSpace, stored: Omit<Stored, "bytes" | "hosts" | "problem" | "configHash">): string {
    const id = newId();
    const body = JSON.stringify({ ...stored, bytes: 0, hosts: [], problem: "", configHash: "" });
    space.db.run("INSERT INTO workspaces VALUES (?, 1, ?, ?, ?, ?, ?)", id, sha256(body), now(), now(), now(), body);
    mkdirSync(this.folder(space, id), { recursive: true, mode: 0o700 });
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
    void this.#git(space, id, "cloning", url, `clone --no-recurse-submodules ${input.branch ? `--branch ${quote(input.branch)}` : ""} -- ${quote(url.href)} .`)
      .then(() => this.#write(space, id, { configHash: this.#configHash(space, id) }), (error: Error) => this.#write(space, id, { problem: error.message }))
      .then(() => this.measure(space, id)).catch(() => undefined).finally(() => this.#s.changed(space.id));
    return this.describe(space, id);
  }
  #configHash(space: UserSpace, id: string): string { const file = join(this.folder(space, id), ".git/config"); return existsSync(file) ? createHash("sha256").update(readFileSync(file)).digest("hex") : ""; }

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
        timeoutMs: gitLimit, ...(egressSocket ? { egressSocket } : {}), environment: credential ? { NH_GIT_USERNAME: credential.username, NH_GIT_PASSWORD: credential.password } : {},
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
    this.#needSandbox();
    if (stored.kind !== "clone") throw new UserError("invalid", "Only a cloned workspace has a git host to talk to.");
    // The repository's own config decides where credentials go, so it must be the one the server wrote.
    if (stored.configHash !== this.#configHash(space, id)) throw new UserError("refused", "This repository's git config has changed since it was cloned, so your credentials are not sent. Clone it again.");
    if (credential) this.#s.secrets.set(space.id, `workspace:${id}:git`, JSON.stringify(credential));
    await this.#git(space, id, `${action}ing`, this.#gitAddress(space, stored.origin), { fetch: "fetch --prune --no-recurse-submodules origin", pull: "pull --ff-only --no-recurse-submodules", push: "push --no-recurse-submodules --set-upstream origin HEAD" }[action]);
    // Pushing a new branch notes in the config that it follows the one on the host.
    this.#write(space, id, { configHash: this.#configHash(space, id) });
    if (action !== "push") await this.measure(space, id);
    return this.describe(space, id);
  }
  /** The branch a workspace is on, read from its files, so that it costs nothing to ask. Null without git, and between branches. */
  branch(space: UserSpace, id: string): string | null {
    const head = join(this.folder(space, id), ".git/HEAD");
    // What is in the folder may have been written by a model: only a plain, short file is read.
    const found = lstatSync(join(this.folder(space, id), ".git"), { throwIfNoEntry: false })?.isDirectory() ? lstatSync(head, { throwIfNoEntry: false }) : undefined;
    if (!found?.isFile() || found.size > 1000) return null;
    const name = /^ref: refs\/heads\/(.+)\n?$/.exec(readFileSync(head, "utf8"))?.[1];
    return name && isBranchName(name) ? name : null;
  }
  /** The server's own git on the files alone, without any network. */
  async #gitHere(space: UserSpace, id: string, command: string, writable: boolean): Promise<string> {
    const result = await runConfined([{ host: this.folder(space, id), inside: "/workspace", writable }], ["/bin/bash", "-c", `g() { git ${gitOptions} -c safe.directory=/workspace "$@"; }; ${command} 2>&1`], { timeoutMs: 120_000 });
    if (result.exitCode !== 0) throw new UserError("unavailable", `Git said: ${result.output.trim().slice(-400) || "nothing"}`);
    return result.output;
  }
  #needGit(space: UserSpace, id: string): void {
    this.folder(space, id);
    this.#needSandbox();
    if (!existsSync(join(this.folder(space, id), ".git"))) throw new UserError("unavailable", "This workspace has no git repository, so it has no branches.");
  }
  async branches(space: UserSpace, id: string): Promise<Branches> {
    this.#needGit(space, id);
    const lines = (await this.#gitHere(space, id, "g for-each-ref --sort=-committerdate --format='%(refname)' refs/heads refs/remotes/origin", false)).split("\n");
    const found = new Map<string, boolean>();
    for (const line of lines) {
      const [, where, name = ""] = /^refs\/(heads|remotes\/origin)\/(.+)$/.exec(line) ?? [];
      if (!isBranchName(name)) continue;
      if (where === "heads") found.set(name, true);
      else if (!found.has(name)) found.set(name, false);
    }
    return { current: this.branch(space, id) ?? "", branches: [...found].slice(0, mostBranches).map(([name, local]) => ({ name, local })) };
  }
  /** Moves the workspace to another branch, or to a new one made where it is now. */
  async switchBranch(space: UserSpace, id: string, branch: string, create: boolean): Promise<WorkspaceInfo> {
    this.#needGit(space, id);
    if (!isBranchName(branch)) throw new UserError("invalid", "That is not a name a branch can have.");
    if (this.#busy.has(id)) throw new UserError("conflict", `This workspace is busy: ${this.#busy.get(id)}.`);
    this.#busy.set(id, "switching branch");
    try {
      const known = (await this.branches(space, id)).branches.find((each) => each.name === branch);
      if (create && known) throw new UserError("conflict", `There is a branch named ${branch} already.`);
      if (!create && !known) throw new UserError("not-found", `There is no branch named ${branch} here. Fetch first if it is new on the git host.`);
      if (!create) {
        const changed = (await this.#gitHere(space, id, "g status --porcelain --untracked-files=no --ignore-submodules=all", false)).split("\n").filter(Boolean).length;
        if (changed) throw new UserError("conflict", `${changed === 1 ? "1 file has changes that are" : `${changed} files have changes that are`} not committed. Commit them first, or make a new branch, which takes them along.`);
      }
      // Git notes in the repository's config which branch follows which. That is no reason to stop trusting a config that was the server's own until now.
      const ours = this.#stored(space, id).configHash === this.#configHash(space, id);
      await this.#gitHere(space, id, create ? `g switch --no-track -c ${quote(branch)}` : known?.local ? `g switch --no-guess ${quote(branch)}` : `g switch -c ${quote(branch)} --track ${quote(`refs/remotes/origin/${branch}`)}`, true);
      if (ours) this.#write(space, id, { configHash: this.#configHash(space, id) });
    } finally { this.#busy.delete(id); this.#s.changed(space.id); }
    await this.measure(space, id);
    return this.describe(space, id);
  }
  async #gitState(space: UserSpace, id: string): Promise<WorkspaceInfo["git"]> {
    const host = this.folder(space, id);
    if (!this.#s.sandbox().available || !existsSync(join(host, ".git"))) return null;
    const result = await runConfined([{ host, inside: "/workspace", writable: false }], ["/bin/bash", "-c", `git ${gitOptions} -c safe.directory=/workspace status --porcelain=v2 --branch --ignore-submodules=all`], { timeoutMs: 20_000 });
    if (result.exitCode !== 0) return null;
    const lines = result.output.split("\n");
    const [, ahead = "0", behind = "0"] = /^# branch\.ab \+(\d+) -(\d+)/m.exec(result.output) ?? [];
    return { branch: /^# branch\.head (.+)$/m.exec(result.output)?.[1] ?? "", changed: lines.filter((line) => /^[12u?] /.test(line)).length, ahead: Number(ahead), behind: Number(behind) };
  }

  /** Unpacks an uploaded archive in the sandbox, so nothing in it can land elsewhere. */
  async upload(space: UserSpace, fileName: string, request: IncomingMessage): Promise<WorkspaceInfo> {
    this.#needSandbox();
    const kind = /\.zip$/i.test(fileName) ? "zip" : /\.(tar|tar\.gz|tgz|tar\.bz2|tar\.xz)$/i.test(fileName) ? "tar" : undefined;
    if (!kind) throw new UserError("invalid", "Upload a .zip, .tar or .tar.gz file.");
    const limit = this.#s.limitBytes();
    const holding = join(space.folder, "tmp", `upload-${newId()}`);
    mkdirSync(holding, { recursive: true, mode: 0o700 });
    try {
      let size = 0;
      const file = createWriteStream(join(holding, "archive"));
      for await (const chunk of request) {
        size += (chunk as Buffer).length;
        if (size > limit) { file.destroy(); throw new UserError("invalid", `That is larger than a workspace may be (${(limit / 1e9).toFixed(1)} GB).`); }
        if (!file.write(chunk)) await new Promise((resolve) => file.once("drain", resolve));
      }
      await new Promise<void>((resolve, reject) => file.end((error?: Error | null) => (error ? reject(error) : resolve())));
      const name = basename(fileName).replace(/\.(zip|tar|tgz|tar\.\w+)$/i, "").slice(0, 120) || "Upload";
      const id = this.#create(space, { name, kind: "upload", origin: basename(fileName).slice(0, 200), trusted: false });
      const host = this.folder(space, id);
      const unpack = kind === "zip" ? "unzip -q -o /upload/archive -d /workspace" : "tar --no-same-owner --no-same-permissions -xf /upload/archive -C /workspace";
      const result = await runConfined([{ host, inside: "/workspace", writable: true }, { host: holding, inside: "/upload", writable: false }], ["/bin/bash", "-c", `ulimit -f ${Math.ceil(limit / 1024)}; ${unpack} 2>&1; code=$?; chmod -R u+rwX /workspace; exit $code`], { timeoutMs: gitLimit });
      const bytes = await this.measure(space, id);
      if (result.exitCode !== 0 || bytes > limit) {
        await this.delete(space, id);
        throw new UserError("invalid", bytes > limit ? `Unpacked, that is larger than a workspace may be (${(limit / 1e9).toFixed(1)} GB).` : `The archive could not be unpacked: ${result.output.trim().slice(-300)}`);
      }
      // An archive of one folder becomes that folder's contents.
      // macOS adds `._name` and `__MACOSX` companions, which are not part of anyone's work.
      const top = readdirSync(host).filter((entry) => entry !== "__MACOSX" && !entry.startsWith("._"));
      if (top.length === 1 && statSync(join(host, top[0] as string)).isDirectory()) {
        const inner = `${host}.inner`;
        renameSync(join(host, top[0] as string), inner);
        rmSync(host, { recursive: true, force: true });
        renameSync(inner, host);
      }
      this.#s.changed(space.id);
      return await this.describe(space, id);
    } finally { rmSync(holding, { recursive: true, force: true }); }
  }

  /** Counts what a workspace holds; the limit is checked at upload and clone, and after commands. */
  async measure(space: UserSpace, id: string): Promise<number> {
    const result = await runConfined([{ host: this.folder(space, id), inside: "/workspace", writable: false }], ["du", "-sb", "/workspace"], { timeoutMs: 60_000 });
    const bytes = Number.parseInt(result.output, 10) || 0;
    this.#write(space, id, { bytes, ...(bytes > this.#s.limitBytes() ? { problem: `This workspace holds ${(bytes / 1e9).toFixed(1)} GB, over its limit of ${(this.#s.limitBytes() / 1e9).toFixed(1)} GB. Delete something in it.` } : {}) });
    return bytes;
  }
  async update(space: UserSpace, id: string, change: { name?: string | undefined; trusted?: boolean | undefined; hosts?: string[] | undefined }): Promise<WorkspaceInfo> {
    for (const host of change.hosts ?? []) if (!this.#s.mayReach(space.id, host)) throw new UserError("refused", `${host} is not on the administrator's list of hosts.`);
    this.#write(space, id, Object.fromEntries(Object.entries(change).filter(([, value]) => value !== undefined)));
    await this.#s.applyNetwork();
    this.#s.changed(space.id);
    return this.describe(space, id);
  }
  async delete(space: UserSpace, id: string): Promise<void> {
    const folder = this.folder(space, id);
    if (this.#busy.has(id)) throw new UserError("conflict", `This workspace is busy: ${this.#busy.get(id)}.`);
    space.db.run("DELETE FROM workspaces WHERE id = ?", id);
    space.db.run("DELETE FROM approval_rules WHERE workspace_id = ?", id);
    this.#s.secrets.delete(space.id, `workspace:${id}:git`);
    rmSync(folder, { recursive: true, force: true });
    this.#s.changed(space.id);
  }
  removeAll(userId: string): void { rmSync(join(this.#s.root, userId), { recursive: true, force: true }); }

  async browse(space: UserSpace, id: string, path: string): Promise<FileEntry[]> { return this.files(space, id).list(path || "/workspace"); }
  async file(space: UserSpace, id: string, path: string): Promise<{ text: string | null; bytes: number }> {
    const bytes = await this.files(space, id).readBytes(path, 5_000_000);
    return { bytes: bytes.length, text: bytes.subarray(0, 8000).includes(0) ? null : bytes.toString("utf8") };
  }
  /** The whole workspace as a zip, made as it is sent. */
  archive(space: UserSpace, id: string) {
    this.#needSandbox();
    const child = streamConfined([{ host: this.folder(space, id), inside: "/workspace", writable: false }], ["zip", "-r", "-q", "-y", "-1", "-", "."]);
    child.stderr?.resume();
    return child.stdout as NonNullable<typeof child.stdout>;
  }
  hostChoices(): string[] { return this.#s.hostList(); }
}

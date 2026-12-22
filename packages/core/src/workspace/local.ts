import { type ChildProcess } from "node:child_process";
import { closeSync, constants, createWriteStream, existsSync, fstatSync, lstatSync, mkdirSync, readFileSync, readdirSync, readSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, matchesGlob, posix, relative } from "node:path";
import { openInside, runSandboxed, type SandboxPolicy, type SandboxStatus, spawnSandboxed } from "@newharness/sandbox";
import type { FileEntry } from "@newharness/protocol";
import { UserError } from "../errors.ts";
import { listFiles, mayWrite, mayWriteAll, mayWriteBelow, type WritableFiles } from "../helpers/scope.ts";
import type { CommandResult, FileText, Root, SearchHits, Workspace } from "./workspace.ts";

const largestText = 20 * 1024 * 1024;
const largestBackgroundOutput = 200 * 1024 * 1024;

/** Inside a workspace, these can run code or redirect tools later, so the model may never write them. */
export const protectedNames = [
  ".git/hooks", ".git/config", ".git/info", ".gitmodules", ".bashrc", ".bash_profile", ".profile", ".zshrc", ".zprofile", ".envrc",
  ".mcp.json", ".vscode", ".idea", ".agents", ".claude", ".npmrc", ".yarnrc.yml",
];

/** Compared without regard to case, because some disks do not tell `.GIT` from `.git`. */
function isProtected(inner: string): boolean {
  const path = inner.toLowerCase();
  return path.split("/").includes(".git") || protectedNames.some((name) => path === name || path.startsWith(`${name}/`));
}
/** The most single files a helper's commands can be given; any beyond that stay read-only for commands. */
const mostOwnPaths = 200;

type Background = { command: string; child: ChildProcess; outputPath: string; exitCode: number | null; running: boolean };

/** A workspace on this machine. Links are never followed out of a root, by file tools or by mounts. */
export class LocalWorkspace implements Workspace {
  readonly folder = "/workspace";
  readonly sandbox: SandboxStatus;
  readonly #roots: () => Root[];
  readonly #spillFolder: string;
  /** What may be changed in the workspace folder; null for all of it. */
  readonly #files: WritableFiles;
  readonly #egressSocket: () => Promise<string | undefined>;
  readonly #refused: () => string[];
  readonly #background = new Map<string, Background>();
  #next = 1;

  /** `roots` is a function because an activated skill adds one. */
  constructor(options: { roots: () => Root[]; files?: WritableFiles; spillFolder: string; sandbox: SandboxStatus; egressSocket?: () => Promise<string | undefined>; refusedHosts?: () => string[] }) {
    this.#roots = options.roots;
    this.#spillFolder = options.spillFolder;
    // A list that covers everything is no limit.
    this.#files = options.files && !mayWriteAll(options.files, "") ? options.files : null;
    this.sandbox = options.sandbox;
    this.#egressSocket = options.egressSocket ?? (async () => undefined);
    this.#refused = options.refusedHosts ?? (() => []);
  }

  #locate(path: string): { root: Root; host: string; path: string } {
    const full = posix.resolve(this.folder, path.replace(/^~(?=\/|$)/, this.folder));
    const root = this.#roots().filter((candidate) => full === candidate.inside || full.startsWith(`${candidate.inside}/`)).sort((a, b) => b.inside.length - a.inside.length)[0];
    if (!root) throw new UserError("refused", `${full} is outside the folders you can use: ${this.#roots().map((r) => r.inside).join(", ")}.`);
    return { root, path: full, host: join(root.host, posix.relative(root.inside, full)) };
  }
  resolve(path: string): { path: string; writable: boolean; refusal?: string } {
    const { root, path: full } = this.#locate(path);
    const inner = posix.relative(root.inside, full);
    if (!root.writable || (root.inside === this.folder && isProtected(inner))) return { path: full, writable: false, refusal: `${full} is protected and cannot be changed.` };
    if (root.inside === this.folder && !mayWrite(this.#files, inner)) return { path: full, writable: false, refusal: `${full} is not yours to change. ${this.#limit()} If it needs a change, say so in your report.` };
    return { path: full, writable: true };
  }

  #limit(): string { return this.#files?.length ? `You may change only: ${listFiles(this.#files)}.` : "You may change nothing in /workspace."; }

  #open(path: string, flags: number, mode?: number): number {
    const { root, host, path: full } = this.#locate(path);
    // Non-blocking, so a named pipe left by a command cannot hang the server.
    const descriptor = openInside(root.host, host, flags | constants.O_NONBLOCK, mode);
    if (descriptor === undefined) throw new UserError("not-found", `${full} does not exist, or is a link, which is not followed.`);
    return descriptor;
  }
  async readBytes(path: string, limit: number): Promise<Buffer> {
    const descriptor = this.#open(path, constants.O_RDONLY);
    try {
      const stat = fstatSync(descriptor);
      if (stat.isDirectory()) throw new UserError("invalid", `${path} is a folder. Entries: ${this.#list(path).slice(0, 60).join(", ") || "none"}`);
      if (!stat.isFile()) throw new UserError("invalid", `${path} is not a regular file.`);
      if (stat.size > limit) throw new UserError("invalid", `${path} is ${(stat.size / 1048576).toFixed(1)} MB, too large to read whole. Use run with head, tail or grep.`);
      const bytes = Buffer.alloc(stat.size);
      let done = 0;
      while (done < bytes.length) { const count = readSync(descriptor, bytes, done, bytes.length - done, done); if (!count) break; done += count; }
      return bytes.subarray(0, done);
    } finally { closeSync(descriptor); }
  }
  #list(path: string): string[] {
    const { root, host } = this.#locate(path);
    const descriptor = openInside(root.host, host, constants.O_RDONLY | constants.O_DIRECTORY);
    if (descriptor === undefined) return [];
    try {
      const at = process.platform === "linux" ? `/proc/self/fd/${descriptor}` : host;
      return readdirSync(at, { withFileTypes: true }).map((entry) => entry.name + (entry.isDirectory() ? "/" : "")).sort();
    } finally { closeSync(descriptor); }
  }
  async list(path: string): Promise<FileEntry[]> {
    const { path: full, root, host } = this.#locate(path);
    const descriptor = openInside(root.host, host, constants.O_RDONLY | constants.O_DIRECTORY);
    if (descriptor === undefined) throw new UserError("not-found", `${full} is not a folder.`);
    try {
      const at = process.platform === "linux" ? `/proc/self/fd/${descriptor}` : host;
      return readdirSync(at, { withFileTypes: true }).map((entry) => {
        const kind = entry.isDirectory() ? "folder" as const : entry.isSymbolicLink() ? "link" as const : "file" as const;
        return { name: entry.name, path: posix.join(full, entry.name), kind, bytes: kind === "file" ? (lstatSync(`${at}/${entry.name}`, { throwIfNoEntry: false })?.size ?? 0) : 0 };
      }).sort((a, b) => Number(b.kind === "folder") - Number(a.kind === "folder") || a.name.localeCompare(b.name));
    } finally { closeSync(descriptor); }
  }
  async readText(path: string): Promise<FileText> {
    const { path: full } = this.#locate(path);
    const bytes = await this.readBytes(path, largestText);
    if (bytes.subarray(0, 8000).includes(0)) throw new UserError("invalid", `${full} is not a text file.`);
    const text = bytes.toString("utf8");
    return { path: full, text, bytes: bytes.length, lines: text === "" ? 0 : text.split("\n").length - (text.endsWith("\n") ? 1 : 0) };
  }
  async exists(path: string): Promise<boolean> {
    const { root, host } = this.#locate(path);
    const descriptor = openInside(root.host, host, constants.O_RDONLY | constants.O_NONBLOCK);
    if (descriptor === undefined) return false;
    closeSync(descriptor);
    return true;
  }
  async writeText(path: string, text: string): Promise<{ created: boolean }> {
    const target = this.resolve(path);
    if (!target.writable) throw new UserError("refused", target.refusal ?? `${target.path} cannot be changed.`);
    const { root, host } = this.#locate(path);
    // Folders are made one at a time, each opened without following links.
    const steps = relative(root.host, dirname(host)).split("/").filter(Boolean);
    let folder = root.host;
    for (const step of steps) {
      folder = join(folder, step);
      const descriptor = openInside(root.host, folder, constants.O_RDONLY | constants.O_DIRECTORY);
      if (descriptor !== undefined) { closeSync(descriptor); continue; }
      if (lstatSync(folder, { throwIfNoEntry: false })) throw new UserError("refused", `${path} goes through something that is not a folder.`);
      const parent = openInside(root.host, dirname(folder), constants.O_RDONLY | constants.O_DIRECTORY);
      if (parent === undefined) throw new UserError("refused", `${path} cannot be created there.`);
      try { mkdirSync(process.platform === "linux" ? `/proc/self/fd/${parent}/${step}` : folder); } finally { closeSync(parent); }
    }
    const created = !(await this.exists(path));
    const descriptor = this.#open(path, constants.O_WRONLY | constants.O_CREAT | constants.O_TRUNC, 0o644);
    try {
      if (!fstatSync(descriptor).isFile()) throw new UserError("invalid", `${path} is not a regular file.`);
      writeFileSync(descriptor, text);
    } finally { closeSync(descriptor); }
    return { created };
  }

  async search(mode: "names" | "content", pattern: string, path: string | undefined, limit: number, signal: AbortSignal): Promise<SearchHits> {
    const { path: full } = this.#locate(path ?? this.folder);
    if (!this.sandbox.available) return this.#searchHere(mode, pattern, full, limit);
    // ripgrep runs confined like any command: the files it reads are the user's, and may be hostile.
    const script = mode === "names"
      ? 'cd "$1" && rg --files --hidden --glob "!.git" --sort path 2>/dev/null'
      : 'cd "$1" && rg --line-number --no-heading --hidden --glob "!.git" --max-columns 300 --max-columns-preview --sort path -e "$2" . 2>&1 | sed "s|^\\./||"';
    const result = await runSandboxed(await this.#policy(undefined, false), ["/bin/sh", "-c", script, "sh", full, pattern], { timeoutMs: 30_000, signal, maxBytes: 4 * 1024 * 1024 });
    let lines = result.output.split("\n").filter(Boolean);
    if (mode === "names") lines = filterNames(lines, pattern);
    else if (/^(rg: )?regex parse error/m.test(result.output)) throw new UserError("invalid", `That pattern is not a valid regular expression. ${lines.at(-1) ?? ""}`);
    return { hits: lines.slice(0, limit).map((line) => (full === this.folder ? line : posix.join(full, line))), more: lines.length > limit };
  }
  async #searchHere(mode: "names" | "content", pattern: string, full: string, limit: number): Promise<SearchHits> {
    const names: string[] = [];
    const walk = (folder: string, prefix: string) => {
      for (const entry of this.#list(folder)) {
        if (entry === ".git/" || entry === "node_modules/" || names.length > 20_000) continue;
        if (entry.endsWith("/")) walk(posix.join(folder, entry), prefix + entry); else names.push(prefix + entry);
      }
    };
    walk(full, "");
    if (mode === "names") { const hits = filterNames(names, pattern); return { hits: hits.slice(0, limit), more: hits.length > limit }; }
    let expression: RegExp;
    try { expression = new RegExp(pattern); } catch { throw new UserError("invalid", "That pattern is not a valid regular expression."); }
    const hits: string[] = [];
    for (const name of names) {
      const file = await this.readText(posix.join(full, name)).catch(() => undefined);
      file?.text.split("\n").forEach((line, index) => { if (expression.test(line)) hits.push(`${name}:${index + 1}:${line.slice(0, 300)}`); });
      if (hits.length > limit) break;
    }
    return { hits: hits.slice(0, limit), more: hits.length > limit };
  }

  refusedHosts(): string[] { return this.#refused(); }

  async #policy(environment?: Record<string, string>, changing = true): Promise<SandboxPolicy> {
    const egressSocket = await this.#egressSocket();
    const own = this.#files && (changing ? this.#ownPaths(this.#files) : []);
    return {
      mounts: this.#roots().map((root) => (own && root.inside === this.folder ? { ...root, writable: false } : root)), ...(own ? { writablePaths: own } : {}), workingDirectory: this.folder, home: "/tmp",
      protectedPaths: protectedNames.map((name) => posix.join(this.folder, name)), ...(environment ? { environment } : {}), ...(egressSocket ? { egressSocket } : {}),
    };
  }
  /** The files and folders a helper's commands may write, as they are now. Links are left out when they are opened. */
  #ownPaths(files: readonly string[]): string[] {
    const found: string[] = [];
    // Looking holds up everyone on the server, so it ends; what was not reached stays read-only.
    const until = Date.now() + 500;
    const walk = (folder: string) => {
      for (const entry of this.#list(posix.join(this.folder, folder))) {
        const inner = posix.join(folder, entry).replace(/\/$/, "");
        if (isProtected(inner) || entry === "node_modules/" || found.length >= mostOwnPaths || Date.now() > until) continue;
        if (entry.endsWith("/") ? mayWriteAll(files, inner) : mayWrite(files, inner)) found.push(posix.join(this.folder, inner));
        else if (entry.endsWith("/") && mayWriteBelow(files, inner)) walk(inner);
      }
    };
    if (files.length) walk("");
    return found;
  }
  #refuseWithoutSandbox(): void {
    if (!this.sandbox.available) throw new UserError("unavailable", `Commands cannot run on this server: ${this.sandbox.reason}`);
  }
  /** Protected files that do not exist cannot be mounted over, so any a command makes are removed. */
  #protectedNow(): Set<string> {
    const root = this.#roots().find((entry) => entry.inside === this.folder);
    return new Set(protectedNames.filter((name) => root && lstatSync(join(root.host, name), { throwIfNoEntry: false })));
  }
  #removeNewProtected(before: Set<string>): string[] {
    const root = this.#roots().find((entry) => entry.inside === this.folder);
    if (!root) return [];
    // A repository the command itself created is ordinary; its hooks and config are never used by the server.
    const made = [...this.#protectedNow()].filter((name) => !before.has(name) && !name.startsWith(".git/"));
    for (const name of made) rmSync(join(root.host, name), { recursive: true, force: true });
    return made;
  }

  async run(command: string, options: { timeoutMs: number; signal: AbortSignal; onOutput?: (text: string) => void; environment?: Record<string, string> }): Promise<CommandResult> {
    this.#refuseWithoutSandbox();
    const before = this.#protectedNow();
    const result = await runSandboxed(await this.#policy(options.environment), ["/bin/bash", "-c", command], { timeoutMs: options.timeoutMs, signal: options.signal, ...(options.onOutput ? { onOutput: options.onOutput } : {}) });
    // A limited helper cannot have made any, and must not remove what someone else just did.
    const removed = this.#files ? [] : this.#removeNewProtected(before);
    const blocked = this.#files && result.exitCode !== 0 && /Read-only file system|EROFS|Device or resource busy|EBUSY/i.test(result.output);
    const note = removed.length ? `\n[Removed because it is protected: ${removed.join(", ")}]` : blocked ? `\n[${this.#limit()} Commands can also write in /tmp.${this.#files?.length ? " Make new files with write, and change single files with edit." : ""}]` : "";
    return { exitCode: result.exitCode, output: result.output + (result.truncated ? "\n[Output stopped being recorded after 8 MB]" : "") + note, timedOut: result.timedOut, stopped: options.signal.aborted };
  }

  async runInBackground(command: string): Promise<{ handle: string; outputPath: string }> {
    this.#refuseWithoutSandbox();
    if ([...this.#background.values()].filter((entry) => entry.running).length >= 5) throw new UserError("refused", "Five background commands are already running. Stop one first.");
    const handle = `bg${this.#next++}`;
    mkdirSync(this.#spillFolder, { recursive: true });
    const outputPath = `/spill/${handle}.txt`;
    const file = createWriteStream(join(this.#spillFolder, `${handle}.txt`));
    const child = spawnSandboxed(await this.#policy(), ["/bin/bash", "-c", command]);
    const entry: Background = { command, child, outputPath, exitCode: null, running: true };
    let written = 0;
    const collect = (chunk: Buffer) => { written += chunk.length; if (written < largestBackgroundOutput) file.write(chunk); };
    child.stdout?.on("data", collect);
    child.stderr?.on("data", collect);
    child.once("close", (code) => { entry.running = false; entry.exitCode = code; file.end(); });
    this.#background.set(handle, entry);
    return { handle, outputPath };
  }
  async stopBackground(handle: string): Promise<boolean> {
    const entry = this.#background.get(handle);
    if (!entry?.running) return false;
    await new Promise<void>((resolve) => { entry.child.once("close", () => resolve()); entry.child.kill("SIGKILL"); });
    return true;
  }
  background() { return [...this.#background].map(([handle, { command, running, exitCode, outputPath }]) => ({ handle, command, running, exitCode, outputPath })); }

  async spill(name: string, text: string): Promise<string> {
    mkdirSync(this.#spillFolder, { recursive: true });
    const file = `${name.replace(/[^\w-]/g, "_")}.txt`;
    writeFileSync(join(this.#spillFolder, file), text);
    return `/spill/${file}`;
  }
  async close(): Promise<void> { await Promise.all([...this.#background.keys()].map((handle) => this.stopBackground(handle))); }
}

function filterNames(names: string[], pattern: string): string[] {
  if (!pattern || pattern === "*") return names;
  if (/[*?[{]/.test(pattern)) {
    const glob = pattern.includes("/") ? pattern.replace(/^\.?\//, "") : `**/${pattern}`;
    return names.filter((name) => matchesGlob(name, glob));
  }
  const wanted = pattern.toLowerCase();
  return names.filter((name) => name.toLowerCase().includes(wanted));
}

export function readIfPresent(path: string): string | undefined { return existsSync(path) ? readFileSync(path, "utf8") : undefined; }

/**
 * A regular file's bytes, or undefined for anything else. Commands can write below `root`, so links are
 * not followed, and a named pipe cannot hang the server.
 */
export function readInside(root: string, path: string): Uint8Array | undefined {
  const descriptor = openInside(root, path, constants.O_RDONLY | constants.O_NONBLOCK);
  if (descriptor === undefined) return undefined;
  try { return fstatSync(descriptor).isFile() ? new Uint8Array(readFileSync(descriptor)) : undefined; }
  finally { closeSync(descriptor); }
}

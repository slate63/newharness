import { isUtf8 } from "node:buffer";
import { type ChildProcess } from "node:child_process";
import { closeSync, constants, createWriteStream, existsSync, fstatSync, lstatSync, mkdirSync, readFileSync, readdirSync, readSync, rmSync, writeFileSync } from "node:fs";
import { join, posix } from "node:path";
import { openInside, runSandboxed, type SandboxPolicy, type SandboxStatus, spawnSandboxed } from "@newharness/sandbox";
import type { FileEntry } from "@newharness/protocol";
import { UserError } from "../errors.ts";
import { listFiles, mayWrite, mayWriteAll, mayWriteBelow, type WritableFiles } from "../helpers/scope.ts";
import { sha256 } from "../storage/ids.ts";
import { FileError, isProtected, isTemporary, openFiles, protectedNames, refusalFor } from "./files.ts";
import { isGlob, nameTest, type SearchCut, searchInWorker } from "./search.ts";
import type { CommandResult, FileText, Root, SearchHits, Workspace } from "./workspace.ts";

const largestText = 20 * 1024 * 1024;
const largestBackgroundOutput = 200 * 1024 * 1024;

/** The most single files a helper's commands can be given; any beyond that stay read-only for commands. */
const mostOwnPaths = 200;

/** Files and folders that commands which run now have mounted one by one, on this machine, and how many have. Any conversation may write to them meanwhile. */
const mounted = new Map<string, number>();
export const isMounted = (host: string): boolean => mounted.has(host);

/** For ripgrep, the names that `isTemporary` knows. */
const notTemporary = `!.nh-${"[0-9a-f]".repeat(12)}.tmp`;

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
    if (!root.writable) return { path: full, writable: false, refusal: `${full} is protected and cannot be changed.` };
    const refusal = root.inside === this.folder ? refusalFor(inner, "model") : undefined;
    if (refusal) return { path: full, writable: false, refusal: this.#inFull(refusal, inner, full) };
    if (root.inside === this.folder && !mayWrite(this.#files, inner)) return { path: full, writable: false, refusal: `${full} is not yours to change. ${this.#limit()} If it needs a change, say so in your report.` };
    return { path: full, writable: true };
  }

  #limit(): string { return this.#files?.length ? `You may change only: ${listFiles(this.#files, 20)}.` : "You may change nothing in /workspace."; }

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
      return readdirSync(at, { withFileTypes: true }).filter((entry) => !isTemporary(entry.name)).map((entry) => entry.name + (entry.isDirectory() ? "/" : "")).sort();
    } finally { closeSync(descriptor); }
  }
  async list(path: string): Promise<FileEntry[]> {
    const { path: full, root, host } = this.#locate(path);
    const descriptor = openInside(root.host, host, constants.O_RDONLY | constants.O_DIRECTORY);
    if (descriptor === undefined) throw new UserError("not-found", `${full} is not a folder.`);
    try {
      const at = process.platform === "linux" ? `/proc/self/fd/${descriptor}` : host;
      return readdirSync(at, { withFileTypes: true }).filter((entry) => !isTemporary(entry.name)).map((entry) => {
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
    return { path: full, text, bytes: bytes.length, lines: text === "" ? 0 : text.split("\n").length - (text.endsWith("\n") ? 1 : 0), hash: sha256(bytes), utf8: isUtf8(bytes) };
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
    const { root } = this.#locate(path);
    const inner = posix.relative(root.inside, target.path);
    // Outside the workspace folder no name acts later: nobody else works there, and the server's git never does.
    const files = openFiles(root.host, { caller: root.inside === this.folder ? "model" : "unpack", inPlace: (file) => isMounted(join(root.host, file)) });
    try { return { created: (await files.writeBytes(inner, Buffer.from(text))).created }; }
    catch (error) { throw error instanceof FileError ? new UserError(error.code, this.#inFull(error.message, inner, target.path)) : error; }
  }
  /** The files of a root name a path from there; the model knows it by its whole path. */
  #inFull(message: string, inner: string, full: string): string { return inner && message.startsWith(`${inner} `) ? full + message.slice(inner.length) : message; }

  async search(mode: "names" | "content", pattern: string, path: string | undefined, limit: number, signal: AbortSignal): Promise<SearchHits> {
    const { path: full } = this.#locate(path ?? this.folder);
    if (!this.sandbox.available) {
      const { root } = this.#locate(full);
      return this.#withNote(await searchInWorker({ mode, pattern, limit, root: root.host, folder: posix.relative(root.inside, full) }, signal), signal);
    }
    // ripgrep runs confined like any command: the files it reads are the user's, and may be hostile.
    const script = mode === "names"
      ? 'cd "$1" && rg --files --hidden --glob "!.git" --glob "$3" --sort path 2>/dev/null'
      : 'cd "$1" && rg --line-number --no-heading --hidden --glob "!.git" --glob "$3" --max-columns 300 --max-columns-preview --sort path -e "$2" . 2>&1 | sed "s|^\\./||"';
    const result = await runSandboxed(await this.#policy(undefined, false), ["/bin/sh", "-c", script, "sh", full, pattern, notTemporary], { timeoutMs: 30_000, signal, maxBytes: 4 * 1024 * 1024 });
    const lines = result.output.split("\n").filter(Boolean);
    const placed = (hits: string[]) => (full === this.folder ? hits : hits.map((line) => posix.join(full, line)));
    if (mode === "names" && isGlob(pattern)) {
      const found = this.#withNote(await searchInWorker({ mode, pattern, limit, names: lines }, signal), signal);
      return { ...found, hits: placed(found.hits) };
    }
    if (mode === "content" && /^(rg: )?regex parse error/m.test(result.output)) throw new UserError("invalid", `That pattern is not a valid regular expression. ${lines.at(-1) ?? ""}`);
    const wanted = mode === "names" ? lines.filter(nameTest(pattern)) : lines;
    return { hits: placed(wanted.slice(0, limit)), more: wanted.length > limit };
  }
  #withNote({ cut, ...found }: SearchHits & { cut: SearchCut }, signal: AbortSignal): SearchHits {
    const note = cut === "time" ? "[Stopped after 10 seconds. Give a path or a simpler pattern.]" : cut === "files" ? "[Only the first 50,000 files were searched. Give a path.]" : signal.aborted ? "[Stopped before everything was searched.]" : "";
    return note ? { ...found, note } : found;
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
  /** Until what it gives is called, the files a command has mounted by name are written in place: a new file in their place would not be the one it sees. */
  #hold(policy: SandboxPolicy): () => void {
    const root = this.#roots().find((entry) => entry.inside === this.folder);
    const held = root ? (policy.writablePaths ?? []).map((path) => join(root.host, posix.relative(this.folder, path))) : [];
    for (const path of held) mounted.set(path, (mounted.get(path) ?? 0) + 1);
    return () => { for (const path of held.splice(0)) { const left = (mounted.get(path) ?? 1) - 1; if (left) mounted.set(path, left); else mounted.delete(path); } };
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
    const policy = await this.#policy(options.environment);
    const release = this.#hold(policy);
    const result = await runSandboxed(policy, ["/bin/bash", "-c", command], { timeoutMs: options.timeoutMs, signal: options.signal, ...(options.onOutput ? { onOutput: options.onOutput } : {}) }).finally(release);
    // A limited helper cannot have made any, and must not remove what someone else just did.
    const removed = this.#files ? [] : this.#removeNewProtected(before);
    const blocked = this.#files && result.exitCode !== 0 && /Read-only file system|EROFS|Device or resource busy|EBUSY/i.test(result.output);
    const note = removed.length ? `\n[Removed because it is protected: ${removed.join(", ")}]` : blocked ? `\n[${this.#limit()} Commands can also write in /tmp.${this.#files?.length ? " Use write to make a file or to replace one." : ""}]` : "";
    return { exitCode: result.exitCode, output: result.output + (result.truncated ? "\n[Output stopped being recorded after 8 MB]" : "") + note, timedOut: result.timedOut, stopped: options.signal.aborted };
  }

  async runInBackground(command: string): Promise<{ handle: string; outputPath: string }> {
    this.#refuseWithoutSandbox();
    if ([...this.#background.values()].filter((entry) => entry.running).length >= 5) throw new UserError("refused", "Five background commands are already running. Stop one first.");
    const handle = `bg${this.#next++}`;
    mkdirSync(this.#spillFolder, { recursive: true });
    const outputPath = `/spill/${handle}.txt`;
    const file = createWriteStream(join(this.#spillFolder, `${handle}.txt`));
    const policy = await this.#policy();
    const release = this.#hold(policy);
    let child: ChildProcess;
    try { child = spawnSandboxed(policy, ["/bin/bash", "-c", command]); } catch (error) { release(); throw error; }
    const entry: Background = { command, child, outputPath, exitCode: null, running: true };
    let written = 0;
    const collect = (chunk: Buffer) => { written += chunk.length; if (written < largestBackgroundOutput) file.write(chunk); };
    child.stdout?.on("data", collect);
    child.stderr?.on("data", collect);
    child.once("close", (code) => { release(); entry.running = false; entry.exitCode = code; file.end(); });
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

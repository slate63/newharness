import { closeSync, constants, existsSync, fstatSync, lstatSync, mkdirSync, readFileSync, readdirSync, readSync, writeFileSync } from "node:fs";
import { join, posix } from "node:path";
import type { Duplex } from "node:stream";
import { openInside } from "@newharness/sandbox";
import type { CommandStatus, FileEntry } from "@newharness/protocol";
import { UserError } from "../errors.ts";
import { limitOf, mayWrite, mayWriteAll, type WritableFiles } from "../helpers/scope.ts";
import { isSame, stateAt } from "../workfiles/kept.ts";
import { type BackgroundState, cannotRun, type CommandEngine, type CommandOptions, type EnginePlace, type StoppedBy } from "./engines/engine.ts";
import { isMounted, lookInSandbox } from "./engines/sandbox.ts";
import { changedSince, FileError, isTemporary, namesInside, openFiles, refusalFor, temporaryGlob, type WorkspaceFiles } from "./files.ts";
import { isGlob, madeByStorage, nameTest, type SearchCut, searchInWorker } from "./search.ts";
import { type ChangeOptions, type CommandResult, FileTooLarge, type FileText, largestText, type Root, type SearchHits, textIn, type Workspace } from "./workspace.ts";

/** A person's own folder can hold files that the server has no right to, which is nothing that went wrong in it. */
function openHere(root: string, host: string, path: string, flags: number, mode?: number): number | undefined {
  try { return openInside(root, host, flags, mode); } catch (error) {
    if (["EACCES", "EPERM"].includes((error as NodeJS.ErrnoException).code ?? "")) throw new UserError("refused", `The server has no right to read ${path}.`);
    throw error;
  }
}

/** Where the commands of one conversation run: asked at each command, and opened when one comes. */
export type Commands = { status: () => CommandStatus; open: (place: EnginePlace) => CommandEngine };

/** A workspace on this machine. Links are never followed out of a root, by file tools or by mounts. Commands go to the place that the conversation has for them. */
export class LocalWorkspace implements Workspace {
  readonly folder = "/workspace";
  readonly #commands: Commands;
  readonly #place: EnginePlace;
  readonly #takeTurn: NonNullable<Workspace["takeTurn"]>;
  /** The place its last command went to. */
  #open: { key: string; engine: CommandEngine } | undefined;
  /** Resolves once the places before that one have ended. */
  #ended: Promise<void> = Promise.resolve();

  constructor(options: Pick<EnginePlace, "roots" | "spillFolder"> & Partial<Pick<EnginePlace, "files" | "egressSocket" | "refusedHosts" | "hosts" | "ended" | "author" | "guard" | "doors" | "port">> & { commands: Commands; takeTurn?: Workspace["takeTurn"]; of?: Pick<EnginePlace, "userId" | "conversationId" | "workspaceId"> }) {
    this.#commands = options.commands;
    this.#takeTurn = options.takeTurn ?? (async () => {});
    this.#place = {
      ...(options.of ?? { userId: "", conversationId: null, workspaceId: null }), folder: this.folder, roots: options.roots, spillFolder: options.spillFolder,
      // A list that covers everything is no limit.
      files: options.files && !mayWriteAll(options.files, "") ? options.files : null,
      egressSocket: options.egressSocket ?? (async () => undefined), refusedHosts: options.refusedHosts ?? (() => []), hosts: options.hosts ?? (() => []),
      ...(options.ended ? { ended: options.ended } : {}), ...(options.author ? { author: options.author } : {}), ...(options.guard ? { guard: options.guard } : {}),
      ...(options.doors ? { doors: options.doors } : {}), ...(options.port ? { port: options.port } : {}),
    };
  }
  get commands(): CommandStatus { return this.#commands.status(); }
  get #files(): WritableFiles { return this.#place.files; }

  #locate(path: string): { root: Root; host: string; path: string } {
    const full = posix.resolve(this.folder, path.replace(/^~(?=\/|$)/, this.folder));
    const root = this.#place.roots(full).filter((candidate) => full === candidate.inside || full.startsWith(`${candidate.inside}/`)).sort((a, b) => b.inside.length - a.inside.length)[0];
    if (!root) throw new UserError("refused", `${full} is outside the folders you can use: ${this.#place.roots().map((r) => r.inside).join(", ")}.`);
    return { root, path: full, host: join(root.host, posix.relative(root.inside, full)) };
  }
  resolve(path: string): ReturnType<Workspace["resolve"]> {
    const { root, path: full } = this.#locate(path);
    const inner = posix.relative(root.inside, full);
    if (!root.writable) return { path: full, writable: false, refusal: root.refusal ? `${full} cannot be changed: ${root.refusal}.` : `${full} is protected and cannot be changed.` };
    const refusal = root.inside === this.folder ? refusalFor(inner, "model") : undefined;
    if (refusal) return { path: full, writable: false, refusal: this.#inFull(refusal, inner, full) };
    if (root.inside === this.folder && !mayWrite(this.#files, inner)) return { path: full, writable: false, refusal: `${full} is not yours to change. ${limitOf(this.#files)} If it needs a change, say so in your report.` };
    return { path: full, writable: true };
  }

  #openFile(path: string, flags: number, mode?: number): number {
    const { root, host, path: full } = this.#locate(path);
    // Non-blocking, so a named pipe left by a command cannot hang the server.
    const descriptor = openHere(root.host, host, full, flags | constants.O_NONBLOCK, mode);
    if (descriptor === undefined) throw new UserError("not-found", `${full} does not exist, or is a link, which is not followed.`);
    return descriptor;
  }
  /** The bytes of a regular file from where `from` says, given its size, to its end. */
  #readFrom(path: string, from: (size: number) => number): Buffer {
    const descriptor = this.#openFile(path, constants.O_RDONLY);
    try {
      const stat = fstatSync(descriptor);
      if (stat.isDirectory()) throw new UserError("invalid", `${path} is a folder. Entries: ${this.#list(path).slice(0, 60).join(", ") || "none"}`);
      if (!stat.isFile()) throw new UserError("invalid", `${path} is not a regular file.`);
      const start = from(stat.size);
      const bytes = Buffer.alloc(stat.size - start);
      let done = 0;
      while (done < bytes.length) { const count = readSync(descriptor, bytes, done, bytes.length - done, start + done); if (!count) break; done += count; }
      return bytes.subarray(0, done);
    } finally { closeSync(descriptor); }
  }
  async readBytes(path: string, limit: number): Promise<Buffer> {
    return this.#readFrom(path, (size) => { if (size > limit) throw new FileTooLarge(path, size); return 0; });
  }
  async readEnd(path: string, most: number): Promise<{ bytes: Buffer; more: boolean }> {
    let start = 0;
    const bytes = this.#readFrom(path, (size) => (start = Math.max(0, size - most)));
    return { bytes, more: start > 0 };
  }
  #list(path: string): string[] { const { root, host } = this.#locate(path); return namesInside(root.host, host); }
  async list(path: string): Promise<FileEntry[]> {
    const { path: full, root, host } = this.#locate(path);
    const descriptor = openHere(root.host, host, full, constants.O_RDONLY | constants.O_DIRECTORY);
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
    return textIn(full, await this.readBytes(path, largestText));
  }
  async exists(path: string): Promise<boolean> {
    const { root, host, path: full } = this.#locate(path);
    const descriptor = openHere(root.host, host, full, constants.O_RDONLY | constants.O_NONBLOCK);
    if (descriptor === undefined) return false;
    closeSync(descriptor);
    return true;
  }
  takeTurn(signal: AbortSignal, say: (text: string) => void): Promise<void> { return this.#takeTurn(signal, say); }
  async writeText(path: string, text: string, options?: ChangeOptions): Promise<{ created: boolean }> {
    this.#needWritable(path);
    return this.#inFiles(path, async (files, inner) => ({ created: (await files.writeBytes(inner, Buffer.from(text), options)).created }));
  }
  hash(path: string): Promise<string | null> { return this.#inFiles(path, (files, inner) => files.hash(inner)); }
  async move(from: string, to: string): Promise<void> {
    for (const path of [from, to]) this.#needWritable(path);
    const target = this.#locate(to);
    if (this.#locate(from).root.inside !== target.root.inside) throw new UserError("invalid", `A file can only be moved within ${this.folder} or within another folder you can use, not from one to the other.`);
    await this.#needNoFolder(from);
    await this.#inFiles(to, async (files, inner) => {
      const above = posix.dirname(inner);
      if (above !== "." && !(await files.stat(inner))) await files.makeFolder(above);
      await files.move(posix.relative(target.root.inside, this.#locate(from).path), inner);
    });
  }
  async remove(path: string, { base }: { base?: string } = {}): Promise<void> {
    this.#needWritable(path);
    await this.#needNoFolder(path);
    await this.#inFiles(path, async (files, inner) => {
      if (base === undefined) { await files.remove(inner); return; }
      const state = await stateAt(files, inner);
      if (state?.hash !== base) throw changedSince(inner);
      // It can be written to while its hash is taken.
      await files.remove(inner, { expected: (_, now) => isSame(state.stat, now) });
    });
  }
  #needWritable(path: string): void {
    const target = this.resolve(path);
    if (!target.writable) throw new UserError("refused", target.refusal ?? `${target.path} cannot be changed.`);
  }
  async #needNoFolder(path: string): Promise<void> {
    if ((await this.#inFiles(path, (files, inner) => files.stat(inner)))?.kind === "folder") throw new FileError("EISDIR", `${this.#locate(path).path} is a folder.`);
  }
  /** What fails is told with the whole path, as the model knows it. */
  async #inFiles<T>(path: string, work: (files: WorkspaceFiles, inner: string) => Promise<T>): Promise<T> {
    const { root, path: full } = this.#locate(path);
    const inner = posix.relative(root.inside, full);
    // Outside the workspace folder no name acts later: nobody else works there, and the server's git never does.
    const files = openFiles(root.host, {
      caller: root.inside === this.folder ? "model" : "unpack", writable: root.writable, inPlace: (file) => isMounted(join(root.host, file)),
      ...(root.temporary ? { temporary: root.temporary } : {}),
    });
    try { return await work(files, inner); }
    catch (error) { throw error instanceof FileError ? new FileError(error.fileCode, this.#inFull(error.message, inner, full)) : error; }
  }
  /** The files of a root name a path from there; the model knows it by its whole path. */
  #inFull(message: string, inner: string, full: string): string { return inner && message.startsWith(`${inner} `) ? full + message.slice(inner.length) : message; }

  async search(mode: "names" | "content", pattern: string, path: string | undefined, limit: number, signal: AbortSignal): Promise<SearchHits> {
    const { path: full, root } = this.#locate(path ?? this.folder);
    if (root.commands === "read" || this.commands.engine !== "sandbox" || this.commands.device) {
      return this.#withNote(await searchInWorker({ mode, pattern, limit, root: root.host, folder: posix.relative(root.inside, full), ...(root.commands === "read" ? { passedOver: madeByStorage } : {}) }, signal), signal);
    }
    const script = mode === "names"
      ? 'cd "$1" && rg --files --hidden --glob "!.git" --glob "$3" --sort path 2>/dev/null'
      : 'cd "$1" && rg --line-number --no-heading --hidden --glob "!.git" --glob "$3" --max-columns 300 --max-columns-preview --sort path -e "$2" . 2>&1 | sed "s|^\\./||"';
    const output = await lookInSandbox(this.#place, ["/bin/sh", "-c", script, "sh", full, pattern, `!${temporaryGlob}`], { timeoutMs: 30_000, signal, maxBytes: 4 * 1024 * 1024 });
    const lines = output.split("\n").filter(Boolean);
    const placed = (hits: string[]) => (full === this.folder ? hits : hits.map((line) => posix.join(full, line)));
    if (mode === "names" && isGlob(pattern)) {
      const found = this.#withNote(await searchInWorker({ mode, pattern, limit, names: lines }, signal), signal);
      return { ...found, hits: placed(found.hits) };
    }
    if (mode === "content" && /^(rg: )?regex parse error/m.test(output)) throw new UserError("invalid", `That pattern is not a valid regular expression. ${lines.at(-1) ?? ""}`);
    const wanted = mode === "names" ? lines.filter(nameTest(pattern)) : lines;
    return { hits: placed(wanted.slice(0, limit)), more: wanted.length > limit };
  }
  #withNote({ cut, ...found }: SearchHits & { cut: SearchCut }, signal: AbortSignal): SearchHits {
    const note = cut === "time" ? "[Stopped after 10 seconds. Give a path or a simpler pattern.]" : cut === "files" ? "[Only the first 50,000 files were searched. Give a path.]" : signal.aborted ? "[Stopped before everything was searched.]" : "";
    return note ? { ...found, note } : found;
  }

  refusedHosts(): string[] { return this.#place.refusedHosts(); }

  /** The place as it is now. When it is another than at the last command, what still runs there is ended first. */
  async #engine(): Promise<CommandEngine> {
    const status = this.commands;
    const key = `${status.engine}:${status.device?.id ?? ""}`;
    if (this.#open?.key !== key) {
      const old = this.#open?.engine;
      // One that is out of reach cannot be told, and the new one is used all the same.
      if (old) this.#ended = Promise.all([this.#ended, old.close().catch(() => undefined)]).then(() => undefined);
      this.#open = status.engine === "none" ? undefined : { key, engine: this.#commands.open(this.#place) };
    }
    const open = this.#open;
    await this.#ended;
    if (!open) throw cannotRun(status);
    return open.engine;
  }
  async run(command: string, options: CommandOptions): Promise<CommandResult> { return (await this.#engine()).run(command, options); }
  async parses(path: string, text: string, signal: AbortSignal): Promise<string | undefined> { return this.commands.engine === "none" ? undefined : (await this.#engine()).parses?.(path, text, signal); }
  async runInBackground(command: string): Promise<{ handle: string; outputPath: string }> {
    const engine = await this.#engine();
    if (!engine.runInBackground) throw new UserError("unavailable", `Background commands do not run here. Run it without background; it may take ${engine.longestMs / 1000} seconds.`);
    return engine.runInBackground(command);
  }
  async stopBackground(handle: string, by?: StoppedBy): Promise<boolean> { return (await this.#open?.engine.stopBackground?.(handle, by)) ?? false; }
  async openPort(handle: string, port: number): Promise<Duplex | undefined> { return this.#open?.engine.openPort?.(handle, port); }
  background(): BackgroundState[] { return this.#open?.engine.background() ?? []; }

  async spill(name: string, text: string): Promise<string> {
    mkdirSync(this.#place.spillFolder, { recursive: true });
    const file = `${name.replace(/[^\w-]/g, "_")}.txt`;
    writeFileSync(join(this.#place.spillFolder, file), text);
    return `/spill/${file}`;
  }
  async close(): Promise<void> { await Promise.all([this.#ended, this.#open?.engine.close()]); }
}

export function readIfPresent(path: string): string | undefined { return existsSync(path) ? readFileSync(path, "utf8") : undefined; }

/** The size and time of a regular file, with its first bytes if `most` asks for some, or undefined for anything else. Links are not followed. */
export function sizeInside(root: string, path: string, most = 0): { bytes: number; modified: Date; start: Uint8Array } | undefined {
  const descriptor = openInside(root, path, constants.O_RDONLY | constants.O_NONBLOCK);
  if (descriptor === undefined) return undefined;
  try {
    const stat = fstatSync(descriptor);
    if (!stat.isFile()) return undefined;
    const start = Buffer.alloc(Math.min(most, stat.size));
    return { bytes: stat.size, modified: stat.mtime, start: start.length ? start.subarray(0, readSync(descriptor, start, 0, start.length, 0)) : start };
  } finally { closeSync(descriptor); }
}

/**
 * A regular file's bytes, or undefined for anything else. Commands can write below `root`, so links are
 * not followed, and a named pipe cannot hang the server. With `most`, no more than that is read, however large the file is.
 */
export function readInside(root: string, path: string, most?: number): Uint8Array | undefined {
  const descriptor = openInside(root, path, constants.O_RDONLY | constants.O_NONBLOCK);
  if (descriptor === undefined) return undefined;
  try {
    if (!fstatSync(descriptor).isFile()) return undefined;
    if (most === undefined) return new Uint8Array(readFileSync(descriptor));
    const bytes = new Uint8Array(most);
    let length = 0;
    while (length < most) { const count = readSync(descriptor, bytes, length, most - length, length); if (!count) break; length += count; }
    return bytes.slice(0, length);
  }
  finally { closeSync(descriptor); }
}

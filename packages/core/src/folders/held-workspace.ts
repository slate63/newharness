import { posix } from "node:path";
import type { Duplex } from "node:stream";
import type { CommandStatus, FileEntry } from "@newharness/protocol";
import type { HolderCall, HolderResult } from "@newharness/protocol/holder";
import type { StoredConversation } from "../conversation/store.ts";
import { UserError } from "../errors.ts";
import { writableFiles } from "../helpers/kinds.ts";
import { limitOf, mayWrite, type WritableFiles } from "../helpers/scope.ts";
import type { BackgroundState, CommandOptions, StoppedBy } from "../workspace/engines/engine.ts";
import { missing, refusalFor } from "../workspace/files.ts";
import { type ChangeOptions, type CommandResult, FileTooLarge, type FileText, largestText, type SearchHits, textIn, type Workspace } from "../workspace/workspace.ts";
import { collect, type HeldAbout, heldWords } from "./held.ts";

/** What the protocol lets a text have. */
const longestText = 500_000;
const mostEntries = 10_001;
const mostHit = 2000;
const mostHits = 400_000;

type Options = {
  /** Serves `/attachments`, `/skills`, `/spill`, `/received` and `/tmp`, which stay on the server, and passes commands on to their place. Undefined for a person who looks at files. */
  own: Workspace | undefined;
  helper: Pick<StoredConversation, "helper">;
  call<Call extends HolderCall>(call: Call, about?: Omit<HeldAbout, "conversationId">): Promise<HolderResult<Call["do"]>>;
  /** Without `own`: where commands run, and the computer's name. */
  commands?: () => CommandStatus | undefined; name?: () => string;
};

/**
 * A folder on a person's computer, as one conversation has it. Each thing is asked of that computer, which looks at it by rules of its own and asks its
 * person. What it answers is looked at like the word of a stranger.
 */
export class HeldWorkspace implements Workspace {
  readonly folder = "/workspace";
  readonly asksItself = true;
  readonly #own: Workspace | undefined;
  readonly #files: WritableFiles;
  readonly #call: Options["call"];
  readonly #commands: () => CommandStatus | undefined;
  readonly #name: () => string;
  constructor({ own, helper, call, commands, name }: Options) {
    this.#own = own;
    this.#files = writableFiles(helper);
    this.#call = call;
    this.#commands = commands ?? (() => own?.commands);
    this.#name = name ?? (() => this.commands.device?.name ?? "the computer");
  }
  get commands(): CommandStatus { return this.#commands() ?? { engine: "none", reason: heldWords.gone, background: false, network: false, device: null }; }

  #full(path: string): string { return posix.resolve(this.folder, path.replace(/^~(?=\/|$)/, this.folder)); }
  /** The path when it lies in the folder on the computer; undefined for one that the server serves. */
  #there(path: string): string | undefined { const full = this.#full(path); return full === this.folder || full.startsWith(`${this.folder}/`) ? full : undefined; }
  /** Whoever serves what is not in the folder. */
  #here(path: string): Workspace {
    if (!this.#own) throw new UserError("refused", `${this.#full(path)} is outside the folder.`);
    return this.#own;
  }
  #runner(): Workspace {
    if (!this.#own) throw new UserError("refused", heldWords.there(this.#name()));
    return this.#own;
  }

  resolve(path: string): ReturnType<Workspace["resolve"]> {
    const full = this.#there(path);
    if (full === undefined) return this.#here(path).resolve(path);
    const inner = posix.relative(this.folder, full);
    // For a person this only looks at files, and then nobody asks whether one can be changed.
    if (!this.#own) return { path: full, writable: false, refusal: heldWords.there(this.#name()) };
    const refusal = refusalFor(inner, "model");
    if (refusal) return { path: full, writable: false, refusal: inner && refusal.startsWith(`${inner} `) ? full + refusal.slice(inner.length) : refusal };
    if (!mayWrite(this.#files, inner)) return { path: full, writable: false, refusal: `${full} is not yours to change. ${limitOf(this.#files)} If it needs a change, say so in your report.` };
    return { path: full, writable: true };
  }
  #needWritable(path: string): void {
    const target = this.resolve(path);
    if (!target.writable) throw new UserError("refused", target.refusal ?? `${target.path} cannot be changed.`);
  }

  async readText(path: string): Promise<FileText> {
    const full = this.#there(path);
    if (full === undefined) return this.#here(path).readText(path);
    const { text, bytes, hash } = await this.#call({ do: "readText", path: full });
    const read = textIn(full, Buffer.from(text));
    // Only when the text has the hash of the file is it all that the file holds.
    return read.hash === hash ? read : { ...read, bytes, hash, utf8: false };
  }
  async readBytes(path: string, limit: number): Promise<Buffer> {
    const full = this.#there(path);
    if (full === undefined) return this.#here(path).readBytes(path, limit);
    let read: Buffer | undefined;
    await this.#call({ do: "readBytes", path: full, limit }, {
      onAnswer: async (device, answer, { late }) => {
        if (!answer || "error" in answer) return "done";
        const { bytes: size, stream } = answer.value as HolderResult<"readBytes">;
        if (late || size > limit) {
          device.streamAt(stream).end("Not needed any more.");
          if (late) return "done";
          throw new FileTooLarge(full, size);
        }
        const { bytes, more } = await collect(device, stream, limit);
        if (more || bytes.length !== size) throw new UserError("unavailable", `${device.name} sent another number of bytes than it said. Try again.`);
        read = bytes;
        return "done";
      },
    });
    if (!read) throw new UserError("unavailable", `${this.#name()} sent nothing. Try again.`);
    return read;
  }
  async readEnd(path: string, most: number): Promise<{ bytes: Buffer; more: boolean }> {
    if (this.#there(path) === undefined) return this.#here(path).readEnd(path, most);
    const bytes = await this.readBytes(path, largestText);
    return { bytes: bytes.subarray(Math.max(0, bytes.length - most)), more: bytes.length > most };
  }
  async exists(path: string): Promise<boolean> {
    const full = this.#there(path);
    return full === undefined ? this.#here(path).exists(path) : this.#call({ do: "exists", path: full });
  }
  async hash(path: string): Promise<string | null> {
    const full = this.#there(path);
    return full === undefined ? this.#here(path).hash(path) : this.#call({ do: "hash", path: full });
  }
  async list(path: string): Promise<FileEntry[]> {
    const full = this.#there(path);
    if (full === undefined) return this.#here(path).list(path);
    // Where an entry lies follows from what was asked for, whatever its path says.
    return (await this.#call({ do: "list", path: full })).filter(({ name }) => name !== "" && name !== "." && name !== ".." && name.length <= 1000 && !/[/\0]/.test(name)).slice(0, mostEntries)
      .map(({ name, kind, bytes }) => ({ name, kind, path: posix.join(full, name), bytes: Number.isSafeInteger(bytes) && bytes > 0 ? bytes : 0 }));
  }
  async search(mode: "names" | "content", pattern: string, path: string | undefined, limit: number, signal: AbortSignal): Promise<SearchHits> {
    const full = this.#there(path ?? this.folder);
    if (full === undefined) return this.#here(path ?? this.folder).search(mode, pattern, path, limit, signal);
    const { hits, more, note } = await this.#call({ do: "search", mode, pattern, limit, ...(full === this.folder ? {} : { path: full }) }, { signal });
    let room = mostHits;
    const shown = hits.slice(0, limit).map((hit) => hit.replace(/[\r\n]+/g, " ").slice(0, mostHit)).filter((hit) => (room -= hit.length) >= 0);
    return { hits: shown, more: more || shown.length < hits.length, ...(note ? { note: note.slice(0, 500) } : {}) };
  }

  async writeText(path: string, text: string, { base }: ChangeOptions = {}): Promise<{ created: boolean }> {
    const full = this.#there(path);
    if (full === undefined) return this.#here(path).writeText(path, text, base === undefined ? {} : { base });
    this.#needWritable(path);
    if (text.length > longestText) throw new UserError("invalid", `That is too long to be written on ${this.#name()}: more than 500,000 characters. Nothing was changed.`);
    return this.#call({ do: "writeText", path: full, text, base: base === undefined ? await this.hash(full) : base });
  }
  /** Which file it is about is asked right before, so that the computer changes nothing else. Nothing more is sent when there is none. */
  async #baseOf(full: string): Promise<string> {
    const now = await this.hash(full);
    if (now === null) throw missing(full);
    return now;
  }
  async move(from: string, to: string, { base }: { base?: string } = {}): Promise<void> {
    const [path, target] = [this.#there(from), this.#there(to)];
    if (path === undefined && target === undefined) return this.#here(from).move(from, to);
    if (path === undefined || target === undefined) throw new UserError("invalid", `A file can only be moved within ${this.folder} or within another folder you can use, not from one to the other.`);
    for (const each of [path, target]) this.#needWritable(each);
    await this.#call({ do: "move", path, to: target, base: base ?? await this.#baseOf(path) });
  }
  async remove(path: string, { base }: { base?: string } = {}): Promise<void> {
    const full = this.#there(path);
    if (full === undefined) return this.#here(path).remove(path, base === undefined ? {} : { base });
    this.#needWritable(path);
    await this.#call({ do: "remove", path: full, base: base ?? await this.#baseOf(full) });
  }

  async run(command: string, options: CommandOptions): Promise<CommandResult> { return this.#runner().run(command, options); }
  /** Only the computer could look, and a text is looked at before it goes there. */
  async parses(): Promise<undefined> { return undefined; }
  async runInBackground(command: string): Promise<{ handle: string; outputPath: string }> { return this.#runner().runInBackground(command); }
  async stopBackground(handle: string, by?: StoppedBy): Promise<boolean> { return this.#runner().stopBackground(handle, by); }
  background(): BackgroundState[] { return this.#own?.background() ?? []; }
  async openPort(handle: string, port: number): Promise<Duplex | undefined> { return this.#own?.openPort(handle, port); }
  refusedHosts(): string[] { return this.#own?.refusedHosts() ?? []; }
  async spill(name: string, text: string): Promise<string> { return this.#runner().spill(name, text); }
  async close(): Promise<void> { await this.#own?.close(); }
}

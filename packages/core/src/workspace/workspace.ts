import { isUtf8 } from "node:buffer";
import type { Duplex } from "node:stream";
import type { CommandStatus, FileEntry } from "@newharness/protocol";
import { UserError } from "../errors.ts";
import type { BackgroundState, CommandOptions, StoppedBy } from "./engines/engine.ts";
import { sha256 } from "../storage/ids.ts";
import type { FilesOptions } from "./files.ts";

/** A folder the model can name. Paths are the ones the model sees, never the server's own layout. */
export type Root = {
  inside: string; host: string; writable: boolean;
  /** Why nothing here can be changed, for the end of a sentence. */
  refusal?: string;
  /** Commands only read here, whatever `writable` says, and nothing is ever removed after one. Such a folder is not the server's own. */
  commands?: "read";
  /** Somebody's own folder on their computer, where they work too. Nothing in it is deleted after a command: what was made under a protected name gets another one. */
  person?: true;
  /** Told of each temporary file here before it is made and when it is gone. */
  temporary?: FilesOptions["temporary"];
};

/** `hash` is over all bytes of the file. Without `utf8`, `text` is not all the file holds, so writing it back would damage the file. */
export type FileText = { path: string; text: string; lines: number; bytes: number; hash: string; utf8: boolean };
export type CommandResult = { exitCode: number | null; output: string; timedOut: boolean; stopped: boolean };
/** `base` is the hash the file must still have, or null when there may be none. Left out, whatever is there is replaced. */
export type ChangeOptions = { base?: string | null };
/** `note` says that not everything was searched, and why. */
export type SearchHits = { hits: string[]; more: boolean; note?: string };

/** The file holds more than the caller wants to read. Nothing of it was read. */
export class FileTooLarge extends UserError {
  readonly bytes: number;
  constructor(path: string, bytes: number) { super("invalid", `${path} is ${(bytes / 1048576).toFixed(1)} MB, too large to read whole. Use run with head, tail or grep.`); this.bytes = bytes; }
}

export const largestText = 20 * 1024 * 1024;
/** Whether these bytes are no text. */
export const isBinary = (bytes: Uint8Array): boolean => bytes.subarray(0, 8000).includes(0);
/** The text that a file's bytes hold. `path` is the whole one. */
export function textIn(path: string, bytes: Buffer): FileText {
  if (bytes.length > largestText) throw new FileTooLarge(path, bytes.length);
  if (isBinary(bytes)) throw new UserError("invalid", `${path} is not a text file.`);
  const text = bytes.toString("utf8");
  return { path, text, bytes: bytes.length, lines: text === "" ? 0 : text.split("\n").length - (text.endsWith("\n") ? 1 : 0), hash: sha256(bytes), utf8: isUtf8(bytes) };
}

/**
 * Everything a conversation may do to files and commands goes through here: the roots and the permission to
 * use them are checked by the implementation, on the machine that holds the files. A workspace held on another
 * machine would be a second implementation; nothing outside this folder would change.
 */
export interface Workspace {
  /** Where relative paths start. */
  readonly folder: string;
  /** Where its commands run now. */
  readonly commands: CommandStatus;
  /** The holder of this folder asks its person, so the server does not ask about files of it and commands in it. Files outside the workspace folder stay with the server. */
  readonly asksItself?: boolean;
  /** `refusal` says why a file cannot be changed. */
  resolve(path: string): { path: string; writable: boolean; refusal?: string };
  readText(path: string): Promise<FileText>;
  /** Throws a FileTooLarge for more than `limit` bytes. */
  readBytes(path: string, limit: number): Promise<Buffer>;
  /** The last bytes of a file of any size, at most `most`. `more`: there are others before them. */
  readEnd(path: string, most: number): Promise<{ bytes: Buffer; more: boolean }>;
  /** Throws a FileError with the code ECHANGED when the file is not the one that `base` names. */
  writeText(path: string, text: string, options?: ChangeOptions): Promise<{ created: boolean }>;
  /** SHA-256 over all bytes of a file; null when there is none. */
  hash(path: string): Promise<string | null>;
  /** Moves one file or link, never over something that exists, and only within the workspace folder or within /tmp. Makes the folders above its new place. */
  /** `base` counts only for a folder that asks itself: the file has to hold that still. */
  move(from: string, to: string, options?: { base?: string }): Promise<void>;
  /** Removes one file or link for good, and no folder. Whoever calls this keeps what it held before. Throws ECHANGED when it is not the one that `base` names. */
  remove(path: string, options?: { base?: string }): Promise<void>;
  /** Waits until this conversation may change files in the workspace folder, and tells `say` that it waits. Throws a UserError when it may not. Without it, nobody waits. */
  takeTurn?(signal: AbortSignal, say: (text: string) => void): Promise<void>;
  exists(path: string): Promise<boolean>;
  list(path: string): Promise<FileEntry[]>;
  search(mode: "names" | "content", pattern: string, path: string | undefined, limit: number, signal: AbortSignal): Promise<SearchHits>;
  run(command: string, options: CommandOptions): Promise<CommandResult>;
  /** Whether a file parses, as the place for commands sees it without being asked to run something. Undefined: it does, or is not checked. */
  parses(path: string, text: string, signal: AbortSignal): Promise<string | undefined>;
  /** Starts a command that outlives the call. Its output goes to a file the model can read. */
  runInBackground(command: string): Promise<{ handle: string; outputPath: string }>;
  stopBackground(handle: string, by?: StoppedBy): Promise<boolean>;
  background(): BackgroundState[];
  /** A connection to a port that a command in the background opened, paused. Undefined when nothing answers there within 5 seconds, and on a server without doors. */
  openPort(handle: string, port: number): Promise<Duplex | undefined>;
  /** Hosts a command tried to reach and was refused since the last time this was asked. */
  refusedHosts(): string[];
  /** Saves long output where `read` can reach it, and returns the path. */
  spill(name: string, text: string): Promise<string>;
  close(): Promise<void>;
}

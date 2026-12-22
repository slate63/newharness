import type { FileEntry } from "@newharness/protocol";
import type { SandboxStatus } from "@newharness/sandbox";

/** A folder the model can name. Paths are the ones the model sees, never the server's own layout. */
export type Root = { inside: string; host: string; writable: boolean };

/** `hash` is over all bytes of the file. Without `utf8`, `text` is not all the file holds, so writing it back would damage the file. */
export type FileText = { path: string; text: string; lines: number; bytes: number; hash: string; utf8: boolean };
export type CommandResult = { exitCode: number | null; output: string; timedOut: boolean; stopped: boolean };
/** `note` says that not everything was searched, and why. */
export type SearchHits = { hits: string[]; more: boolean; note?: string };

/**
 * Everything a conversation may do to files and commands goes through here: the roots and the permission to
 * use them are checked by the implementation, on the machine that holds the files. A workspace held on another
 * machine would be a second implementation; nothing outside this folder would change.
 */
export interface Workspace {
  /** Where relative paths start. */
  readonly folder: string;
  readonly sandbox: SandboxStatus;
  /** `refusal` says why a file cannot be changed. */
  resolve(path: string): { path: string; writable: boolean; refusal?: string };
  readText(path: string): Promise<FileText>;
  readBytes(path: string, limit: number): Promise<Buffer>;
  writeText(path: string, text: string): Promise<{ created: boolean }>;
  exists(path: string): Promise<boolean>;
  list(path: string): Promise<FileEntry[]>;
  search(mode: "names" | "content", pattern: string, path: string | undefined, limit: number, signal: AbortSignal): Promise<SearchHits>;
  run(command: string, options: { timeoutMs: number; signal: AbortSignal; onOutput?: (text: string) => void; environment?: Record<string, string> }): Promise<CommandResult>;
  /** Starts a command that outlives the call. Its output goes to a file the model can read. */
  runInBackground(command: string): Promise<{ handle: string; outputPath: string }>;
  stopBackground(handle: string): Promise<boolean>;
  background(): { handle: string; command: string; running: boolean; exitCode: number | null; outputPath: string }[];
  /** Hosts a command tried to reach and was refused since the last time this was asked. */
  refusedHosts(): string[];
  /** Saves long output where `read` can reach it, and returns the path. */
  spill(name: string, text: string): Promise<string>;
  close(): Promise<void>;
}

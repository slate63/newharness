import type { Duplex } from "node:stream";
import type { CommandStatus } from "@newharness/protocol";
import { UserError } from "../../errors.ts";
import type { WritableFiles } from "../../helpers/scope.ts";
import type { TerminalSource } from "../../terminals/terminals.ts";
import type { UserSpace } from "../../users/space.ts";
import type { GitAuthor } from "../git/git-work.ts";
import type { Doors } from "../door.ts";
import type { ProtectedGuard } from "../protected.ts";
import type { CommandResult, Root } from "../workspace.ts";

/** The name under which it is written down where commands run. */
export const placeOf = ({ engine, device }: CommandStatus): string => (engine === "runner" ? `runner:${device?.id ?? ""}` : engine);
/** Whether that is another computer. Nothing was written down before there were any. */
export const isElsewhere = (place: string | undefined): boolean => place?.startsWith("runner:") ?? false;

/** Whose commands they are, and what those may reach. */
export type EnginePlace = {
  userId: string;
  /** Null when it belongs to a workspace alone. */
  conversationId: string | null;
  /** Null for a chat, which has only a folder of its own. */
  workspaceId: string | null;
  folder: "/workspace";
  /** Asked at each use, because an activated skill adds one and a right can end. With a path, only the root that holds it is needed. */
  roots: (path?: string) => Root[];
  /** What may be changed in the workspace folder; null for all of it. */
  files: WritableFiles;
  spillFolder: string;
  egressSocket: () => Promise<string | undefined>;
  /** Hosts a command tried to reach and was refused since the last time this was asked. */
  refusedHosts: () => string[];
  /** The hosts that `egressSocket` opens now. */
  hosts: () => string[];
  /** Told when a command in the background has ended, by itself or not. */
  ended?: () => void;
  /** Whose name a commit carries that a command makes. Asked at each command. Null, or absent: the assistant's own. */
  author?: () => GitAuthor | null;
  /** Remembers which protected files others put there from now on, for a command that may run for hours. Absent for a chat, whose folder nobody else writes to. */
  guard?: () => ProtectedGuard;
  /** The way in to ports that commands open. Undefined, or absent: there is none, and commands are confined without a door. Asked at each command. */
  doors?: () => Doors | undefined;
  /** Told when a command in the background has opened a port that can be reached through its door. */
  port?: (handle: string, port: number) => void;
};

export type CommandOptions = {
  timeoutMs?: number; signal: AbortSignal; onOutput?: (text: string) => void; environment?: Record<string, string>;
  /** Where it starts, as the command before it left it. Only the built-in shell can; elsewhere a command starts in the workspace folder. */
  folder?: string;
  /** With false it reaches no host, whatever the workspace allows. */
  network?: false;
  /** Its output is read by a program: what there is to tell the model about files or earlier commands waits for the next command without this. */
  quiet?: true;
};
/** Who stopped a command before it ended by itself. */
export type StoppedBy = "person" | "assistant";
/** Once `running` is false, all that the command printed is at `outputPath`. */
export type BackgroundState = { handle: string; command: string; running: boolean; exitCode: number | null; outputPath: string; startedAt: string; endedAt: string | null; stoppedBy?: StoppedBy };

/** Carries out the commands of one conversation. */
export interface CommandEngine {
  status(): CommandStatus;
  /** For a command without a time of its own. */
  readonly longestMs: number;
  /** `folder` and `environment` as the command left them, where that is known. */
  run(command: string, options: CommandOptions): Promise<CommandResult & { folder?: string; environment?: Record<string, string> }>;
  /** Starts a command that outlives the call. Absent where nothing runs in the background. */
  runInBackground?(command: string): Promise<{ handle: string; outputPath: string }>;
  /** Without `by` it was the assistant. */
  stopBackground?(handle: string, by?: StoppedBy): Promise<boolean>;
  background(): BackgroundState[];
  /** A shell on a terminal of its own, for a person. Answers once it runs. Absent where no program can draw on a screen. */
  openTerminal?(id: string, cols: number, rows: number): Promise<TerminalSource>;
  /** A connection to a port that a command in the background opened. Undefined when nothing answers there, or it has no door. */
  openPort?(handle: string, port: number): Promise<Duplex | undefined>;
  /** Whether a file parses, where that is quick; undefined when it is not checked. */
  parses?(path: string, text: string, signal: AbortSignal): Promise<string | undefined>;
  /** Ends everything that runs. Another command may still follow. */
  close(): Promise<void>;
}

/** What a place for commands is asked about. Null: the server as a whole. */
export type CommandsOf = { kind: "chat" | "agent"; workspaceId: string | null } | null;
export type EngineSource = {
  /** Undefined: not for this one. `engine: "none"` with a reason: it would be, but cannot. */
  status(space: UserSpace | null, of: CommandsOf): CommandStatus | undefined;
  open(place: EnginePlace): CommandEngine;
};

/** The administrator took the place away. */
export const switchedOff = "This is switched off now.";
export const cannotRun = ({ reason, device }: Pick<CommandStatus, "reason"> & Partial<Pick<CommandStatus, "device">>): UserError =>
  new UserError("unavailable", device ? `Commands do not run on ${device.name} now${reason ? `: ${reason}` : "."}` : reason === switchedOff ? reason : `Commands cannot run on this server: ${reason}`);

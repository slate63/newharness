import { z } from "zod";
import { FileChange, FileEntry } from "./entities.ts";

/**
 * What the server and a computer that somebody added say to each other. The computer holds copies of files, or folders of its own, and carries out calls on them.
 * Neither trusts the other's words: every message and every result is checked against this file when it arrives.
 *
 * This is not part of the package's main export, because the interface has no use for it.
 */
export const holderVersion = { major: 1, minor: 1 } as const;

const id = z.string().min(1).max(64);
const hash = z.string().regex(/^[0-9a-f]{64}$/);
/** As the model sees it: no empty step, no `.` and no `..`. */
const path = z.string().min(1).max(1000).regex(/^\/workspace(\/(?!\.{1,2}(\/|$))[^/\0]+)*$/);
/** 32 bytes as base64url. The last character has only one form for the same bytes, so equal keys are equal texts. */
const key = z.string().regex(/^[\w-]{42}[AEIMQUYcgkosw048]$/);
/** 64 bytes in the same way. */
const signature = z.string().regex(/^[\w-]{85}[AQgw]$/);
const whole = z.number().int();
const count = whole.min(0);

export const DeviceKind = z.enum(["desktop", "runner"]);
export type DeviceKind = z.infer<typeof DeviceKind>;
/** `browse` came with minor version 1. A server of version 1.0 cannot read it, so it is not said to one. */
export const Ability = z.enum(["commands", "programs", "browse"]);
export type Ability = z.infer<typeof Ability>;

const joinStart = "nhj1.";
/** What a person carries from the browser to the computer: where the server is, the key it will prove, and a code that is good once. */
export const JoinText = z.object({ address: z.url({ protocol: /^https?$/ }).max(300), key, code: key, kind: DeviceKind });
export type JoinText = z.infer<typeof JoinText>;
export const writeJoinText = (join: JoinText): string => joinStart + Buffer.from(JSON.stringify(JoinText.parse(join))).toString("base64url");
/** Undefined for whatever is no join text. */
export function readJoinText(text: string): JoinText | undefined {
  const trimmed = text.trim();
  if (!trimmed.startsWith(joinStart) || trimmed.length > 2000) return undefined;
  try { return JoinText.safeParse(JSON.parse(Buffer.from(trimmed.slice(joinStart.length), "base64url").toString("utf8"))).data; }
  catch { return undefined; }
}

const version = z.object({ major: count, minor: count });
// The three greetings are the only messages that are not encrypted.
export const HolderHello = z.object({ type: z.literal("hello"), version, kind: DeviceKind, key, ephemeral: key, nonce: key, joining: z.boolean() });
export type HolderHello = z.infer<typeof HolderHello>;
export const ServerHello = z.object({ type: z.literal("hello"), version, key, ephemeral: key, nonce: key, signature });
export type ServerHello = z.infer<typeof ServerHello>;
export const HolderProof = z.object({ type: z.literal("proof"), signature });
export type HolderProof = z.infer<typeof HolderProof>;

export const FolderMode = z.enum(["plan", "ask", "accept-edits", "auto-run"]);
export type FolderMode = z.infer<typeof FolderMode>;
/** A folder that lives on the computer. The whole list is sent after connecting and at every change. */
export const HeldFolder = z.object({
  id, name: z.string().min(1).max(60), paused: z.boolean(), mode: FolderMode, trusted: z.boolean(), answersFromWeb: z.boolean(), undo: z.boolean(),
  commands: z.object({ engine: z.enum(["sandbox", "built-in", "none"]), reason: z.string().max(300), background: z.boolean(), network: z.boolean() }),
  git: z.object({ branch: z.string().max(1000), changed: count, ahead: count, behind: count }).nullable(),
  /** What the model is told of the place and of moving files there. */
  place: z.string().max(4000), move: z.string().max(4000), instructionFiles: z.array(z.string().max(1000)).max(10),
});
export type HeldFolder = z.infer<typeof HeldFolder>;

const hosts = z.array(z.string().max(300)).max(50);
const environment = z.record(z.string(), z.string());
const command = z.string().max(200_000);
/** No way out for this command, whatever hosts are allowed for the folder on the computer. */
const network = z.literal(false).optional();
const handle = z.string().min(1).max(20);

export const HolderCall = z.discriminatedUnion("do", [
  // Files of a folder that lives on the computer.
  z.object({ do: z.literal("readText"), path }),
  z.object({ do: z.literal("readBytes"), path, limit: count }),
  z.object({ do: z.literal("exists"), path }),
  z.object({ do: z.literal("list"), path }),
  z.object({ do: z.literal("hash"), path }),
  z.object({ do: z.literal("search"), mode: z.enum(["names", "content"]), pattern: z.string().max(1000), path: path.optional(), limit: count.max(500) }),
  /** `base` is the hash the file must still have, or null when there may be none. */
  z.object({ do: z.literal("writeText"), path, text: z.string().max(500_000), base: hash.nullable() }),
  z.object({ do: z.literal("makeFolder"), path }),
  z.object({ do: z.literal("move"), path, to: path, base: hash }),
  z.object({ do: z.literal("remove"), path, base: hash }),
  /** Comes before the first call of a turn, so that the turn can be undone. */
  z.object({ do: z.literal("turn"), eventId: id }),
  z.object({ do: z.literal("changes") }),
  z.object({ do: z.literal("revert"), path }),
  z.object({ do: z.literal("rewind"), eventId: id }),

  // Copies of folders that live on the server. All but the workspace belong to a conversation and are only read.
  /** Names the state the copy shall have. The answer names the contents that are missing; when none is, the copy has that state, but for files that changed there since the last result. */
  z.object({ do: z.literal("mirror.offer"), place: z.enum(["workspace", "attachments", "skills", "spill", "bundle"]), root: hash }),
  /** The contents come in the stream as `writeContent` makes them. In a call that names a conversation they are for its places, otherwise for the workspace. */
  z.object({ do: z.literal("mirror.objects"), stream: count, count }),
  /** What the command with the number `of` changed, from this entry on. Asked again while there is more, and from 0 again while a command goes on. */
  z.object({ do: z.literal("mirror.result"), of: count, from: count }),
  /** Deletes the copy; in a call that names a conversation, only what belongs to that conversation. */
  z.object({ do: z.literal("mirror.clear") }),

  // Commands.
  /** `files`: what may be changed, or null for all of the workspace. */
  z.object({ do: z.literal("run"), command, environment, timeoutMs: whole.positive(), hosts, files: z.array(z.string().max(1000)).nullable(), network }),
  z.object({ do: z.literal("start"), command, hosts, network }),
  z.object({ do: z.literal("stop"), handle }),
  /** All commands in the background, or what one of them printed last. */
  z.object({ do: z.literal("background"), handle: handle.optional() }),

  // MCP servers that are programs. The call's `folderId` stands for one MCP server of one person. A program ends with the connection on which it was started.
  /** Installs the package, unless it is there already. */
  z.object({ do: z.literal("program.install"), from: z.enum(["npm", "pypi"]), name: z.string().min(1).max(300) }),
  z.object({ do: z.literal("program.start"), command: z.array(z.string()).min(1).max(101), environment, hosts }),
  z.object({ do: z.literal("program.stop") }),

  /** `handle`: of a command in the background, or the id of a terminal. */
  z.object({ do: z.literal("port.open"), handle: id, port: whole.min(1).max(65535) }),
  z.object({ do: z.literal("terminal.open"), id, hosts, cols: whole.min(1).max(400), rows: whole.min(1).max(200) }),

  // One errand in a browser window of the desktop app, since minor version 1. The call's `folderId` is `browser`.
  z.object({ do: z.literal("browse.open"), errandId: id, goal: z.string().max(500), start: z.string().max(2000), facts: z.array(z.string().max(200)).max(10) }),
  /** Another part of the page, or the one that holds `find`. */
  z.object({ do: z.literal("browse.view"), errandId: id, part: whole, find: z.string().max(200).optional() }),
  /** `view` is the one the act was chosen from, and `n` the element. For `ask`, `n` is 0 and `text` the question to the person. */
  z.object({ do: z.literal("browse.act"), errandId: id, view: whole, act: z.enum(["click", "fill", "choose", "back", "ask"]), n: whole, text: z.string().max(1200) }),
  z.object({ do: z.literal("browse.close"), errandId: id }),
]);
export type HolderCall = z.infer<typeof HolderCall>;

const stream = count;
const nothing = z.null();
/** One part of a page. `said` is what the person answered or added. */
const browseView = z.object({
  view: whole, address: z.string(), title: z.string(), part: whole, parts: whole,
  elements: z.array(z.object({ n: whole, kind: z.string(), name: z.string(), value: z.string(), options: z.array(z.string()) })).max(40),
  text: z.string().max(3000), said: z.string().max(200).optional(),
});
/** What each call gives when it went well. */
export const holderResults = {
  readText: z.object({ text: z.string().max(500_000), bytes: count, lines: count, hash }),
  readBytes: z.object({ bytes: count, stream }),
  exists: z.boolean(),
  list: z.array(FileEntry),
  hash: hash.nullable(),
  search: z.object({ hits: z.array(z.string()).max(500), more: z.boolean(), note: z.string().optional() }),
  writeText: z.object({ created: z.boolean() }),
  makeFolder: nothing, move: nothing, remove: nothing,
  turn: z.object({ place: z.string().max(4000), move: z.string().max(4000) }),
  changes: z.array(FileChange),
  revert: nothing, rewind: nothing,
  "mirror.offer": z.object({ missing: z.array(hash).max(5000), more: z.boolean() }),
  "mirror.objects": nothing,
  /**
   * `root` is the state after the command. `stream` brings the contents of just these entries, but for those that the copy was given with the last offer.
   * The path begins with `/workspace/` and is otherwise any text: whoever takes the entry judges it, so that one bad name does not hide the others.
   * `before` is what both sides agreed on last. A folder has `folderHash` in the place of a hash.
   */
  "mirror.result": z.object({
    root: hash, more: z.boolean(), stream,
    changed: z.array(z.object({ path: z.string().min(1).max(4000), kind: z.enum(["file", "run", "link", "folder"]), before: hash.nullable(), after: hash.nullable() })).max(5000),
  }),
  "mirror.clear": nothing,
  /** `stream` brings the whole output when it is longer than `output`. */
  run: z.object({ exitCode: whole.nullable(), timedOut: z.boolean(), output: z.string().max(200_000), stream: stream.nullable() }),
  start: z.object({ handle }),
  stop: z.boolean(),
  background: z.array(z.object({ handle, command, running: z.boolean(), exitCode: whole.nullable(), startedAt: z.string(), endedAt: z.string().nullable(), output: z.string().max(200_000).optional() })),
  /** The program that an npm package brings, and the version that is installed. Empty for others. */
  "program.install": z.object({ program: z.string().max(200), version: z.string().max(200) }),
  "program.start": z.object({ input: stream, output: stream, errors: stream }),
  "program.stop": nothing,
  "port.open": z.object({ stream }),
  "terminal.open": z.object({ stream }),
  "browse.open": browseView, "browse.view": browseView, "browse.act": browseView, "browse.close": nothing,
} as const satisfies Record<HolderCall["do"], z.ZodType>;
export type HolderResult<Do extends HolderCall["do"]> = z.infer<(typeof holderResults)[Do]>;

/** Stands for a folder in `mirror.result`, whatever is in it. */
export const folderHash = "0".repeat(64);
/** What a `mirror.offer` or `mirror.result` is refused with when no state can be taken of the copy. The server then begins with a new copy. */
export const copyTooLarge = "The copy is larger than 2 GB or 200,000 files.";
/** A larger file is not sent back from a copy. */
export const largestContent = 512 * 1024 * 1024;
const headBytes = 6;
/** Contents follow each other in a stream, each after six bytes with its length. What it is named by is not sent: the other side works it out. */
export function writeContent(bytes: Uint8Array): Buffer[] {
  const head = Buffer.alloc(headBytes);
  head.writeUIntBE(bytes.length, 0, headBytes);
  return [head, Buffer.from(bytes.buffer, bytes.byteOffset, bytes.length)];
}
/** The contents of a stream. Throws when one is larger than `most`, and when the stream ends within one. */
export async function* readContents(stream: AsyncIterable<Uint8Array>, most: number): AsyncGenerator<Buffer, void, undefined> {
  const head = Buffer.alloc(headBytes);
  let headed = 0, missing = 0;
  let pieces: Uint8Array[] = [];
  for await (const chunk of stream) {
    for (let at = 0; at < chunk.length;) {
      if (headed < headBytes) {
        head[headed++] = chunk[at++] as number;
        if (headed < headBytes) continue;
        missing = head.readUIntBE(0, headBytes);
        if (missing > most) throw new Error("A content is larger than it may be.");
      } else {
        const piece = chunk.subarray(at, at + missing);
        // Copied, because the piece can be a part of something larger that is used again.
        pieces.push(Uint8Array.from(piece));
        at += piece.length;
        missing -= piece.length;
      }
      if (missing > 0) continue;
      yield Buffer.concat(pieces);
      pieces = [];
      headed = 0;
    }
  }
  if (headed > 0) throw new Error("A content was cut short.");
}

export const HolderProblem = z.enum(["not-found", "refused", "changed", "invalid", "interrupted", "cancelled", "paused", "unknown", "unavailable", "failed"]);
export type HolderProblem = z.infer<typeof HolderProblem>;

const credit = z.object({ type: z.literal("credit"), stream, bytes: count });
const end = z.object({ type: z.literal("end"), stream, problem: z.string().max(400).optional() });
/** The number of a call. It rises for each folder, also after a restart of either side. */
const n = whole.positive();

export const FromHolder = z.discriminatedUnion("type", [
  z.object({ type: z.literal("join"), code: key, name: z.string().max(60), platform: z.string().max(60) }),
  /** `last`: the highest number seen for each folder. */
  z.object({ type: z.literal("here"), appVersion: z.string().max(40), platform: z.string().max(60), abilities: z.array(Ability), folders: z.array(HeldFolder).max(20), last: z.record(id, count) }),
  z.object({ type: z.literal("folders"), folders: z.array(HeldFolder).max(20) }),
  /** Only to be shown, at most four a second. */
  z.object({ type: z.literal("output"), folderId: id, n, text: z.string().max(16_384) }),
  z.object({ type: z.literal("result"), folderId: id, n, ok: z.boolean(), value: z.unknown(), problem: HolderProblem.optional(), message: z.string().max(4000).optional() }),
  /** `hash`: SHA-256 of the title, a line end and the subject. */
  z.object({ type: z.literal("asking"), folderId: id, n, why: z.enum(["mode", "secret", "delete", "command", "host", "browse"]), title: z.string().max(300), subject: z.string().max(200_000), subjectKind: z.enum(["diff", "command", "text"]), hash, answerable: z.boolean() }),
  z.object({ type: z.literal("asked"), folderId: id, n, allow: z.boolean(), feedback: z.string().max(2000), by: z.enum(["computer", "web"]) }),
  /** From the desktop app only. */
  z.object({ type: z.literal("person"), at: z.enum(["here", "away", "locked"]) }),
  z.object({ type: z.literal("connections"), entries: z.array(z.object({
    at: z.string().max(40), purpose: z.string().max(40), host: z.string().max(300), port: count, allowed: z.boolean(), reason: z.string().max(400), bytesUp: count, bytesDown: count, folderId: id.nullable(),
  })).max(200) }),
  /** A command in the background, or a program. */
  z.object({ type: z.literal("ended"), folderId: id, handle: id, exitCode: whole.nullable() }),
  z.object({ type: z.literal("bye"), why: z.enum(["sleep", "quit", "paused"]) }),
  credit, end,
]);
export type FromHolder = z.infer<typeof FromHolder>;

export const ToHolder = z.discriminatedUnion("type", [
  z.object({ type: z.literal("joined"), deviceId: id, server: z.string().max(300), account: z.string().max(200) }),
  z.object({ type: z.literal("refused"), why: z.enum(["code", "removed", "older", "newer", "not-allowed"]), message: z.string().max(1000) }),
  /** `desktopApp`: the oldest version of the app that works with this server, the newest there is, and the page to get it from. */
  z.object({ type: z.literal("welcome"), deviceId: id, desktopApp: z.object({ minimum: z.string().max(40), newest: z.string().max(40), releases: z.url().max(300) }).optional() }),
  /** Whether the offline mode of the server is on. Said before `welcome` and at every change. Until the next one it counts also without a connection. */
  z.object({ type: z.literal("offline"), on: z.boolean() }),
  z.object({ type: z.literal("call"), n, folderId: id, ownerId: id, conversationId: id.nullable(), jobId: id.nullable(), mode: FolderMode, call: HolderCall }),
  /** Counts only for a folder that takes answers from the browser, and only for exactly this hash. */
  z.object({ type: z.literal("answer"), folderId: id, n, hash, allow: z.boolean(), feedback: z.string().max(2000) }),
  z.object({ type: z.literal("cancel"), folderId: id, n }),
  /** The result has arrived and can be forgotten. */
  z.object({ type: z.literal("ack"), folderId: id, n }),
  z.object({ type: z.literal("notice"), id, kind: z.string().max(40), title: z.string().max(200), body: z.string().max(300), conversationId: id.nullable() }),
  credit, end,
]);
export type ToHolder = z.infer<typeof ToHolder>;

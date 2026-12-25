import { z } from "zod";

/**
 * What the core and the program that interprets commands say to each other over its input and output. Neither trusts the other's words:
 * every message is checked when it arrives, and so is every answer.
 *
 * A message is 4 bytes with the length of all that follows, 4 bytes with the length of the JSON, both with the highest byte first, the JSON,
 * and then raw bytes if it has some. Where the input and output of a program travel in JSON, each character stands for one byte.
 */
export const EngineLimits = z.object({ timeMs: z.number(), outputBytes: z.number(), fileBytes: z.number(), steps: z.number() });
export type EngineLimits = z.infer<typeof EngineLimits>;

const Environment = z.record(z.string(), z.string());

export const EngineCode = z.enum(["ENOENT", "EACCES", "EROFS", "EEXIST", "ENOTDIR", "EISDIR", "ENOTEMPTY", "EFBIG", "ENOSPC", "EINVAL"]);
export type EngineCode = z.infer<typeof EngineCode>;

const Commit = z.string().regex(/^[0-9a-f]{40}$/);
const Refs = z.string().max(1000);
/** What the server's own git does on one workspace where there is no command sandbox. One form for each thing it can be asked for. */
export const GitJob = z.discriminatedUnion("do", [
  /** `hosted`: it was cloned, so its branches are compared with those of the host. */
  z.object({ do: z.literal("state"), hosted: z.boolean() }),
  z.object({ do: z.literal("branches") }),
  z.object({ do: z.literal("switchTo"), name: Refs, make: z.boolean(), from: z.object({ commit: Commit, known: Commit.nullable() }).optional() }),
  z.object({ do: z.literal("status") }),
  z.object({ do: z.literal("commitOf"), ref: Refs }),
  z.object({ do: z.literal("diff"), from: Refs, to: Refs.nullable(), fromAncestor: z.boolean() }),
  z.object({ do: z.literal("log"), limit: z.number().int().min(0) }),
  z.object({ do: z.literal("commit"), message: z.string(), author: z.object({ name: z.string(), email: z.string() }), paths: z.array(z.string()).min(1) }),
  /** Copies a branch out of another repository of the same person, whose folder is `from`. */
  z.object({ do: z.literal("takeBranch"), name: Refs, from: z.string() }),
  /** These three talk to the git host, through the core. `depth`: only so many of the newest commits. */
  z.object({ do: z.literal("clone"), branch: Refs.optional(), depth: z.number().int().min(1).nullable() }),
  z.object({ do: z.literal("remote"), action: z.enum(["fetch", "pull", "push"]), branch: Refs, all: z.boolean(), /** For a push: what goes to the host in place of the newest commit. */ commit: Commit.optional() }),
  z.object({ do: z.literal("fetchRef"), ref: Refs, as: Refs, depth: z.number().int().min(1).nullable() }),
  /**
   * What a command of the model said after "git". `closed`: names in the workspace that a command may not change, so that a switch that would is refused
   * before it begins. `author`: whose name a commit carries, when it is not the assistant's own.
   */
  z.object({ do: z.literal("words"), args: z.array(z.string()), closed: z.array(z.string()), author: z.object({ name: z.string(), email: z.string() }).optional() }),
]);
export type GitJob = z.infer<typeof GitJob>;
const count = z.number().int().min(0);
/** What each of them gives. Whatever does not fit ends the program. */
export const gitResults = {
  state: z.object({ branch: z.string().max(1000), changed: count, ahead: count, behind: count, partial: z.boolean() }).nullable(),
  branches: z.array(z.object({ name: z.string().max(1000), local: z.boolean() })),
  takeBranch: Commit,
  switchTo: z.null(),
  status: z.array(z.object({ path: z.string().min(1), state: z.enum(["new", "changed", "deleted"]) })),
  commitOf: Commit.nullable(),
  diff: z.array(z.object({ path: z.string().min(1), status: z.enum(["added", "modified", "deleted"]), added: count, removed: count, binary: z.boolean(), diff: z.string() })),
  log: z.array(z.object({ id: Commit, author: z.string(), at: z.string().max(100), subject: z.string() })),
  commit: Commit,
  clone: z.null(), remote: z.null(), fetchRef: Commit,
  /** Each character stands for one byte. */
  words: z.object({ exitCode: count, output: z.string() }),
} as const satisfies Record<GitJob["do"], z.ZodType>;
export type GitResult<Do extends GitJob["do"]> = z.infer<(typeof gitResults)[Do]>;

/** What git itself takes as a branch name. In quotes, and behind `refs/heads/`, it is nothing but a name to the shell and to git. */
export const isBranchName = (name: string): boolean => name !== "" && name.length <= 250 && !/[\s\p{C}~^:?*[\\]|\.\.|\/\/|@\{|^[-/.]|\/\.|[/.]$|\.lock(\/|$)/u.test(name) && name !== "@" && name !== "HEAD";

const files = (count: number) => (count === 1 ? "1 file has changes that are" : `${count} files have changes that are`);
/** What a person is told when git does not do something, whichever git it was. */
export const gitSays = {
  taken: (name: string) => `There is a branch named ${name} already.`,
  noBranch: (name: string) => `There is no branch named ${name} here. Fetch first if it is new on the git host.`,
  notFetched: "That commit is not in this workspace. Fetch it first.",
  uncommitted: (changed: number) => `${files(changed)} not committed. Commit them first, or make a new branch, which takes them along.`,
  onNoBranch: "The workspace has commits that are on no branch, and switching would lose them. Make a new branch first, which keeps them.",
  repositoryInside: (path: string, branch: string) => `${path} is a repository of its own, and ${branch} has a file in its place, so switching would delete it. Move it out of the workspace first.`,
  ownCommits: (branch: string) => `The branch ${branch} has commits of its own. Rename it or push them first.`,
  noCommit: "There is no such commit in this workspace.",
  noneInCommon: "The two have no commit in common.",
  unchanged: (path: string) => `${path} has no changes that could be committed. Look again.`,
  parted: "The two histories have parted. Pull requests and merges are made on the git host.",
  behind: (branch: string) => `The git host has commits on ${branch} that are not here. Pull them first.`,
  tooLarge: "This repository is too large for the built-in git. Download it as a .zip from the git host and upload that, or add it on a server with the command sandbox.",
  git: (text: string) => `Git said: ${text.trim().slice(-400) || "nothing"}`,
} as const;

export const ToEngine = z.discriminatedUnion("type", [
  z.object({
    type: z.literal("start"), role: z.enum(["shell", "python", "check", "git"]), git: GitJob.optional(), command: z.string().optional(), args: z.array(z.string()).optional(), stdin: z.string().optional(),
    folder: z.string(), environment: Environment, limits: EngineLimits,
  }),
  z.discriminatedUnion("ok", [
    /** `value` is checked against `answers`. */
    z.object({ type: z.literal("answer"), ok: z.literal(true), value: z.unknown() }),
    /** `message`: the sentence of a refusal, shown to the model instead of the usual words for the code. */
    z.object({ type: z.literal("answer"), ok: z.literal(false), code: EngineCode, message: z.string().max(500).optional() }),
  ]),
]);
export type ToEngine = z.infer<typeof ToEngine>;
export type EngineStart = Extract<ToEngine, { type: "start" }>;

export const EngineAsk = z.discriminatedUnion("what", [
  /** For a link, everything says what the link is and never what it leads to. `write` carries the bytes. `list` gives what `stat` says of each entry. At most `largestPart` bytes are read at once. */
  z.object({
    type: z.literal("ask"), what: z.enum(["stat", "list", "read", "write", "mkdir", "remove", "move", "link", "readlink", "mode"]), path: z.string(),
    /** The new path of a move, or where a link leads. */
    to: z.string().optional(),
    from: z.number().optional(), length: z.number().optional(), everything: z.boolean().optional(), executable: z.boolean().optional(),
  }),
  /** Only the shell asks for this one. */
  z.object({ type: z.literal("ask"), what: z.literal("program"), name: z.string(), args: z.array(z.string()), stdin: z.string(), folder: z.string(), environment: Environment }),
  /** Only Python asks for this one. The answer carries the bytes. */
  z.object({ type: z.literal("ask"), what: z.literal("package"), name: z.string() }),
  /** Only git asks for this one: what the git host of the workspace has, and then to exchange objects with it. The core knows the address. Both ways carry bytes. */
  z.object({ type: z.literal("ask"), what: z.literal("host"), step: z.enum(["refs", "pack"]), service: z.enum(["upload", "receive"]) }),
]);
export type EngineAsk = z.infer<typeof EngineAsk>;
export type FileAsk = Extract<EngineAsk, { path: string }>;

export const FromEngine = z.discriminatedUnion("type", [
  z.object({ type: z.literal("ready"), version: z.string() }),
  /** What a program prints while it runs. */
  z.object({ type: z.literal("live"), text: z.string() }),
  /** `errors`: what a program that the shell asked for wrote to its error output. From a check: the ways out that were open. */
  z.object({ type: z.literal("done"), exitCode: z.number(), output: z.string(), errors: z.string().optional(), folder: z.string(), environment: Environment }),
  /** How a job for git ended. `value` is checked against `gitResults`, and `message` is a sentence for the person. */
  z.object({ type: z.literal("result"), value: z.unknown(), refusal: z.object({ code: z.enum(["not-found", "invalid", "conflict", "unavailable"]), message: z.string().max(2000) }).optional() }),
  EngineAsk,
]);
export type FromEngine = z.infer<typeof FromEngine>;
export type EngineResult = Extract<FromEngine, { type: "result" }>;
export type EngineDone = Extract<FromEngine, { type: "done" }>;

const Stat = z.object({ kind: z.enum(["file", "folder", "link", "other"]), bytes: z.number(), modifiedMs: z.number(), changedMs: z.number(), inode: z.number(), executable: z.boolean() });
export type EngineStat = z.infer<typeof Stat>;
const nothing = z.null();
/** The `value` of a good answer to each `ask`. */
export const answers = {
  stat: Stat.nullable(), list: z.array(Stat.extend({ name: z.string() })), read: nothing, write: z.object({ created: z.boolean() }), mkdir: nothing, remove: nothing, move: nothing, link: nothing, readlink: z.string(), mode: nothing,
  program: z.object({ exitCode: z.number(), output: z.string(), errors: z.string() }), package: nothing, host: nothing,
} as const;
export type EngineAnswer<What extends EngineAsk["what"]> = z.infer<(typeof answers)[What]>;

export const largestPart = 8 * 1024 * 1024;
export const largestMessage = 256 * 1024 * 1024;

/** A message that breaks these rules. Whoever hears one ends the talk. */
export class BrokenMessage extends Error {}

export type Heard<Message> = { message: Message; bytes: Uint8Array };

export function encodeMessage(message: ToEngine | FromEngine, bytes: Uint8Array = new Uint8Array()): Uint8Array {
  const json = new TextEncoder().encode(JSON.stringify(message));
  const length = 4 + json.length + bytes.length;
  if (length > largestMessage) throw new BrokenMessage("This message is too long.");
  const whole = new Uint8Array(4 + length);
  const view = new DataView(whole.buffer);
  view.setUint32(0, length);
  view.setUint32(4, json.length);
  whole.set(json, 8);
  whole.set(bytes, 8 + json.length);
  return whole;
}

const numberAt = (bytes: Uint8Array, at: number) => new DataView(bytes.buffer, bytes.byteOffset).getUint32(at);
/** From the first 4 bytes of a message, how many follow. */
function lengthIn(head: Uint8Array): number {
  const length = numberAt(head, 0);
  if (length < 4 || length > largestMessage) throw new BrokenMessage(`A message cannot be ${length} bytes long.`);
  return length;
}
function messageIn<Message>(body: Uint8Array, shape: z.ZodType<Message>): Heard<Message> {
  const length = numberAt(body, 0);
  if (length > body.length - 4) throw new BrokenMessage("A message is shorter than it says.");
  let json: unknown;
  try { json = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(body.subarray(4, 4 + length))); } catch { throw new BrokenMessage("A message is no JSON."); }
  const parsed = shape.safeParse(json);
  if (!parsed.success) throw new BrokenMessage("A message has a form that is not known.");
  return { message: parsed.data, bytes: body.subarray(4 + length) };
}

/** Reads one message. `read` gives exactly as many bytes as it is asked for. */
export function readMessage<Message>(read: (length: number) => Uint8Array, shape: z.ZodType<Message>): Heard<Message> {
  return messageIn(read(lengthIn(read(4))), shape);
}

/** Puts messages together again that come in pieces. */
export class MessageStream<Message> {
  readonly #shape: z.ZodType<Message>;
  #pieces: Uint8Array[] = [];
  #held = 0;
  /** How many bytes are needed before anything can be done. */
  #wanted = 4;
  #inBody = false;
  constructor(shape: z.ZodType<Message>) { this.#shape = shape; }

  #take(): Uint8Array {
    const whole = new Uint8Array(this.#held);
    let at = 0;
    for (const piece of this.#pieces) { whole.set(piece, at); at += piece.length; }
    const rest = whole.subarray(this.#wanted);
    this.#pieces = rest.length ? [rest] : [];
    this.#held = rest.length;
    return whole.subarray(0, this.#wanted);
  }
  push(piece: Uint8Array): Heard<Message>[] {
    this.#pieces.push(piece);
    this.#held += piece.length;
    const heard: Heard<Message>[] = [];
    while (this.#held >= this.#wanted) {
      const taken = this.#take();
      if (this.#inBody) heard.push(messageIn(taken, this.#shape));
      this.#wanted = this.#inBody ? 4 : lengthIn(taken);
      this.#inBody = !this.#inBody;
    }
    return heard;
  }
}

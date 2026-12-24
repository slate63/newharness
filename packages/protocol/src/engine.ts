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

export const ToEngine = z.discriminatedUnion("type", [
  z.object({
    type: z.literal("start"), role: z.enum(["shell", "python", "check"]), command: z.string().optional(), args: z.array(z.string()).optional(), stdin: z.string().optional(),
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
]);
export type EngineAsk = z.infer<typeof EngineAsk>;
export type FileAsk = Extract<EngineAsk, { path: string }>;

export const FromEngine = z.discriminatedUnion("type", [
  z.object({ type: z.literal("ready"), version: z.string() }),
  /** What a program prints while it runs. */
  z.object({ type: z.literal("live"), text: z.string() }),
  /** `errors`: what a program that the shell asked for wrote to its error output. From a check: the ways out that were open. */
  z.object({ type: z.literal("done"), exitCode: z.number(), output: z.string(), errors: z.string().optional(), folder: z.string(), environment: Environment }),
  EngineAsk,
]);
export type FromEngine = z.infer<typeof FromEngine>;
export type EngineDone = Extract<FromEngine, { type: "done" }>;

const Stat = z.object({ kind: z.enum(["file", "folder", "link", "other"]), bytes: z.number(), modifiedMs: z.number(), changedMs: z.number(), inode: z.number(), executable: z.boolean() });
export type EngineStat = z.infer<typeof Stat>;
const nothing = z.null();
/** The `value` of a good answer to each `ask`. */
export const answers = {
  stat: Stat.nullable(), list: z.array(Stat.extend({ name: z.string() })), read: nothing, write: z.object({ created: z.boolean() }), mkdir: nothing, remove: nothing, move: nothing, link: nothing, readlink: z.string(), mode: nothing,
  program: z.object({ exitCode: z.number(), output: z.string(), errors: z.string() }), package: nothing,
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

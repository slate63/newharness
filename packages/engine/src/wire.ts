import { answers, encodeMessage, type EngineAnswer, type EngineAsk, type EngineCode, BrokenMessage, type FromEngine, readMessage, ToEngine } from "@newharness/protocol/engine";

/** The two ends of the talk with the core. Both wait until all bytes are there: after its limits are set, this program can wait for nothing else. */
export type Pipe = {
  /** Fills part of `into` and says how much, or 0 when the core is gone. */
  read: (into: Uint8Array) => number;
  write: (from: Uint8Array) => number;
};

/** A request that the core turned down. `refusal` is its sentence for the model, if it gave one. */
export class AskError extends Error {
  readonly code: EngineCode;
  readonly refusal: string | undefined;
  constructor(code: EngineCode, refusal?: string) { super(`${code}: ${refusal ?? usual[code]}`); this.code = code; this.refusal = refusal; }
}
const usual: Record<EngineCode, string> = {
  ENOENT: "no such file or directory", EACCES: "permission denied", EROFS: "read-only file system", EEXIST: "file already exists", ENOTDIR: "not a directory",
  EISDIR: "illegal operation on a directory", ENOTEMPTY: "directory not empty", EFBIG: "file too large", ENOSPC: "no space left on device", EINVAL: "invalid argument",
};

export type Answered<What extends EngineAsk["what"]> = { value: EngineAnswer<What>; bytes: Uint8Array };
/** Asks the core for something and waits. Throws `AskError` when it says no. */
export type Asks = <Ask extends EngineAsk>(ask: Ask, bytes?: Uint8Array) => Answered<Ask["what"]>;

/** The core has gone, or stopped listening. */
export class Gone extends Error {}

export class Wire {
  readonly #pipe: Pipe;
  constructor(pipe: Pipe) { this.#pipe = pipe; }

  #read = (length: number): Uint8Array => {
    const whole = new Uint8Array(length);
    for (let done = 0; done < length;) {
      const count = this.#pipe.read(whole.subarray(done));
      if (!count) throw new Gone("The core is gone.");
      done += count;
    }
    return whole;
  };
  hear(): { message: ToEngine; bytes: Uint8Array } { return readMessage(this.#read, ToEngine); }
  say(message: FromEngine, bytes?: Uint8Array): void {
    const whole = encodeMessage(message, bytes);
    for (let done = 0; done < whole.length;) done += this.#pipe.write(whole.subarray(done));
  }
  readonly ask: Asks = <Ask extends EngineAsk>(ask: Ask, bytes?: Uint8Array): Answered<Ask["what"]> => {
    this.say(ask, bytes);
    const { message, bytes: given } = this.hear();
    if (message.type !== "answer") throw new BrokenMessage("This is no answer.");
    if (!message.ok) throw new AskError(message.code, message.message);
    const value = answers[ask.what].safeParse(message.value);
    if (!value.success) throw new BrokenMessage(`This is no answer to "${ask.what}".`);
    return { value: value.data as EngineAnswer<Ask["what"]>, bytes: given };
  };
}

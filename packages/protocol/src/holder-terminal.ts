/**
 * What goes through the stream that `terminal.open` opens. Each frame is one byte for its kind, four bytes for the length (big endian), and the content.
 * The kinds d, r, b and x are those of the program that draws the terminal in the sandbox. The others are for what can happen between two computers:
 *
 *     d  both ways      bytes of the terminal
 *     r  to the runner  columns and rows, two bytes each
 *     b  to the server  "1" when something other than the shell itself runs in front, "0" when not
 *     x  to the server  the exit code in four bytes. Before `w`, and only when there is one
 *     s  to the server  the first frame of a stream: "1" when the terminal is new, "0" when it goes on
 *     c  both ways      how many bytes of `d` have come here since the terminal began, in eight bytes. What is above that is sent again, and nothing
 *                       of `d` is sent before the first `c` came
 *     w  to the server  it has ended, and why; empty when the shell ended by itself. The last frame
 *     e  to the runner  end it. After `w`: nobody needs to know of it any more
 *
 * A stream does not outlive its connection. The same call with the same id gives a new one to a terminal that still runs.
 */
export type TerminalFrame =
  | { kind: "data"; bytes: Uint8Array } | { kind: "size"; cols: number; rows: number } | { kind: "busy"; busy: boolean } | { kind: "code"; code: number }
  | { kind: "began"; isNew: boolean } | { kind: "count"; count: number } | { kind: "over"; why: string } | { kind: "end" };

const largestFrame = 1024 * 1024;
/** Longer data goes in several frames. */
const largestData = 64 * 1024;
const longestWhy = 2000;
const letters = { data: "d", size: "r", busy: "b", code: "x", began: "s", count: "c", over: "w", end: "e" } as const satisfies Record<TerminalFrame["kind"], string>;
const lengths: Readonly<Record<string, number>> = { r: 4, b: 1, x: 4, s: 1, c: 8, e: 0 };
/** What each side takes. */
const taken = { runner: "drce", server: "dbxscw" } as const;

function numbers(length: number, write: (view: DataView) => void): Uint8Array {
  const bytes = new Uint8Array(length);
  write(new DataView(bytes.buffer));
  return bytes;
}
function contentOf(frame: TerminalFrame): Uint8Array {
  switch (frame.kind) {
    case "data": return frame.bytes;
    case "size": return numbers(4, (view) => { view.setUint16(0, frame.cols); view.setUint16(2, frame.rows); });
    case "busy": return new TextEncoder().encode(frame.busy ? "1" : "0");
    case "began": return new TextEncoder().encode(frame.isNew ? "1" : "0");
    case "code": return numbers(4, (view) => { view.setInt32(0, frame.code); });
    case "count": return numbers(8, (view) => { view.setBigUint64(0, BigInt(frame.count)); });
    case "over": return new TextEncoder().encode(frame.why.slice(0, longestWhy));
    case "end": return new Uint8Array(0);
  }
}
function* framesOf(frame: TerminalFrame): Generator<TerminalFrame> {
  if (frame.kind !== "data") { yield frame; return; }
  for (let at = 0; at < frame.bytes.length; at += largestData) yield { kind: "data", bytes: frame.bytes.subarray(at, at + largestData) };
}
/** The bytes of a frame, or of several for long data. */
export function writeTerminalFrame(frame: TerminalFrame): Uint8Array {
  const parts = [...framesOf(frame)].map((each) => { const content = contentOf(each); return { letter: letters[each.kind], content }; });
  const all = new Uint8Array(parts.reduce((sum, { content }) => sum + 5 + content.length, 0));
  let at = 0;
  for (const { letter, content } of parts) {
    all[at] = letter.charCodeAt(0);
    new DataView(all.buffer).setUint32(at + 1, content.length);
    all.set(content, at + 5);
    at += 5 + content.length;
  }
  return all;
}

/** Puts frames together again from the pieces of a stream. Nothing of the other side is believed: `read` throws at the first thing that is no frame for this side. */
export class TerminalFrames {
  readonly #taken: string;
  #left = new Uint8Array(0);
  constructor(side: keyof typeof taken) { this.#taken = taken[side]; }
  read(piece: Uint8Array): TerminalFrame[] {
    let all = piece;
    if (this.#left.length) {
      all = new Uint8Array(this.#left.length + piece.length);
      all.set(this.#left);
      all.set(piece, this.#left.length);
    }
    const view = new DataView(all.buffer, all.byteOffset, all.byteLength);
    const found: TerminalFrame[] = [];
    let at = 0;
    for (; all.length - at >= 5;) {
      const letter = String.fromCharCode(all[at] as number), length = view.getUint32(at + 1);
      const right = lengths[letter];
      if (!this.#taken.includes(letter) || length > largestFrame || (right !== undefined && length !== right) || (letter === "w" && length > 4 * longestWhy)) throw new Error("That is no frame of a terminal.");
      if (all.length - at < 5 + length) break;
      found.push(this.#one(letter, all.subarray(at + 5, at + 5 + length)));
      at += 5 + length;
    }
    // A copy, so that a whole piece is not kept for a few bytes.
    this.#left = new Uint8Array(all.subarray(at));
    return found;
  }
  #one(letter: string, content: Uint8Array): TerminalFrame {
    const view = new DataView(content.buffer, content.byteOffset, content.byteLength);
    switch (letter) {
      case "r": return { kind: "size", cols: view.getUint16(0), rows: view.getUint16(2) };
      case "b": return { kind: "busy", busy: content[0] === 0x31 };
      case "s": return { kind: "began", isNew: content[0] === 0x31 };
      case "x": return { kind: "code", code: view.getInt32(0) };
      case "c": return { kind: "count", count: Number(view.getBigUint64(0)) };
      case "w": return { kind: "over", why: new TextDecoder().decode(content) };
      case "e": return { kind: "end" };
      default: return { kind: "data", bytes: content };
    }
  }
}

/** Bytes that were sent, or wait to be, until the other side says that it has them. After a lost connection the rest is sent again. */
export class Unheard {
  #pieces: Uint8Array[] = [];
  #start = 0;
  #end = 0;
  get size(): number { return this.#end - this.#start; }
  add(bytes: Uint8Array): void { if (bytes.length) { this.#pieces.push(bytes); this.#end += bytes.length; } }
  /** The other side has this many since the beginning. Throws when that cannot be. */
  heard(count: number): void {
    if (count < this.#start || count > this.#end) throw new Error("That many bytes were never on their way.");
    while (this.#start < count) {
      const first = this.#pieces[0] as Uint8Array, some = count - this.#start;
      if (first.length <= some) this.#pieces.shift(); else this.#pieces[0] = first.subarray(some);
      this.#start += Math.min(first.length, some);
    }
  }
  /** What the other side does not have yet. */
  rest(): readonly Uint8Array[] { return [...this.#pieces]; }
}

/** So much of what was printed last is kept for a page that comes later. */
export const keptText = 256 * 1024;
/** The most in one message. */
const largestPart = 64 * 1024;
/** Whoever reads the output does not wait longer than this for it. */
const gatherMs = 16;

type Part = { seq: number; text: string };

/** What a terminal printed: decoded, gathered into numbered parts, and the last of them kept. */
export class OutputBuffer {
  readonly #send: (part: Part) => void;
  readonly #decoder = new TextDecoder("utf-8", { ignoreBOM: true });
  #kept: Part[] = [];
  #keptLength = 0;
  #waiting = "";
  #timer: NodeJS.Timeout | undefined;
  #seq = 0;
  /** Where each part that no page has drawn yet ends, counted from the first character. */
  #undrawn: { seq: number; end: number }[] = [];
  #sent = 0;
  #drawn = 0;
  constructor(send: (part: Part) => void) { this.#send = send; }

  /** A character whose bytes come in two pieces is held back until it is whole. */
  add(bytes: Uint8Array): void { this.addText(this.#decoder.decode(bytes, { stream: true })); }
  addText(text: string): void {
    this.#waiting += text;
    if (this.#waiting.length >= largestPart) this.flush();
    else if (this.#waiting) this.#timer ??= setTimeout(() => this.flush(), gatherMs);
  }
  /** Sends what was gathered. */
  flush(): void {
    clearTimeout(this.#timer);
    this.#timer = undefined;
    while (this.#waiting) {
      // A character of two halves stays in one part.
      const end = this.#waiting.length > largestPart && /[\uD800-\uDBFF]/.test(this.#waiting.charAt(largestPart - 1)) ? largestPart - 1 : largestPart;
      const part = { seq: ++this.#seq, text: this.#waiting.slice(0, end) };
      this.#waiting = this.#waiting.slice(end);
      this.#kept.push(part);
      this.#keptLength += part.text.length;
      while (this.#kept[0] && this.#keptLength - this.#kept[0].text.length >= keptText) this.#keptLength -= (this.#kept.shift() as Part).text.length;
      this.#sent += part.text.length;
      this.#undrawn.push({ seq: part.seq, end: this.#sent });
      this.#send(part);
    }
  }
  /** Nothing more comes. */
  end(): void { this.#waiting += this.#decoder.decode(); this.flush(); }

  /** What was printed after a part, as far as it is kept. */
  after(seq: number): { text: string; seq: number; cut: boolean } {
    this.flush();
    const first = this.#kept[0]?.seq ?? this.#seq + 1;
    return { text: this.#kept.filter((part) => part.seq > seq).map((part) => part.text).join(""), seq: this.#seq, cut: seq + 1 < first };
  }
  /** A page has drawn everything up to this part. Of several pages the furthest one counts, so that one that sleeps holds up nobody. */
  drawn(seq: number): void {
    while (this.#undrawn[0] && this.#undrawn[0].seq <= seq) this.#drawn = (this.#undrawn.shift() as { end: number }).end;
  }
  /** Nobody draws anything now, so nothing is waited for. */
  nobodyDraws(): void { this.drawn(this.#seq); }
  /** How much no page has drawn yet. */
  get undrawn(): number { return this.#sent + this.#waiting.length - this.#drawn; }
}

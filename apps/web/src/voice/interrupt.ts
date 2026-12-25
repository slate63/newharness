/** Notices that somebody talks while the assistant speaks, although the microphone hears the assistant too. */

const frameSeconds = 0.02;
const frameMs = frameSeconds * 1000;
/** A cough or a door is shorter. */
const longEnough = 300;
/** Whoever sits at the device is closer to the microphone than the rest of the voice that the browser did not take out. */
const louder = 3;
/** With headphones nothing of the voice is heard. Then the noise of a quiet room must not count as speech. */
const leastOwn = 0.01;
const measured = Math.round(1 / frameSeconds);
/** Between two syllables it is quiet for a moment. */
const longestGap = 200;
/** The beginning of a word is softer than the rest of it. */
const before = 200;
const mostKept = Math.round(1.5 / frameSeconds);

/** `own`: how loud the microphone hears the voice of the assistant. `forMs`: for how long it has been this loud. */
export const heardOver = (level: number, own: number, forMs: number): boolean => forMs >= longEnough && level >= louder * Math.max(own, leastOwn);

/** For one answer. `rate` is that of the microphone. */
export class Interruption {
  readonly #frame: Float32Array;
  #filled = 0;
  #own = 0;
  #measured = 0;
  #loud = 0;
  #quiet = 0;
  #kept: Float32Array[] = [];
  constructor(rate: number) { this.#frame = new Float32Array(Math.floor(rate * frameSeconds)); }

  /**
   * Gives what the person has said so far as soon as it is sure that they speak, so that their first word is not lost.
   * `sounding`: the voice can be heard at the moment. Its first second is only measured.
   */
  add(samples: Float32Array, sounding: boolean): Float32Array | null {
    let isOver = false;
    for (let at = 0; at < samples.length;) {
      const part = samples.subarray(at, at + this.#frame.length - this.#filled);
      this.#frame.set(part, this.#filled);
      this.#filled += part.length;
      at += part.length;
      if (this.#filled < this.#frame.length) break;
      this.#filled = 0;
      // The rest of this piece is kept as well, because it belongs to what the person says.
      isOver = this.#take(this.#frame.slice(), sounding) || isOver;
    }
    if (!isOver) return null;
    const said = new Float32Array(this.#kept.length * this.#frame.length + this.#filled);
    this.#kept.forEach((frame, i) => said.set(frame, i * this.#frame.length));
    said.set(this.#frame.subarray(0, this.#filled), this.#kept.length * this.#frame.length);
    return said;
  }

  #take(frame: Float32Array, sounding: boolean): boolean {
    const level = Math.sqrt(frame.reduce((sum, sample) => sum + sample * sample, 0) / frame.length);
    if (this.#measured < measured) {
      if (sounding) {
        this.#measured++;
        this.#own = Math.max(this.#own, level);
      }
      return false;
    }
    this.#kept.push(frame);
    if (this.#kept.length > mostKept) this.#kept.shift();
    // Whether this moment alone is loud enough. How long it has been is asked below.
    if (heardOver(level, this.#own, longEnough)) {
      this.#loud += frameMs;
      this.#quiet = 0;
      return heardOver(level, this.#own, this.#loud);
    }
    this.#quiet += frameMs;
    if (this.#quiet > longestGap) this.#loud = 0;
    if (this.#loud === 0) this.#kept = this.#kept.slice(-before / frameMs);
    return false;
  }
}

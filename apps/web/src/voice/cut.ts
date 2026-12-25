/** A piece of what was said. They count from 1, without a gap. */
export type Cut = { number: number; samples: Float32Array };

const frameSeconds = 0.02;
const inFrames = (seconds: number): number => Math.round(seconds / frameSeconds);
const shortest = inFrames(6);
const pause = inFrames(0.6);
/** The server takes no longer one. */
const longest = inFrames(28);
/** Speech models invent words for silence, so a piece needs this much speech to be one. */
const leastSpeech = inFrames(0.2);
const remembered = inFrames(3);
const alwaysQuiet = 0.01;
/** In 3 seconds without any pause the quietest part is speech too, and must not be taken for the noise of the room. */
const loudestRoom = 0.02;

/** Cuts sound at pauses. `rate` is that of the microphone, and the pieces keep it. */
export class Cutter {
  readonly #frame: Float32Array;
  #filled = 0;
  #piece: Float32Array[] = [];
  /** How loud the last 3 seconds were. */
  #levels: number[] = [];
  #speech = 0;
  #quiet = 0;
  #number = 1;
  /** How loud the last frame was, from 0 to 1. */
  level = 0;
  constructor(rate: number) { this.#frame = new Float32Array(Math.floor(rate * frameSeconds)); }

  /** For how many seconds nobody has spoken. */
  get quietFor(): number { return this.#quiet * frameSeconds; }

  /** Whether somebody has spoken since the last cut. */
  get hasSpeech(): boolean { return this.#speech >= leastSpeech; }

  add(samples: Float32Array): Cut[] {
    const cuts: Cut[] = [];
    for (let at = 0; at < samples.length;) {
      const part = samples.subarray(at, at + this.#frame.length - this.#filled);
      this.#frame.set(part, this.#filled);
      this.#filled += part.length;
      at += part.length;
      if (this.#filled < this.#frame.length) break;
      this.#filled = 0;
      this.#take(this.#frame.slice());
      if ((this.#piece.length >= shortest && this.#quiet >= pause) || this.#piece.length >= longest) cuts.push(...this.end());
    }
    return cuts;
  }
  /** What is there so far, if somebody spoke in it. */
  end(): Cut[] {
    const frames = this.#piece, hasSpeech = this.hasSpeech;
    this.#piece = [];
    this.#speech = 0;
    if (!hasSpeech) return [];
    const samples = new Float32Array(frames.length * this.#frame.length);
    frames.forEach((frame, i) => samples.set(frame, i * this.#frame.length));
    return [{ number: this.#number++, samples }];
  }

  #take(frame: Float32Array): void {
    this.#piece.push(frame);
    this.level = Math.sqrt(frame.reduce((sum, sample) => sum + sample * sample, 0) / frame.length);
    this.#levels.push(this.level);
    if (this.#levels.length > remembered) this.#levels.shift();
    const room = this.#levels.toSorted((a, b) => a - b)[Math.floor(this.#levels.length / 10)] ?? 0;
    if (this.level < Math.max(alwaysQuiet, 2.5 * Math.min(room, loudestRoom))) this.#quiet++;
    else {
      this.#quiet = 0;
      this.#speech++;
    }
  }
}

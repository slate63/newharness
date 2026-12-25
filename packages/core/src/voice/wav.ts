import { UserError } from "../errors.ts";

/** What dictation sends: 16 kHz, one channel, 16 bits. */
export const soundRate = 16_000;
export const mostSeconds = 28;
const headBytes = 44;
/** The largest body that is read at all. The longest piece is a little smaller. */
export const mostSoundBytes = 1_048_576;

const refuse = (): never => { throw new UserError("invalid", `This is not sound as this app records it: WAV, 16 kHz, one channel, 16 bits, at most ${mostSeconds} seconds.`); };

/**
 * Looks at every field of the header, because the program behind may be less careful with a file that was made to harm it.
 * Only the one form that this app itself writes is taken.
 */
export function checkWav(bytes: Uint8Array): { seconds: number } {
  if (bytes.byteLength <= headBytes) return refuse();
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const word = (at: number): string => String.fromCharCode(...bytes.subarray(at, at + 4));
  const sound = bytes.byteLength - headBytes;
  const isRight = word(0) === "RIFF" && view.getUint32(4, true) === bytes.byteLength - 8 && word(8) === "WAVE" && word(12) === "fmt " && view.getUint32(16, true) === 16
    && view.getUint16(20, true) === 1 && view.getUint16(22, true) === 1 && view.getUint32(24, true) === soundRate && view.getUint32(28, true) === soundRate * 2
    && view.getUint16(32, true) === 2 && view.getUint16(34, true) === 16 && word(36) === "data" && view.getUint32(40, true) === sound && sound % 2 === 0;
  const seconds = sound / (soundRate * 2);
  return isRight && seconds <= mostSeconds ? { seconds } : refuse();
}

/** Sound in which nobody speaks. */
export function quietWav(seconds: number): Uint8Array {
  const sound = Math.round(seconds * soundRate) * 2;
  const bytes = new Uint8Array(headBytes + sound);
  const view = new DataView(bytes.buffer);
  const write = (at: number, text: string): void => bytes.set(new TextEncoder().encode(text), at);
  write(0, "RIFF"); view.setUint32(4, bytes.byteLength - 8, true); write(8, "WAVEfmt "); view.setUint32(16, 16, true); view.setUint16(20, 1, true); view.setUint16(22, 1, true);
  view.setUint32(24, soundRate, true); view.setUint32(28, soundRate * 2, true); view.setUint16(32, 2, true); view.setUint16(34, 16, true); write(36, "data"); view.setUint32(40, sound, true);
  return bytes;
}

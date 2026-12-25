/** What the server takes: 16 kHz, one channel, 16 bits. */
export const soundRate = 16_000;
const headBytes = 44;

/** Brings sound to 16 kHz. Each new sample is the mean of the old ones around it, the nearest counting most, so that high tones do not turn into others. */
export function resample(samples: Float32Array, from: number): Float32Array {
  if (from === soundRate) return samples;
  const step = from / soundRate;
  const reach = Math.max(step, 1);
  const result = new Float32Array(Math.floor(samples.length / step));
  for (let i = 0; i < result.length; i++) {
    const middle = i * step;
    let sum = 0, weights = 0;
    for (let at = Math.max(Math.ceil(middle - reach), 0); at <= middle + reach && at < samples.length; at++) {
      const weight = 1 - Math.abs(at - middle) / (reach + 1e-6);
      sum += (samples[at] ?? 0) * weight;
      weights += weight;
    }
    result[i] = weights > 0 ? sum / weights : 0;
  }
  return result;
}

/** `samples` at 16 kHz as a WAV file with the shortest header there is. */
export function toWav(samples: Float32Array): Uint8Array<ArrayBuffer> {
  const bytes = new Uint8Array(headBytes + samples.length * 2);
  const view = new DataView(bytes.buffer);
  const write = (at: number, text: string): void => bytes.set(new TextEncoder().encode(text), at);
  write(0, "RIFF");
  view.setUint32(4, bytes.byteLength - 8, true);
  write(8, "WAVEfmt ");
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, 1, true);
  view.setUint32(24, soundRate, true);
  view.setUint32(28, soundRate * 2, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  write(36, "data");
  view.setUint32(40, samples.length * 2, true);
  samples.forEach((sample, i) => view.setInt16(headBytes + i * 2, Math.round(Math.max(-1, Math.min(1, sample)) * 32_767), true));
  return bytes;
}

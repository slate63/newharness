import { expect, it } from "vitest";
import { checkWav } from "../../../packages/core/src/voice/wav.ts";
import { Cutter, type Cut } from "../../../apps/web/src/voice/cut.ts";
import { resample, toWav } from "../../../apps/web/src/voice/wav.ts";

const rate = 48_000;
const tone = (seconds: number, loud = 0.2) => Float32Array.from({ length: seconds * rate }, (_, i) => Math.sin((i / rate) * 2 * Math.PI * 200) * loud);
const cut = (...parts: Float32Array[]) => { const cutter = new Cutter(rate), cuts: Cut[] = []; for (const part of parts) for (let at = 0; at < part.length; at += 2048) cuts.push(...cutter.add(part.subarray(at, at + 2048))); return [...cuts, ...cutter.end()].map(({ number, samples }) => [number, Math.round(samples.length / rate)]); };
it("cuts at pauses", () => {
  expect(cut(tone(7), tone(0.7, 0), tone(3))).toEqual([[1, 8], [2, 3]]);
  expect(cut(tone(40))).toEqual([[1, 28], [2, 12]]);
  expect(cut(tone(10, 0))).toEqual([]);
  expect(cut(tone(10, 0.004), tone(2))).toEqual([[1, 6]]);
});
it("makes what the server takes, with the tone it had", () => {
  for (const from of [44_100, 48_000, 16_000]) {
    const samples = resample(Float32Array.from({ length: from * 28 }, (_, i) => Math.sin((i / from) * 2 * Math.PI * 440) * 0.5), from);
    expect(checkWav(toWav(samples)).seconds).toBeCloseTo(28, 2);
    let ups = 0;
    for (let i = 1; i < 16_000; i++) if ((samples[i - 1] ?? 0) < 0 && (samples[i] ?? 0) >= 0) ups++;
    expect(Math.abs(ups - 440)).toBeLessThan(3);
  }
});

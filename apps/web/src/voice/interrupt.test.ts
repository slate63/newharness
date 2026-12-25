import { expect, test } from "vitest";
import { heardOver, Interruption } from "./interrupt.ts";
const rate = 48000;
let seed = 1;
const noise = () => { seed = (seed * 16807) % 2147483647; return (seed / 2147483647) * 2 - 1; };
/** Speech-like: syllables at 4 Hz that go up and down, phrases louder and softer. */
const sound = (s: number, amp: number, flat = false) => Float32Array.from({ length: s * rate }, (_, i) => { const t = i / rate; return noise() * amp * (flat ? 1 : Math.abs(Math.sin(Math.PI * 4 * t)) * (0.7 + 0.3 * Math.sin(t))); });
const feed = (it: Interruption, x: Float32Array, sounding = true) => { for (let i = 0; i < x.length; i += 2048) { const r = it.add(x.subarray(i, i + 2048), sounding); if (r) return { at: i / rate, r }; } return null; };
test("rule", () => { expect(heardOver(1, 0.1, 200)).toBe(false); expect(heardOver(1, 0.1, 300)).toBe(true); expect(heardOver(0.29, 0.1, 900)).toBe(false); expect(heardOver(0.02, 0, 900)).toBe(false); });
test("200 ms no, longer yes", () => {
  const a = new Interruption(rate); expect(feed(a, sound(1.5, 0.05))).toBe(null);
  expect(feed(a, sound(0.2, 0.6, true))).toBe(null); expect(feed(a, sound(1, 0.05))).toBe(null);
  const hit = feed(a, sound(0.5, 0.6, true)); expect(hit).not.toBe(null); expect(hit!.at).toBeLessThan(0.35);
  expect(hit!.r.length / rate).toBeGreaterThan(0.45);
});
test("own voice 60 s never, spoken syllables over it do", () => {
  const a = new Interruption(rate); expect(feed(a, sound(60, 0.33))).toBe(null);
  const b = new Interruption(rate); feed(b, sound(2, 0.05)); const hit = feed(b, sound(2, 0.5)); expect(hit).not.toBe(null); console.log("noticed after", hit!.at);
});
test("nothing before measured; headphones", () => {
  const a = new Interruption(rate); expect(feed(a, sound(3, 0.8), false)).toBe(null);
  const b = new Interruption(rate); feed(b, sound(1.2, 0.002)); expect(feed(b, sound(2, 0.2))).not.toBe(null);
});

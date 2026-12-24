import { createHash } from "node:crypto";
import { crc32, deflateSync, inflateSync } from "node:zlib";
import { Refusal } from "./git-files.ts";
import { oidOf } from "./git-objects.ts";

/** Many objects in one piece, as git sends and keeps them. */

export type Kind = "commit" | "tree" | "blob" | "tag";
const kinds: Record<number, Kind> = { 1: "commit", 2: "tree", 3: "blob", 4: "tag" };
const [byPlace, byName] = [6, 7];
/** One object is no larger than this. The server writes no larger file either. */
const largestObject = 200 * 1024 * 1024;
const damaged = () => new Refusal("unavailable", "What the git host sent is damaged. Try again.");
const hex = (bytes: Uint8Array) => Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");
const unhex = (text: string) => Uint8Array.from(text.match(/../g) ?? [], (pair) => Number.parseInt(pair, 16));

/** Gives the content and how many bytes it took. */
function unpacked(bytes: Uint8Array, size: number): { content: Uint8Array; length: number } {
  if (size > largestObject) throw new Refusal("unavailable", "A file in this repository is too large for the built-in git.");
  try {
    const { buffer, engine } = inflateSync(bytes, { info: true, maxOutputLength: size + 1, chunkSize: Math.min(Math.max(size + 1, 64), 1024 * 1024) } as object) as unknown as { buffer: Uint8Array; engine: { bytesWritten: number } };
    if (buffer.length !== size) throw damaged();
    return { content: buffer, length: engine.bytesWritten };
  } catch (error) { throw error instanceof Refusal ? error : damaged(); }
}
/** Puts an object together from another and what is different. */
function applied(base: Uint8Array, change: Uint8Array): Uint8Array {
  let at = 0;
  const next = () => { const byte = change[at++]; if (byte === undefined) throw damaged(); return byte; };
  const size = () => { let [value, unit] = [0, 1]; for (;;) { const byte = next(); value += (byte & 127) * unit; unit *= 128; if (byte < 128) return value; } };
  if (size() !== base.length) throw damaged();
  const length = size();
  if (length > largestObject) throw damaged();
  const whole = new Uint8Array(length);
  let done = 0;
  while (at < change.length) {
    const sign = next();
    let part: Uint8Array;
    if (sign & 128) {
      let [from, count] = [0, 0];
      for (let bit = 0; bit < 4; bit++) if (sign & (1 << bit)) from += next() * 256 ** bit;
      for (let bit = 0; bit < 3; bit++) if (sign & (16 << bit)) count += next() * 256 ** bit;
      count ||= 65_536;
      if (from + count > base.length) throw damaged();
      part = base.subarray(from, from + count);
    } else {
      if (!sign || at + sign > change.length) throw damaged();
      part = change.subarray(at, at += sign);
    }
    if (done + part.length > length) throw damaged();
    whole.set(part, done);
    done += part.length;
  }
  if (done !== length) throw damaged();
  return whole;
}

type Packed = { at: number; crc: number; oid: string };
type Change = Packed & { change: Uint8Array };
/** Works out the names of all objects in a pack, and makes the list by which git finds them. Nothing it says about itself is believed. */
export function indexPack(pack: Uint8Array): { name: string; index: Uint8Array; count: number } {
  const view = new DataView(pack.buffer, pack.byteOffset, pack.length);
  const end = pack.length - 20;
  if (end < 12 || view.getUint32(0) !== 0x5041434b || view.getUint32(4) !== 2) throw damaged();
  const sum = pack.subarray(end);
  if (createHash("sha1").update(pack.subarray(0, end)).digest("hex") !== hex(sum)) throw damaged();
  const count = view.getUint32(8);
  const found: Packed[] = [];
  /** What is made from another, by the place or the name of that. */
  const waiting = new Map<number | string, Change[]>();
  const whole: { its: Packed; kind: Kind }[] = [];
  let at = 12;
  for (let left = count; left > 0; left--) {
    const start = at;
    const next = () => { if (at >= end) throw damaged(); return pack[at++] as number; };
    let byte = next();
    const type = (byte >> 4) & 7;
    let [size, unit] = [byte & 15, 16];
    while (byte & 128) { byte = next(); size += (byte & 127) * unit; unit *= 128; }
    let base: number | string | undefined;
    if (type === byPlace) {
      byte = next();
      let back = byte & 127;
      while (byte & 128) { byte = next(); back = (back + 1) * 128 + (byte & 127); }
      base = start - back;
    } else if (type === byName) { if (at + 20 > end) throw damaged(); base = hex(pack.subarray(at, at += 20)); }
    const { content, length } = unpacked(pack.subarray(at, end), size);
    at += length;
    const its: Packed = { at: start, crc: crc32(pack.subarray(start, at)), oid: "" };
    found.push(its);
    const kind = kinds[type];
    if (base !== undefined) { const list = waiting.get(base); const change = Object.assign(its, { change: content }); if (list) list.push(change); else waiting.set(base, [change]); }
    else if (kind) { its.oid = oidOf(kind, content); whole.push({ its, kind }); }
    else throw damaged();
  }
  if (at !== end) throw damaged();

  let done = whole.length;
  for (const { its, kind } of whole) {
    const childrenOf = ({ at: place, oid }: Packed) => { const list = [...(waiting.get(place) ?? []), ...(waiting.get(oid) ?? [])]; waiting.delete(place); waiting.delete(oid); return list; };
    const first = childrenOf(its);
    if (!first.length) continue;
    // Read once more, so that not all of them are held at the same time.
    let skip = its.at;
    while ((pack[skip++] as number) & 128);
    const line = [{ content: unpackedAt(pack, skip, end), left: first }];
    while (line.length) {
      const last = line.at(-1) as (typeof line)[number];
      const child = last.left.pop();
      if (!child) { line.pop(); continue; }
      const content = applied(last.content, child.change);
      child.oid = oidOf(kind, content);
      child.change = new Uint8Array();
      done++;
      const left = childrenOf(child);
      if (left.length) line.push({ content, left });
    }
  }
  if (done !== count) throw damaged();

  found.sort((a, b) => (a.oid < b.oid ? -1 : a.oid > b.oid ? 1 : 0));
  // The same object twice would make the list ambiguous.
  const once = found.filter(({ oid }, place) => found[place - 1]?.oid !== oid);
  const index = new Uint8Array(8 + 1024 + once.length * 28 + 40);
  const list = new DataView(index.buffer);
  list.setUint32(0, 0xff744f63);
  list.setUint32(4, 2);
  const [names, sums, places] = [1032, 1032 + once.length * 20, 1032 + once.length * 24];
  const until = new Array<number>(256).fill(0);
  for (const [place, { oid, crc, at: where }] of once.entries()) {
    index.set(unhex(oid), names + place * 20);
    list.setUint32(sums + place * 4, crc);
    list.setUint32(places + place * 4, where);
    (until[Number.parseInt(oid.slice(0, 2), 16)] as number)++;
  }
  let total = 0;
  for (const [place, some] of until.entries()) list.setUint32(8 + place * 4, total += some);
  index.set(sum, index.length - 40);
  index.set(unhex(createHash("sha1").update(index.subarray(0, -20)).digest("hex")), index.length - 20);
  return { name: hex(sum), index, count: once.length };
}
function unpackedAt(pack: Uint8Array, at: number, end: number): Uint8Array {
  try { return inflateSync(pack.subarray(at, end), { maxOutputLength: largestObject }); } catch { throw damaged(); }
}

/** Packs objects, each as a whole. */
export function makePack(objects: readonly { type: string; bytes: Uint8Array }[]): Uint8Array {
  const number = new Uint8Array(12);
  const view = new DataView(number.buffer);
  view.setUint32(0, 0x5041434b);
  view.setUint32(4, 2);
  view.setUint32(8, objects.length);
  const parts = [number];
  for (const { type, bytes } of objects) {
    const kind = Number(Object.entries(kinds).find(([, name]) => name === type)?.[0]);
    const head: number[] = [];
    let [low, rest] = [(kind << 4) | (bytes.length & 15), Math.floor(bytes.length / 16)];
    while (rest) { head.push(low | 128); low = rest & 127; rest = Math.floor(rest / 128); }
    parts.push(Uint8Array.from([...head, low]), deflateSync(bytes));
  }
  const sum = createHash("sha1");
  for (const part of parts) sum.update(part);
  return joined([...parts, unhex(sum.digest("hex"))]);
}
export function joined(parts: readonly Uint8Array[]): Uint8Array {
  const whole = new Uint8Array(parts.reduce((total, { length }) => total + length, 0));
  let at = 0;
  for (const part of parts) { whole.set(part, at); at += part.length; }
  return whole;
}

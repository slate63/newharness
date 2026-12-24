import { createHash } from "node:crypto";
import type { EngineStat } from "@newharness/protocol/engine";
import { bytesOf, Refusal, textOf } from "./git-files.ts";

/** Seconds, and what is left of them in billionths. */
type Moment = [number, number];
export type IndexEntry = {
  path: string; oid: string; mode: number; stage: number; bytes: number; changed: Moment; modified: Moment; inode: number;
  /** As git keeps them: 0x4000 not looked at, 0x2000 only announced. */
  extended: number; assumed: boolean;
};
export const [isFile, isRunnable, isLink, isRepository] = [0o100644, 0o100755, 0o120000, 0o160000] as const;
export const [notHere, onlyAnnounced] = [0x4000, 0x2000] as const;

const moment = (ms: number): Moment => { const seconds = Math.floor(ms / 1000); return [seconds, Math.round((ms - seconds * 1000) * 1e6)]; };
/** The times come with a precision of under a thousandth of a millisecond. */
const isMoment = ([seconds, rest]: Moment, ms: number) => Math.abs(seconds * 1000 + rest / 1e6 - ms) < 0.001;
const inode32 = (inode: number) => inode % 2 ** 32;
export const entryOf = (path: string, oid: string, mode: number, stat?: EngineStat): IndexEntry => ({
  path, oid, mode, stage: 0, bytes: stat && mode !== isRepository ? stat.bytes % 2 ** 32 : 0, changed: moment(stat?.changedMs ?? 0), modified: moment(stat?.modifiedMs ?? 0), inode: inode32(stat?.inode ?? 0), extended: 0, assumed: false,
});
export const modeOf = ({ kind, executable }: EngineStat): number => (kind === "link" ? isLink : executable ? isRunnable : isFile);
/** Whether the file is surely the one that was noted. `writtenMs`: when the list was written; what changed at that very moment may have changed after it. */
export const isUntouched = (entry: IndexEntry, stat: EngineStat, writtenMs: number): boolean =>
  entry.bytes === stat.bytes % 2 ** 32 && entry.inode === inode32(stat.inode) && isMoment(entry.modified, stat.modifiedMs) && isMoment(entry.changed, stat.changedMs) && stat.modifiedMs < writtenMs - 0.001;

export const byPath = (a: string, b: string): number => {
  if (a === b) return 0;
  // Git orders by bytes. That is another order than JavaScript's only beyond the first plane.
  if (!/[\ud800-\uffff]/.test(a + b)) return a < b ? -1 : 1;
  const [left, right] = [bytesOf(a), bytesOf(b)];
  for (let at = 0; ; at++) if (left[at] !== right[at]) return (left[at] ?? -1) - (right[at] ?? -1);
};

const hexOf = (bytes: Uint8Array): string => Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");
const bytesOfHex = (hex: string): Uint8Array => Uint8Array.from({ length: hex.length / 2 }, (_, at) => Number.parseInt(hex.slice(at * 2, at * 2 + 2), 16));

/** The list of files that git keeps in `.git/index`, versions 2 to 4. */
export function parseIndex(bytes: Uint8Array): IndexEntry[] {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.length);
  const broken = () => new Refusal("unavailable", "Git's list of files (.git/index) cannot be read here.");
  if (bytes.length < 32 || textOf(bytes.subarray(0, 4)) !== "DIRC") throw broken();
  const version = view.getUint32(4);
  if (version < 2 || version > 4) throw broken();
  const entries: IndexEntry[] = [];
  let at = 12;
  let name = new Uint8Array();
  for (let left = view.getUint32(8); left > 0; left--) {
    if (at + 62 > bytes.length) throw broken();
    const begin = at;
    const number = (index: number) => view.getUint32(begin + index * 4);
    const flags = view.getUint16(at + 60);
    const isLong = version > 2 && (flags & 0x4000) !== 0;
    const extended = isLong ? view.getUint16(at + 62) : 0;
    at += isLong ? 64 : 62;
    let kept = 0;
    if (version === 4) {
      // How much of the name before is not in this one, in git's way of writing numbers.
      let byte = bytes[at++] ?? 0, cut = byte & 127;
      while (byte & 128) { byte = bytes[at++] ?? 0; cut = ((cut + 1) << 7) | (byte & 127); }
      kept = name.length - cut;
    }
    const end = bytes.indexOf(0, at);
    if (end < 0 || kept < 0) throw broken();
    const own = bytes.subarray(at, end);
    if (kept) { const whole = new Uint8Array(kept + own.length); whole.set(name.subarray(0, kept)); whole.set(own, kept); name = whole; } else name = own.slice();
    at = version === 4 ? end + 1 : begin + (((end - begin) >> 3) + 1) * 8;
    entries.push({ path: textOf(name), changed: [number(0), number(1)], modified: [number(2), number(3)], inode: number(5), mode: number(6), bytes: number(9), oid: hexOf(bytes.subarray(begin + 40, begin + 60)), stage: (flags >> 12) & 3, assumed: (flags & 0x8000) !== 0, extended });
  }
  // What follows helps git to be quick, unless its name begins with a small letter: then the list is not whole without it.
  while (at + 8 <= bytes.length - 20) {
    if ((bytes[at] ?? 0) >= 97) throw new Refusal("unavailable", "This repository keeps its list of files in a form that the built-in git does not know.");
    at += 8 + view.getUint32(at + 4);
  }
  return entries;
}
export function writeIndex(entries: IndexEntry[]): Uint8Array {
  const sorted = entries.toSorted((a, b) => byPath(a.path, b.path) || a.stage - b.stage).map((entry) => ({ entry, name: bytesOf(entry.path) }));
  const sizeOf = (name: Uint8Array, isLong: boolean) => (((isLong ? 64 : 62) + name.length >> 3) + 1) * 8;
  const whole = new Uint8Array(12 + sorted.reduce((sum, { entry, name }) => sum + sizeOf(name, entry.extended !== 0), 0) + 20);
  const view = new DataView(whole.buffer);
  whole.set(bytesOf("DIRC"));
  view.setUint32(4, sorted.some(({ entry }) => entry.extended) ? 3 : 2);
  view.setUint32(8, sorted.length);
  let at = 12;
  for (const { entry, name } of sorted) {
    const isLong = entry.extended !== 0;
    [...entry.changed, ...entry.modified, 0, entry.inode, entry.mode, 0, 0, entry.bytes].forEach((value, index) => view.setUint32(at + index * 4, value));
    whole.set(bytesOfHex(entry.oid), at + 40);
    view.setUint16(at + 60, (entry.assumed ? 0x8000 : 0) | (isLong ? 0x4000 : 0) | (entry.stage << 12) | Math.min(name.length, 0xfff));
    if (isLong) view.setUint16(at + 62, entry.extended);
    whole.set(name, at + (isLong ? 64 : 62));
    at += sizeOf(name, isLong);
  }
  whole.set(createHash("sha1").update(whole.subarray(0, at)).digest(), at);
  return whole;
}

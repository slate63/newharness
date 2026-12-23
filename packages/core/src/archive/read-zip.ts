import { readSync } from "node:fs";
import { pipeline, Readable } from "node:stream";
import { crc32, createInflateRaw } from "node:zlib";
import { asText, damaged, type Found, longestName, Wrong } from "./found.ts";

const piece = 256 * 1024;
/** The bytes of an opened file from one place to another. */
export function* partsOf(descriptor: number, from: number, length: number): Generator<Buffer> {
  for (let at = from; at < from + length;) {
    const bytes = Buffer.allocUnsafe(Math.min(piece, from + length - at));
    const count = readSync(descriptor, bytes, 0, bytes.length, at);
    if (!count) throw damaged();
    at += count;
    yield bytes.subarray(0, count);
  }
}

const [localEntry, listedEntry, endOfList, endOfLargeList, placeOfLargeEnd] = [0x04034b50, 0x02014b50, 0x06054b50, 0x06064b50, 0x07064b50];
const [no16, no32] = [0xffff, 0xffffffff];
const typeBits = 0o170000;
const kinds: Record<number, Found["kind"]> = { 0: "file", 0o100000: "file", 0o040000: "folder", 0o120000: "link" };

/** Goes by the list at the end of the archive alone, as the usual programs do. What stands before each file could say something else. */
export async function* readZip(descriptor: number, size: number): AsyncGenerator<Found> {
  const read = (at: number, length: number): Buffer => {
    if (at < 0 || at + length > size) throw damaged();
    return length ? Buffer.concat([...partsOf(descriptor, at, length)]) : Buffer.alloc(0);
  };
  const large = (bytes: Buffer, at: number): number => {
    const value = bytes.readBigUInt64LE(at);
    if (value > BigInt(Number.MAX_SAFE_INTEGER)) throw damaged();
    return Number(value);
  };

  const tail = read(Math.max(0, size - 22 - no16), Math.min(size, 22 + no16));
  let end = tail.length - 22;
  // A note may follow, whose length tells the true end from bytes that only look like one.
  while (end >= 0 && !(tail.readUInt32LE(end) === endOfList && end + 22 + tail.readUInt16LE(end + 20) === tail.length)) end--;
  if (end < 0) throw damaged();
  let [count, length, start] = [tail.readUInt16LE(end + 10), tail.readUInt32LE(end + 12), tail.readUInt32LE(end + 16)];
  const endAt = size - tail.length + end;
  if ((count === no16 || length === no32 || start === no32) && endAt >= 20) {
    const place = read(endAt - 20, 20);
    if (place.readUInt32LE(0) === placeOfLargeEnd) {
      const record = read(large(place, 8), 56);
      if (record.readUInt32LE(0) !== endOfLargeList) throw damaged();
      [count, length, start] = [large(record, 32), large(record, 40), large(record, 48)];
    }
  }

  let seen = 0;
  let at = start;
  for (; at < start + length; seen++) {
    const entry = read(at, 46);
    if (entry.readUInt32LE(0) !== listedEntry) throw damaged();
    const [flags, method, crc] = [entry.readUInt16LE(8), entry.readUInt16LE(10), entry.readUInt32LE(16)];
    const [nameLength, extraLength, noteLength] = [entry.readUInt16LE(28), entry.readUInt16LE(30), entry.readUInt16LE(32)];
    const rest = read(at + 46, nameLength + extraLength);
    at += 46 + nameLength + extraLength + noteLength;
    const name = asText(rest.subarray(0, nameLength)).replaceAll("\\", "/");
    let [packed, bytes, place] = [entry.readUInt32LE(20), entry.readUInt32LE(24), entry.readUInt32LE(42)];
    // Numbers too large for their field stand behind the name, in this order.
    for (let extra = nameLength; extra + 4 <= rest.length;) {
      const to = extra + 4 + rest.readUInt16LE(extra + 2);
      if (rest.readUInt16LE(extra) === 1) {
        let next = extra + 4;
        const take = (said: number): number => { if (said !== no32) return said; if (next + 8 > Math.min(to, rest.length)) throw damaged(); next += 8; return large(rest, next - 8); };
        bytes = take(bytes); packed = take(packed); place = take(place);
      }
      extra = to;
    }
    // Encrypted, whichever way, or with a list that is.
    if (flags & 0x2041) throw new Wrong("password");
    // Only Unix systems and macOS say what kind of thing it is.
    const mode = [3, 19].includes(entry[5] as number) ? entry.readUInt32LE(38) >>> 16 : 0;
    const kind = name.endsWith("/") ? "folder" : (kinds[mode & typeBits] ?? "other");

    const content = async function* (): AsyncGenerator<Buffer> {
      if (method !== 0 && method !== 8) throw new Wrong("method");
      const local = read(place, 30);
      if (local.readUInt32LE(0) !== localEntry) throw damaged();
      const first = place + 30 + local.readUInt16LE(26) + local.readUInt16LE(28);
      if (first + packed > size) throw damaged();
      let parts: Iterable<Buffer> | AsyncIterable<Buffer> = partsOf(descriptor, first, packed);
      if (method === 8) {
        const inflate = createInflateRaw({ chunkSize: piece });
        // Its failure reaches whoever reads it.
        pipeline(Readable.from(parts), inflate, () => {});
        parts = inflate as AsyncIterable<Buffer>;
      }
      let [left, sum] = [bytes, 0];
      for await (const part of parts) {
        if (part.length > left) throw damaged();
        left -= part.length;
        sum = crc32(part, sum);
        yield part;
      }
      if (left || sum !== crc) throw damaged();
    };
    let target: string | undefined;
    if (kind === "link" && bytes <= longestName) {
      const pieces: Buffer[] = [];
      for await (const part of content()) pieces.push(part);
      target = asText(Buffer.concat(pieces));
    }
    yield { name, kind, executable: (mode & 0o100) !== 0, ...(target === undefined ? {} : { target }), content };
  }
  // Old programs count only to 65,535 and begin again.
  if (at !== start + length || (seen !== count && seen % 65_536 !== count)) throw damaged();
}

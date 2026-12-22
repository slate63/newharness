/** Packs files into a zip without compressing them, so a picked folder can be sent as one upload. */

export type ZipEntry = { path: string; bytes: Uint8Array };

const table = Uint32Array.from({ length: 256 }, (_unused, index) => {
  let value = index;
  for (let bit = 0; bit < 8; bit++) value = value & 1 ? (value >>> 1) ^ 0xedb88320 : value >>> 1;
  return value;
});

export function crc32(bytes: Uint8Array): number {
  let value = 0xffffffff;
  for (const byte of bytes) value = (value >>> 8) ^ (table[(value ^ byte) & 0xff] ?? 0);
  return (value ^ 0xffffffff) >>> 0;
}

const version = 20;
const utf8Names = 0x0800;
/** 1 January 1980, the earliest date the format can hold; real dates would only leak when files were made. */
const noDate = 0x0021;

/** Writes little-endian fields of two or four bytes, given as [size, value]. */
function fields(...list: [2 | 4, number][]): Uint8Array<ArrayBuffer> {
  const bytes = new Uint8Array(list.reduce((sum, [size]) => sum + size, 0));
  const view = new DataView(bytes.buffer);
  let at = 0;
  for (const [size, value] of list) {
    if (size === 2) view.setUint16(at, value, true);
    else view.setUint32(at, value, true);
    at += size;
  }
  return bytes;
}

export function packZip(entries: ZipEntry[]): Uint8Array<ArrayBuffer> {
  const parts: Uint8Array[] = [];
  const directory: Uint8Array[] = [];
  let offset = 0;
  for (const { path, bytes } of entries) {
    const name = new TextEncoder().encode(path);
    // Shared by both headers: flags, no compression, time, date, checksum, size twice, name length, no extra field.
    const facts: [2 | 4, number][] = [[2, version], [2, utf8Names], [2, 0], [2, 0], [2, noDate], [4, crc32(bytes)], [4, bytes.length], [4, bytes.length], [2, name.length], [2, 0]];
    const header = fields([4, 0x04034b50], ...facts);
    parts.push(header, name, bytes);
    directory.push(fields([4, 0x02014b50], [2, version], ...facts, [2, 0], [2, 0], [2, 0], [4, 0], [4, offset]), name);
    offset += header.length + name.length + bytes.length;
  }
  const directorySize = directory.reduce((sum, part) => sum + part.length, 0);
  const end = fields([4, 0x06054b50], [2, 0], [2, 0], [2, entries.length], [2, entries.length], [4, directorySize], [4, offset], [2, 0]);
  const whole = new Uint8Array(offset + directorySize + end.length);
  let at = 0;
  for (const part of [...parts, ...directory, end]) {
    whole.set(part, at);
    at += part.length;
  }
  return whole;
}

/** A project keeps its history, and leaves out what its own tools can fetch or build again. */
export const belongsInWorkspace = (path: string): boolean => !/(^|\/)(__MACOSX|\.DS_Store|Thumbs\.db|node_modules|__pycache__|\.venv)(\/|$)/.test(path);
/** What the format, and a browser's memory, can hold. */
export const mostZipFiles = 65_000;
export const mostZipBytes = 1_000_000_000;

/** Files that belong to an editor, a system or version control, not to a skill. */
export const belongsInSkill = (path: string): boolean => !/(^|\/)(__MACOSX|\.git|\.DS_Store|Thumbs\.db|node_modules|__pycache__)(\/|$)/.test(path);

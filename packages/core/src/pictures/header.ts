import type { FileHandle } from "node:fs/promises";
import type { Picture } from "@newharness/protocol";

/** As much of a file as is looked at. What a picture says of its size stands there. */
export const headBytes = 256 * 1024;
type Size = { width: number; height: number; moving?: boolean };

/**
 * What the first bytes of a file say of the picture in it: its kind, its size as it is shown, and whether it moves. Undefined for anything that is
 * no picture, whatever its name says. The bytes may come from anyone: nothing is decoded, and what lies behind their end counts as 0.
 */
export function pictureOf(start: Uint8Array): Picture | undefined {
  const bytes = Buffer.from(start.buffer, start.byteOffset, Math.min(start.length, headBytes));
  const kind = kindOf(bytes);
  const size = kind && readers[kind](bytes);
  return size && size.width > 0 && size.height > 0 ? { mediaType: kind, width: size.width, height: size.height, moving: size.moving ?? false } : undefined;
}

/** The same for an opened file, with the bytes it was read from. A file that cannot be a picture is not read further than its first bytes. `size` spares the question whether there is more. */
export async function pictureIn(file: FileHandle, size = Number.POSITIVE_INFINITY): Promise<{ start: Buffer; picture: Picture | undefined }> {
  let start = await fill(file, Buffer.alloc(0), Math.min(firstBytes, size));
  // The large buffer is only for pictures: a folder can hold thousands of other files.
  if (start.length === firstBytes && kindOf(start)) start = await fill(file, start, Math.min(headBytes, size));
  return { start, picture: pictureOf(start) };
}
/** Reads on until there are `wanted` bytes or the file ends. */
async function fill(file: FileHandle, begun: Buffer, wanted: number): Promise<Buffer> {
  if (begun.length >= wanted) return begun;
  const bytes = Buffer.alloc(wanted);
  let length = begun.copy(bytes);
  while (length < wanted) {
    const { bytesRead } = await file.read(bytes, length, wanted - length, length);
    if (!bytesRead) break;
    length += bytesRead;
  }
  return bytes.subarray(0, length);
}

const readers = { "image/png": png, "image/jpeg": jpeg, "image/gif": gif, "image/webp": webp, "image/avif": avif, "image/bmp": bmp, "image/svg+xml": svg };
/** These decide the kind. Only so much space may stand before a drawing. */
const firstBytes = 4096;
function kindOf(bytes: Buffer): keyof typeof readers | undefined {
  const says = (text: string, at = 0) => textAt(bytes, at, text.length) === text;
  if (says("\x89PNG\r\n\x1a\n")) return "image/png";
  if (says("\xff\xd8\xff")) return "image/jpeg";
  if (says("GIF87a") || says("GIF89a")) return "image/gif";
  if (says("RIFF") && says("WEBP", 8)) return "image/webp";
  if (says("ftyp", 4)) return "image/avif";
  if (says("BM")) return "image/bmp";
  return /^(?:\xef\xbb\xbf)?[ \t\r\n]*</.test(textAt(bytes, 0, firstBytes)) ? "image/svg+xml" : undefined;
}

const textAt = (bytes: Buffer, at: number, length: number): string => bytes.toString("latin1", at, at + length);
const byteAt = (bytes: Buffer, at: number): number => bytes[at] ?? 0;
const big = (bytes: Buffer, at: number, length: number): number => { let value = 0; for (let index = 0; index < length; index++) value = value * 256 + byteAt(bytes, at + index); return value; };
const little = (bytes: Buffer, at: number, length: number): number => { let value = 0; for (let index = length - 1; index >= 0; index--) value = value * 256 + byteAt(bytes, at + index); return value; };

function png(bytes: Buffer): Size | undefined {
  if (textAt(bytes, 12, 4) !== "IHDR") return undefined;
  const size = { width: big(bytes, 16, 4), height: big(bytes, 20, 4) };
  // How many frames there are is said before the first of them.
  for (let at = 8; at < bytes.length; at += 12 + big(bytes, at, 4)) {
    const type = textAt(bytes, at + 4, 4);
    if (type === "acTL") return { ...size, moving: big(bytes, at + 8, 4) > 1 };
    if (type === "IDAT") break;
  }
  return size;
}

function jpeg(bytes: Buffer): Size | undefined {
  let onItsSide = false;
  for (let at = 2; at < bytes.length;) {
    if (bytes[at] !== 0xff) return undefined;
    const marker = byteAt(bytes, at + 1);
    // Any number of these may fill the space before a marker.
    if (marker === 0xff) { at++; continue; }
    const length = big(bytes, at + 2, 2);
    // The picture itself begins, or this is no length.
    if (marker === 0xda || marker === 0xd9 || length < 2) return undefined;
    if (marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker)) {
      const [height, width] = [big(bytes, at + 5, 2), big(bytes, at + 7, 2)];
      return onItsSide ? { width: height, height: width } : { width, height };
    }
    if (marker === 0xe1 && textAt(bytes, at + 4, 6) === "Exif\0\0") onItsSide = orientation(bytes.subarray(at + 10, at + 2 + length)) >= 5;
    at += 2 + length;
  }
  return undefined;
}
/** How the camera was held, from 1 to 8. From 5 on, width and height change places. */
function orientation(tiff: Buffer): number {
  const read = textAt(tiff, 0, 2) === "II" ? little : big;
  const list = read(tiff, 4, 4);
  const entries = read(tiff, list, 2);
  for (let index = 0, at = list + 2; index < entries && at < tiff.length; index++, at += 12) {
    if (read(tiff, at, 2) === 0x0112) { const value = read(tiff, at + 8, 2); return value <= 8 ? value : 1; }
  }
  return 1;
}

function gif(bytes: Buffer): Size {
  const size = { width: little(bytes, 6, 2), height: little(bytes, 8, 2) };
  const table = (flags: number) => (flags & 0x80 ? 3 * 2 ** ((flags & 7) + 1) : 0);
  /** Behind a row of pieces, each with its length before it. */
  const behind = (at: number) => { while (byteAt(bytes, at)) at += 1 + byteAt(bytes, at); return at + 1; };
  let frames = 0;
  let repeats = false;
  for (let at = 13 + table(byteAt(bytes, 10)); at < bytes.length;) {
    const kind = bytes[at];
    if (kind === 0x2c) {
      if (++frames > 1) return { ...size, moving: true };
      at = behind(at + 11 + table(byteAt(bytes, at + 9)));
    } else if (kind === 0x21) {
      if (bytes[at + 1] === 0xff && ["NETSCAPE2.0", "ANIMEXTS1.0"].includes(textAt(bytes, at + 3, 11))) repeats = true;
      at = behind(at + 2);
    } else return size;
  }
  // The second frame lies further on. One that repeats has more than one.
  return { ...size, moving: repeats };
}

function webp(bytes: Buffer): Size | undefined {
  switch (textAt(bytes, 12, 4)) {
    case "VP8 ": return big(bytes, 23, 3) === 0x9d012a ? { width: little(bytes, 26, 2) & 0x3fff, height: little(bytes, 28, 2) & 0x3fff } : undefined;
    case "VP8L": { const sides = little(bytes, 21, 4); return bytes[20] === 0x2f && bytes.length > 24 ? { width: (sides & 0x3fff) + 1, height: ((sides >>> 14) & 0x3fff) + 1 } : undefined; }
    case "VP8X": return bytes.length > 29 ? { width: little(bytes, 24, 3) + 1, height: little(bytes, 27, 3) + 1, moving: (byteAt(bytes, 20) & 2) !== 0 } : undefined;
    default: return undefined;
  }
}

function bmp(bytes: Buffer): Size | undefined {
  const header = little(bytes, 14, 4);
  // A text can begin with these letters too.
  if (header === 12) return little(bytes, 22, 2) === 1 ? { width: little(bytes, 18, 2), height: little(bytes, 20, 2) } : undefined;
  if (![40, 52, 56, 64, 108, 124].includes(header) || little(bytes, 26, 2) !== 1) return undefined;
  // Below 0 when its lines are kept from top to bottom.
  return { width: little(bytes, 18, 4) | 0, height: Math.abs(little(bytes, 22, 4) | 0) };
}

type Box = { type: string; from: number; to: number };
function boxesIn(bytes: Buffer, from: number, to: number): Box[] {
  const boxes: Box[] = [];
  for (let at = from; at + 8 <= to;) {
    const said = big(bytes, at, 4);
    const header = said === 1 ? 16 : 8;
    const length = said === 0 ? to - at : said === 1 ? big(bytes, at + 8, 8) : said;
    if (length < header) break;
    boxes.push({ type: textAt(bytes, at + 4, 4), from: at + header, to: Math.min(at + length, to) });
    at += length;
  }
  return boxes;
}
function avif(bytes: Buffer): Size | undefined {
  const top = boxesIn(bytes, 0, bytes.length);
  const [first] = top;
  if (first?.type !== "ftyp") return undefined;
  const brands = new Set([textAt(bytes, first.from, 4)]);
  for (let at = first.from + 8; at < first.to; at += 4) brands.add(textAt(bytes, at, 4));
  if (!brands.has("avif") && !brands.has("avis")) return undefined;
  const within = (box: Box | undefined, type: string, skip = 0) => box && boxesIn(bytes, box.from + skip, box.to).find((inner) => inner.type === type);
  const meta = top.find((box) => box.type === "meta");
  const kept = within(meta, "iprp", 4);
  const list = within(kept, "ipco");
  if (!list) return undefined;
  const properties = boxesIn(bytes, list.from, list.to);
  // One file can hold several pictures, such as a small one beforehand. The main one says which of these are its own.
  const main = within(meta, "pitm", 4);
  const uses = within(kept, "ipma");
  const own = main && uses ? usedBy(bytes, uses, big(bytes, main.from + 4, byteAt(bytes, main.from) ? 4 : 2)).flatMap((index) => properties[index - 1] ?? []) : [];
  const size = own.find((box) => box.type === "ispe") ?? properties.find((box) => box.type === "ispe");
  if (!size) return undefined;
  const [width, height] = [big(bytes, size.from + 4, 4), big(bytes, size.from + 8, 4)];
  const turned = own.find((box) => box.type === "irot");
  const moving = brands.has("avis");
  return turned && byteAt(bytes, turned.from) & 1 ? { width: height, height: width, moving } : { width, height, moving };
}
/** The numbers of the properties of one picture, from 1. */
function usedBy(bytes: Buffer, { from, to }: Box, picture: number): number[] {
  const idLength = byteAt(bytes, from) ? 4 : 2;
  const wide = (byteAt(bytes, from + 3) & 1) !== 0;
  const each = wide ? 2 : 1;
  for (let at = from + 8; at < to;) {
    const count = byteAt(bytes, at + idLength);
    const first = at + idLength + 1;
    if (big(bytes, at, idLength) === picture) return Array.from({ length: count }, (_, index) => big(bytes, first + index * each, each) & (wide ? 0x7fff : 0x7f));
    at = first + count * each;
  }
  return [];
}

/** Longer sides say nothing about a drawing, which has no points of its own. */
const longestSide = 1_000_000;
const units: Record<string, number> = { "": 1, px: 1, pt: 4 / 3, pc: 16, in: 96, cm: 96 / 2.54, mm: 96 / 25.4, q: 96 / 101.6, em: 16, rem: 16, ex: 8 };
function svg(bytes: Buffer): Size | undefined {
  const text = bytes.toString("utf8").replace(/^\uFEFF/, "");
  const tag = rootTag(text);
  const attributes = tag === undefined ? undefined : attributesAt(text, tag);
  if (!attributes) return undefined;
  const side = (name: string) => {
    const [, number = "", unit = ""] = /^\+?([\d.]{1,20}(?:e[+-]?\d{1,3})?)([a-z]*)$/i.exec((attributes.get(name) ?? "").trim().slice(0, 40)) ?? [];
    return usable(Number(number || Number.NaN) * (units[unit.toLowerCase()] ?? Number.NaN));
  };
  const [, , boxWidth, boxHeight] = (attributes.get("viewBox") ?? "").slice(0, 200).trim().split(/[\s,]+/).map((part) => usable(Number(part)));
  const ratio = boxWidth && boxHeight ? boxWidth / boxHeight : undefined;
  const [width, height] = [side("width"), side("height")];
  const [wide, high] = width && height ? [width, height] : width ? [width, ratio ? width / ratio : 150] : height ? [ratio ? height * ratio : 300, height] : ratio ? [boxWidth, boxHeight] : [300, 150];
  const whole = (value = 0) => Math.min(longestSide, Math.max(1, Math.round(value)));
  return { width: whole(wide), height: whole(high) };
}
const usable = (value: number): number | undefined => (Number.isFinite(value) && value > 0 ? value : undefined);
const isSpace = (sign: string | undefined): boolean => sign === " " || sign === "\n" || sign === "\t" || sign === "\r";

/** Where the attributes of the outermost tag begin, when that is a drawing and not a page with one in it. */
function rootTag(text: string): number | undefined {
  /** Behind the next `end`, or behind everything. */
  const behind = (end: string, from: number) => { const found = text.indexOf(end, from); return found < 0 ? text.length : found + end.length; };
  for (let at = 0; ;) {
    while (isSpace(text[at])) at++;
    if (text.startsWith("<?", at)) at = behind("?>", at);
    else if (text.startsWith("<!--", at)) at = behind("-->", at + 4);
    else if (text.startsWith("<!DOCTYPE", at)) {
      at += 9;
      while (isSpace(text[at])) at++;
      if (!text.startsWith("svg", at)) return undefined;
      // It can hold rules of its own in [ ], and quoted text with any sign.
      for (let inside = false; at < text.length; at++) {
        const sign = text[at];
        if (sign === '"' || sign === "'") at = behind(sign, at + 1) - 1;
        else if (sign === "[") inside = true;
        else if (sign === "]") inside = false;
        else if (sign === ">" && !inside) { at++; break; }
      }
    } else return text.startsWith("<svg", at) && (isSpace(text[at + 4]) || text[at + 4] === ">" || text[at + 4] === "/") ? at + 4 : undefined;
  }
}
/** Undefined when the tag is not whole or not written as it must be. */
function attributesAt(text: string, from: number): Map<string, string> | undefined {
  const found = new Map<string, string>();
  for (let at = from; at < text.length;) {
    if (isSpace(text[at])) { at++; continue; }
    if (text[at] === ">" || text.startsWith("/>", at)) return found;
    const equals = text.indexOf("=", at);
    if (equals < 0) return undefined;
    const name = text.slice(at, equals).trimEnd();
    if (!/^[^\s"'<>/=]{1,200}$/.test(name)) return undefined;
    at = equals + 1;
    while (isSpace(text[at])) at++;
    const quote = text[at];
    const end = quote === '"' || quote === "'" ? text.indexOf(quote, at + 1) : -1;
    if (end < 0) return undefined;
    if (!found.has(name)) found.set(name, text.slice(at + 1, end));
    at = end + 1;
  }
  return undefined;
}

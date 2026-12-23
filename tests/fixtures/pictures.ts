/** Small pictures made on the spot: headers as the formats want them, and as little behind them as a test needs. */
import { crc32, deflateSync } from "node:zlib";

const be32 = (...values: number[]) => { const bytes = Buffer.alloc(4 * values.length); values.forEach((value, index) => bytes.writeUInt32BE(value, 4 * index)); return bytes; };
const be16 = (...values: number[]) => { const bytes = Buffer.alloc(2 * values.length); values.forEach((value, index) => bytes.writeUInt16BE(value, 2 * index)); return bytes; };
const le16 = (...values: number[]) => { const bytes = Buffer.alloc(2 * values.length); values.forEach((value, index) => bytes.writeUInt16LE(value, 2 * index)); return bytes; };
const le24 = (value: number) => { const bytes = Buffer.alloc(3); bytes.writeUIntLE(value, 0, 3); return bytes; };
const le32 = (...values: number[]) => { const bytes = Buffer.alloc(4 * values.length); values.forEach((value, index) => bytes.writeUInt32LE(value, 4 * index)); return bytes; };

const chunk = (type: string, ...data: Buffer[]) => { const body = Buffer.concat(data); return Buffer.concat([be32(body.length), Buffer.from(type), body, be32(0)]); };
export const png = (width: number, height: number, { frames }: { frames?: number } = {}): Buffer => Buffer.concat([
  Buffer.from("\x89PNG\r\n\x1a\n", "latin1"), chunk("IHDR", be32(width, height), Buffer.from([8, 6, 0, 0, 0])), ...(frames === undefined ? [] : [chunk("acTL", be32(frames, 0))]), chunk("IDAT"), chunk("IEND"),
]);

/** What a camera notes in a JPEG: how it was held, in either order of bytes, and `words`, such as where that was. */
function cameraNotes(orientation: number, little = false, words = ""): Buffer {
  const [two, four] = little ? [le16, le32] : [be16, be32];
  const tiff = Buffer.concat([Buffer.from(little ? "II" : "MM"), two(42), four(8), two(1), two(0x0112, 3), four(1), two(orientation, 0), four(0), Buffer.from(words)]);
  const exif = Buffer.concat([Buffer.from("Exif\0\0"), tiff]);
  return Buffer.concat([Buffer.from([0xff, 0xe1]), be16(exif.length + 2), exif]);
}
/** The same photo with a camera's notes in it. */
export const withNotes = (photo: Buffer, orientation: number, words: string): Buffer => Buffer.concat([photo.subarray(0, 2), cameraNotes(orientation, false, words), photo.subarray(2)]);

/** What a photo of a phone with the place in it notes: the maker, how it was held, latitude and longitude, and the place once more as text for other programs. */
export const place = { maker: "Heronphone", city: "Little Heronsby", latitude: be32(52, 1, 13, 1, 4711, 100), longitude: be32(21, 1, 0, 1, 3607, 100) } as const;
export function withPlace(photo: Buffer, orientation: number): Buffer {
  const maker = Buffer.from(`${place.maker}\0`);
  const entry = (tag: number, type: number, count: number, value: Buffer) => Buffer.concat([be16(tag, type), be32(count), value]);
  // Each list is its length, its entries and the address of the next. What does not fit into an entry lies behind both lists.
  const [first, second] = [8, 8 + 2 + 3 * 12 + 4];
  const behind = second + 2 + 4 * 12 + 4;
  const tiff = Buffer.concat([
    Buffer.from("MM"), be16(42), be32(first),
    be16(3), entry(0x010f, 2, maker.length, be32(behind + 48)), entry(0x0112, 3, 1, be16(orientation, 0)), entry(0x8825, 4, 1, be32(second)), be32(0),
    be16(4), entry(1, 2, 2, Buffer.from("N\0\0\0")), entry(2, 5, 3, be32(behind)), entry(3, 2, 2, Buffer.from("E\0\0\0")), entry(4, 5, 3, be32(behind + 24)), be32(0),
    place.latitude, place.longitude, maker,
  ]);
  const part = (...data: Buffer[]) => { const body = Buffer.concat(data); return Buffer.concat([Buffer.from([0xff, 0xe1]), be16(body.length + 2), body]); };
  const text = `<x:xmpmeta xmlns:x="adobe:ns:meta/"><rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#"><rdf:Description xmlns:photoshop="http://ns.adobe.com/photoshop/1.0/" photoshop:City="${place.city}"/></rdf:RDF></x:xmpmeta>`;
  return Buffer.concat([photo.subarray(0, 2), part(Buffer.from("Exif\0\0"), tiff), part(Buffer.from("http://ns.adobe.com/xap/1.0/\0"), Buffer.from(text)), photo.subarray(2)]);
}

export function jpeg(width: number, height: number, { orientation, little = false }: { orientation?: number; little?: boolean } = {}): Buffer {
  return Buffer.concat([
    Buffer.from([0xff, 0xd8]), ...(orientation === undefined ? [] : [cameraNotes(orientation, little)]),
    Buffer.from([0xff, 0xc0]), be16(11), Buffer.from([8]), be16(height, width), Buffer.from([1, 1, 0x11, 0]), Buffer.from([0xff, 0xda, 0, 2, 0xff, 0xd9]),
  ]);
}

export function gif(width: number, height: number, { frames = 1, loops = false, frameBytes = 1 }: { frames?: number; loops?: boolean; frameBytes?: number } = {}): Buffer {
  const pieces = Array.from({ length: Math.ceil(frameBytes / 255) }, () => Buffer.concat([Buffer.from([255]), Buffer.alloc(255, 0x2c)]));
  const frame = Buffer.concat([Buffer.from([0x21, 0xf9, 4, 0, 0, 0, 0, 0, 0x2c]), le16(0, 0, width, height), Buffer.from([0x80, 1, 2, 3, 4, 5, 6, 2]), ...pieces, Buffer.from([0])]);
  return Buffer.concat([
    Buffer.from("GIF89a"), le16(width, height), Buffer.from([0x80, 0, 0, 0, 0, 0, 255, 255, 255]), ...(loops ? [Buffer.from([0x21, 0xff, 11]), Buffer.from("NETSCAPE2.0"), Buffer.from([3, 1, 0, 0, 0])] : []),
    ...Array.from({ length: frames }, () => frame), Buffer.from([0x3b]),
  ]);
}

export function webp(width: number, height: number, kind: "lossy" | "lossless" | "extended" | "moving"): Buffer {
  const riff = (type: string, data: Buffer) => Buffer.concat([Buffer.from("RIFF"), le32(12 + data.length), Buffer.from("WEBP"), Buffer.from(type), le32(data.length), data]);
  if (kind === "lossy") return riff("VP8 ", Buffer.concat([Buffer.from([0x10, 0, 0, 0x9d, 0x01, 0x2a]), le16(width, height)]));
  if (kind === "lossless") return riff("VP8L", Buffer.concat([Buffer.from([0x2f]), le32((width - 1) | ((height - 1) << 14))]));
  return riff("VP8X", Buffer.concat([Buffer.from([kind === "moving" ? 2 : 0, 0, 0, 0]), le24(width - 1), le24(height - 1)]));
}

export const bmp = (width: number, height: number): Buffer => Buffer.concat([Buffer.from("BM"), le32(54, 0, 54, 40, width, height), le16(1, 24), le32(0, 0, 0, 0, 0, 0)]);

export const box = (type: string, ...data: Buffer[]): Buffer => { const body = Buffer.concat(data); return Buffer.concat([be32(body.length + 8), Buffer.from(type), body]); };
/** `turns`: quarter turns that the file asks for. `thumbnail`: the size of another picture in it, which comes first. */
export function avif(width: number, height: number, { moving = false, turns = 0, thumbnail, brand = moving ? "avis" : "avif" }: { moving?: boolean; turns?: number; thumbnail?: [number, number]; brand?: string } = {}): Buffer {
  const size = (sides: [number, number]) => box("ispe", be32(0, ...sides));
  const sizes = [...(thumbnail ? [size(thumbnail)] : []), size([width, height])];
  const uses = [...(thumbnail ? [Buffer.concat([be16(2), Buffer.from([1, 1])])] : []), Buffer.concat([be16(1), Buffer.from([2, sizes.length, 0x80 | (sizes.length + 1)])])];
  return Buffer.concat([
    box("ftyp", Buffer.from(brand), be32(0), Buffer.from(`mif1${brand}`)),
    box("meta", be32(0), box("pitm", be32(0), be16(1)), box("iprp", box("ipco", ...sizes, box("irot", Buffer.from([turns]))), box("ipma", be32(0, uses.length), ...uses))),
  ]);
}

export const svg = (attributes: string, inside = ""): Buffer => Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" ${attributes}>${inside}</svg>`);

/** A PNG that a browser can draw: a light field with a dark frame and a band of colour across it. */
export function drawnPng(width: number, height: number, colour: [number, number, number] = [37, 125, 224]): Buffer {
  const rows = Buffer.alloc(height * (1 + 3 * width), 250);
  for (let y = 0; y < height; y++) {
    const row = y * (1 + 3 * width);
    rows[row] = 0;
    for (let x = 0; x < width; x++) {
      const edge = Math.min(x, y, width - 1 - x, height - 1 - y) < Math.min(width, height) / 40;
      if (edge) rows.fill(40, row + 1 + 3 * x, row + 4 + 3 * x);
      else if (Math.abs(y / height - 1 + x / width) < 0.12) rows.set(colour, row + 1 + 3 * x);
    }
  }
  const part = (type: string, data: Buffer) => { const body = Buffer.concat([Buffer.from(type), data]); return Buffer.concat([be32(data.length), body, be32(crc32(body))]); };
  return Buffer.concat([Buffer.from("\x89PNG\r\n\x1a\n", "latin1"), part("IHDR", Buffer.concat([be32(width, height), Buffer.from([8, 2, 0, 0, 0])])), part("IDAT", deflateSync(rows)), part("IEND", Buffer.alloc(0))]);
}

/** A GIF that a browser can draw: one plain frame after another, each a tenth of a second, over and over. */
export function drawnGif(width: number, height: number, colours: [number, number, number][]): Buffer {
  const frames = colours.map((_, colour) => {
    // Forgetting what was seen after every second point keeps all codes three bits long.
    const codes: number[] = [];
    for (let point = 0; point < width * height; point++) { if (point % 2 === 0) codes.push(4); codes.push(colour); }
    codes.push(5);
    const data = Buffer.alloc(Math.ceil((3 * codes.length) / 8));
    codes.forEach((code, index) => { for (let bit = 0; bit < 3; bit++) if (code & (1 << bit)) { const at = 3 * index + bit; data[at >> 3] = (data[at >> 3] ?? 0) | (1 << (at & 7)); } });
    const pieces: Buffer[] = [];
    for (let at = 0; at < data.length; at += 255) { const piece = data.subarray(at, at + 255); pieces.push(Buffer.from([piece.length]), piece); }
    return Buffer.concat([Buffer.from([0x21, 0xf9, 4, 4, 10, 0, 0, 0, 0x2c]), le16(0, 0, width, height), Buffer.from([0, 2]), ...pieces, Buffer.from([0])]);
  });
  const table = Buffer.from([0, 1, 2, 3].flatMap((index) => colours[index] ?? [0, 0, 0]));
  return Buffer.concat([Buffer.from("GIF89a"), le16(width, height), Buffer.from([0x81, 0, 0]), table, Buffer.from([0x21, 0xff, 11]), Buffer.from("NETSCAPE2.0"), Buffer.from([3, 1, 0, 0, 0]), ...frames, Buffer.from([0x3b])]);
}

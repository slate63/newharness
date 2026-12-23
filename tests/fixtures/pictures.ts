/** Small pictures made on the spot: headers as the formats want them, and as little behind them as a test needs. */

const be32 = (...values: number[]) => { const bytes = Buffer.alloc(4 * values.length); values.forEach((value, index) => bytes.writeUInt32BE(value, 4 * index)); return bytes; };
const be16 = (...values: number[]) => { const bytes = Buffer.alloc(2 * values.length); values.forEach((value, index) => bytes.writeUInt16BE(value, 2 * index)); return bytes; };
const le16 = (...values: number[]) => { const bytes = Buffer.alloc(2 * values.length); values.forEach((value, index) => bytes.writeUInt16LE(value, 2 * index)); return bytes; };
const le24 = (value: number) => { const bytes = Buffer.alloc(3); bytes.writeUIntLE(value, 0, 3); return bytes; };
const le32 = (...values: number[]) => { const bytes = Buffer.alloc(4 * values.length); values.forEach((value, index) => bytes.writeUInt32LE(value, 4 * index)); return bytes; };

const chunk = (type: string, ...data: Buffer[]) => { const body = Buffer.concat(data); return Buffer.concat([be32(body.length), Buffer.from(type), body, be32(0)]); };
export const png = (width: number, height: number, { frames }: { frames?: number } = {}): Buffer => Buffer.concat([
  Buffer.from("\x89PNG\r\n\x1a\n", "latin1"), chunk("IHDR", be32(width, height), Buffer.from([8, 6, 0, 0, 0])), ...(frames === undefined ? [] : [chunk("acTL", be32(frames, 0))]), chunk("IDAT"), chunk("IEND"),
]);

/** `orientation`: as a camera notes how it was held, in either order of bytes. */
export function jpeg(width: number, height: number, { orientation, little = false }: { orientation?: number; little?: boolean } = {}): Buffer {
  const [two, four] = little ? [le16, le32] : [be16, be32];
  const tiff = Buffer.concat([Buffer.from(little ? "II" : "MM"), two(42), four(8), two(1), two(0x0112, 3), four(1), two(orientation ?? 1, 0), four(0)]);
  const exif = Buffer.concat([Buffer.from("Exif\0\0"), tiff]);
  return Buffer.concat([
    Buffer.from([0xff, 0xd8]), ...(orientation === undefined ? [] : [Buffer.from([0xff, 0xe1]), be16(exif.length + 2), exif]),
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

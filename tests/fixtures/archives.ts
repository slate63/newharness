import { crc32, deflateRawSync } from "node:zlib";

/** Archives made byte by byte, so that they can say what no honest program would write. */
export type TarEntry = { name: string | Buffer; type?: string; content?: Buffer | string; link?: string; mode?: number; /** In place of the length of the content. */ size?: number };

const field = (value: number, length: number) => `${value.toString(8).padStart(length - 1, "0")}\0`;
export function tarHeader({ name, type = "0", content = "", link = "", mode = 0o644, size = Buffer.byteLength(content) }: TarEntry): Buffer {
  const header = Buffer.alloc(512);
  Buffer.from(name).copy(header, 0, 0, 100);
  header.write(field(mode, 8) + field(0, 8) + field(0, 8), 100, "latin1");
  if (size < 8 ** 11) header.write(field(size, 12), 124, "latin1");
  else { header[124] = 0x80; header.writeBigUInt64BE(BigInt(size), 128); }
  header.write(`${field(0, 12)}        ${type}`, 136, "latin1");
  header.write(link, 157, 100);
  header.write("ustar\x0000", 257, "latin1");
  header.write(`${header.reduce((sum, byte) => sum + byte, 0).toString(8).padStart(6, "0")}\0 `, 148, "latin1");
  return header;
}
const filled = (content: Buffer) => Buffer.concat([content, Buffer.alloc((512 - (content.length % 512)) % 512)]);
export const tarEntry = (entry: TarEntry): Buffer => Buffer.concat([tarHeader(entry), filled(Buffer.from(entry.content ?? ""))]);
export const tarEnd = Buffer.alloc(1024);
export const tar = (...entries: TarEntry[]): Buffer => Buffer.concat([...entries.map(tarEntry), tarEnd]);
/** A record that says more of the next entry than its header has room for. */
export function pax(facts: Record<string, string>, type = "x"): TarEntry {
  const lines = Object.entries(facts).map(([key, value]) => {
    const rest = Buffer.byteLength(` ${key}=${value}\n`);
    let length = rest;
    while (length !== rest + String(length).length) length = rest + String(length).length;
    return `${length} ${key}=${value}\n`;
  });
  return { name: "pax", type, content: lines.join("") };
}

export type ZipEntry = { name: string | Buffer; content?: Buffer | string; mode?: number; store?: boolean; /** What the headers say it unpacks to. */ claims?: number; flags?: number; method?: number; crc?: number };
export function zip(...entries: ZipEntry[]): Buffer {
  const parts: Buffer[] = [];
  const directory: Buffer[] = [];
  let offset = 0;
  for (const { name, content = "", mode = 0o100644, store = false, claims, flags = 0x0800, method = store ? 0 : 8, crc } of entries) {
    const [bytes, path] = [Buffer.from(content), Buffer.from(name)];
    const packed = store ? bytes : deflateRawSync(bytes);
    const facts = Buffer.alloc(26);
    facts.writeUInt16LE(20, 0); facts.writeUInt16LE(flags, 2); facts.writeUInt16LE(method, 4); facts.writeUInt16LE(0x21, 8);
    facts.writeUInt32LE(crc ?? crc32(bytes), 10); facts.writeUInt32LE(packed.length, 14); facts.writeUInt32LE(claims ?? bytes.length, 18); facts.writeUInt16LE(path.length, 22);
    parts.push(Buffer.from("PK\x03\x04", "latin1"), facts, path, packed);
    const rest = Buffer.alloc(14);
    rest.writeUInt32LE((mode << 16) >>> 0, 6); rest.writeUInt32LE(offset, 10);
    // Made on a Unix system, so that the rights count.
    directory.push(Buffer.from("PK\x01\x02\x14\x03", "latin1"), facts, rest, path);
    offset += 30 + path.length + packed.length;
  }
  const listed = Buffer.concat(directory);
  const end = Buffer.alloc(22);
  end.write("PK\x05\x06", "latin1"); end.writeUInt16LE(entries.length & 0xffff, 8); end.writeUInt16LE(entries.length & 0xffff, 10); end.writeUInt32LE(listed.length, 12); end.writeUInt32LE(offset, 16);
  return Buffer.concat([...parts, listed, end]);
}
export const linkMode = 0o120777;

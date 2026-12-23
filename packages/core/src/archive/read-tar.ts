import { asText, damaged, type Found, longestName, Wrong } from "./found.ts";

const block = 512;
/** What may be said about one entry beside its header: a long name, its times, notes of the system it comes from. */
const mostSaid = 1_000_000;

/** Hands out bytes in the pieces that are asked for. */
class Pieces {
  readonly #parts: AsyncIterator<Buffer>;
  readonly #mostPassed: number;
  #held: Buffer = Buffer.alloc(0);
  #passed = 0;
  constructor(parts: AsyncIterable<Buffer>, mostPassed: number) { this.#parts = parts[Symbol.asyncIterator](); this.#mostPassed = mostPassed; }
  /** At least one byte and at most `most`; undefined at the end. */
  async some(most: number): Promise<Buffer | undefined> {
    while (!this.#held.length) { const next = await this.#parts.next(); if (next.done) return undefined; this.#held = next.value; }
    const piece = this.#held.subarray(0, most);
    this.#held = this.#held.subarray(piece.length);
    return piece;
  }
  async exactly(length: number): Promise<Buffer> {
    const pieces: Buffer[] = [];
    for (let left = length; left > 0;) { const piece = await this.some(left); if (!piece) throw damaged(); pieces.push(piece); left -= piece.length; }
    return pieces.length === 1 ? pieces[0] as Buffer : Buffer.concat(pieces);
  }
  /** Bytes that nobody gets. They have a limit too, or zeros without end would keep a processor at work. */
  pass(length: number): void { this.#passed += length; if (this.#passed > this.#mostPassed) throw new Wrong("bytes"); }
  async skip(length: number): Promise<void> {
    for (let left = length; left > 0;) { const piece = await this.some(left); if (!piece) throw damaged(); this.pass(piece.length); left -= piece.length; }
  }
  /** To the very end, so that a packed archive is checked as a whole. */
  async rest(): Promise<void> { for (let piece = await this.some(Infinity); piece; piece = await this.some(Infinity)) this.pass(piece.length); }
}

const upToZero = (bytes: Buffer): Buffer => { const end = bytes.indexOf(0); return end < 0 ? bytes : bytes.subarray(0, end); };
function numberIn(field: Buffer): number {
  // Large numbers stand there as plain bytes, marked by the first bit.
  if ((field[0] as number) & 0x80) {
    const value = BigInt(`0x${field.toString("hex")}`) - (0x80n << BigInt(8 * (field.length - 1)));
    if (value > BigInt(Number.MAX_SAFE_INTEGER)) throw damaged();
    return Number(value);
  }
  const digits = upToZero(field).toString("latin1").trim();
  if (!/^[0-7]*$/.test(digits)) throw damaged();
  return Number.parseInt(digits || "0", 8);
}
function checksumFits(header: Buffer): boolean {
  let sum = 0;
  // Some old programs counted bytes as numbers with a sign.
  let signed = 0;
  for (const [index, byte] of header.entries()) { const each = index >= 148 && index < 156 ? 32 : byte; sum += each; signed += each > 127 ? each - 256 : each; }
  const said = numberIn(header.subarray(148, 156));
  return said === sum || said === signed;
}
/** Lines of the form `<length> <key>=<value>`. */
function facts(bytes: Buffer): Map<string, Buffer> {
  const found = new Map<string, Buffer>();
  for (let at = 0; at < bytes.length;) {
    const space = bytes.indexOf(" ", at);
    const digits = bytes.toString("latin1", at, Math.max(at, Math.min(space, at + 8)));
    const end = at + Number(digits);
    const equals = bytes.indexOf("=", space);
    if (!/^[1-9]\d*$/.test(digits) || end > bytes.length || bytes[end - 1] !== 10 || equals < space || equals >= end) throw damaged();
    found.set(bytes.toString("latin1", space + 1, equals), bytes.subarray(equals + 1, end - 1));
    at = end;
  }
  return found;
}

type Said = { name?: Buffer; target?: Buffer; size?: number; sparse?: boolean };
/** What a record before an entry says of it. */
function saidBy(type: string, bytes: Buffer): Said {
  if (type === "L") return { name: Buffer.from(upToZero(bytes)) };
  if (type === "K") return { target: Buffer.from(upToZero(bytes)) };
  const all = facts(bytes);
  const [name, target, size] = [all.get("path"), all.get("linkpath"), all.get("size")?.toString("latin1")];
  if (size !== undefined && !(/^\d{1,16}$/.test(size) && Number.isSafeInteger(Number(size)))) throw damaged();
  // Copies, or the whole record would stay in memory for the sake of a name.
  return {
    ...(name?.length ? { name: Buffer.from(name) } : {}), ...(target?.length ? { target: Buffer.from(target) } : {}), ...(size === undefined ? {} : { size: Number(size) }),
    ...([...all.keys()].some((key) => key.startsWith("GNU.sparse.")) ? { sparse: true } : {}),
  };
}

const kinds: Record<string, Found["kind"]> = { "0": "file", "\0": "file", "7": "file", "2": "link", "5": "folder" };

/** Reads a tar from its first byte to its last. `mostPassed` limits the bytes that belong to nothing that is asked for. */
export async function* readTar(parts: AsyncIterable<Buffer>, mostPassed: number): AsyncGenerator<Found> {
  const from = new Pieces(parts, mostPassed);
  let said: Said = {};
  for (;;) {
    // One that was cut off between two files would otherwise pass for a whole one, so the end has to be there.
    const header = await from.exactly(block);
    if (header.every((byte) => byte === 0)) return from.rest();
    if (!checksumFits(header)) throw damaged();
    const type = String.fromCharCode(header[156] as number);
    const own = numberIn(header.subarray(124, 136));
    const padding = (size: number) => (block - (size % block)) % block;
    if ("LKxXgV".includes(type)) {
      if (own > mostSaid) throw new Wrong("record");
      from.pass(block + own);
      const bytes = await from.exactly(own);
      await from.skip(padding(own));
      // What is said of all entries together names none of them.
      if (type !== "g" && type !== "V") said = { ...said, ...saidBy(type, bytes) };
      continue;
    }
    const posix = header.toString("latin1", 257, 263) === "ustar\0";
    const [short, prefix] = [upToZero(header.subarray(0, 100)), posix ? upToZero(header.subarray(345, 500)) : Buffer.alloc(0)];
    const name = asText(said.name ?? (prefix.length ? Buffer.concat([prefix, Buffer.from("/"), short]) : short));
    let kind = said.sparse ? "other" : (kinds[type] ?? "other");
    if (kind === "file" && name.endsWith("/")) kind = "folder";
    const target = said.target ?? upToZero(header.subarray(157, 257));
    // A file with holes tells of them in blocks of their own before its content.
    if (type === "S" && header[482]) for (let more = true; more;) { from.pass(block); more = (await from.exactly(block))[504] !== 0; }
    // These have no content, whatever their size says.
    const size = "123456".includes(type) ? 0 : (said.size ?? own);
    said = {};
    let left = size;
    const content = async function* () {
      while (left > 0) { const piece = await from.some(left); if (!piece) throw damaged(); left -= piece.length; yield piece; }
    };
    yield { name, kind, executable: (numberIn(header.subarray(100, 108)) & 0o100) !== 0, ...(kind === "link" && target.length <= longestName ? { target: asText(Buffer.from(target)) } : {}), content };
    await from.skip(left);
    await from.skip(padding(size));
  }
}

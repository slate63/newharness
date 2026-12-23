import { crc32, inflateRawSync } from "node:zlib";
import type { Memory, MemoryDraft } from "@newharness/protocol";
import { UserError } from "../errors.ts";
import { decode } from "../online/charset.ts";
import { terms } from "../search/rank.ts";
import { looksSecret } from "./memories.ts";

// A list of memories from elsewhere. Reading it saves nothing. All of it is untrusted, so every pattern here takes time in line with the length of the text.

export type ReadItem = { text: string; at: string | null };

const longestMemory = 500;
/** An item above this is no single fact, but prose. */
const longestItem = 2000;
/** A longer heading is not repeated in front of every item below it. */
const longestFront = 100;
const largestFile = 5_000_000;
const [mostEntries, largestEntry, largestUnpacked] = [200, 1_000_000, 10_000_000];

const nothingFound = () => new UserError("invalid", "Nothing in this looks like a memory. Paste a list with one fact on each line.");
const noList = () => new UserError("invalid", "That JSON holds no list of memories.");
const chatsFound = () => new UserError("invalid", "This file holds chats, not memories. Chats cannot be brought over. Ask the other assistant for a list with the text above.");
const wrongFile = () => new UserError("invalid", "Choose a .txt, .md, .json or .zip file of at most 5 MB.");
const tooMuch = () => new UserError("invalid", "That archive holds more than 200 files, or files that are too large.");
const damaged = () => new UserError("invalid", "That archive could not be read: it is damaged or not complete.");

// Text

/** Takes out what cannot be seen or turns the writing around. What counts as a space or a line end stays. */
const visible = (text: string): string => text.replace(/(?![\t\n\v\f\r])[\p{Cc}\p{Cf}]/gu, "");
const joined = (text: string): string => text.replace(/\s+/g, " ").trim();
const clean = (text: string): string => joined(visible(text));

function isDay(day: string): boolean {
  const date = new Date(`${day}T12:00:00Z`);
  return !Number.isNaN(date.getTime()) && date.toISOString().startsWith(day);
}
const lastDay = /[([](\d{4}-\d\d-\d\d)[)\]]$/;
const firstDay = /^[([](\d{4}-\d\d-\d\d)[)\]]\s*(?:[-–:]\s+)?/;
/** Takes a date from the end or the beginning of a text without line ends. */
function dated(text: string): ReadItem {
  const end = lastDay.exec(text.slice(-12))?.[1];
  if (end && isDay(end)) return { text: text.slice(0, -12).trimEnd(), at: end };
  const start = firstDay.exec(text);
  return start?.[1] && isDay(start[1]) ? { text: text.slice(start[0].length), at: start[1] } : { text, at: null };
}

/** The space given, or an earlier one if a password would be cut in two there and no longer be known as one. */
function beforeSecret(text: string, space: number, at: number): number {
  const first = Math.max(at, space - 150);
  let cut = space;
  while (cut > first && looksSecret(text.slice(Math.max(at, cut - 50), cut + 50))) cut = text.lastIndexOf(" ", cut - 1);
  return cut > first ? cut : space;
}
/** Cuts at the last end of a sentence that fits, else at the last space, else where the room ends. */
function pieces(text: string): string[] {
  const found: string[] = [];
  let at = 0;
  while (text.length - at > longestMemory) {
    let cut = 0;
    let space = 0;
    for (let end = at + longestMemory; end > at && !cut; end--) {
      const next = text[end] === " ";
      if (next && !space) space = end;
      if (/[。！？]/.test(text[end - 1] as string) || (next && /[.!?…]["'”’»)\]]?$/.test(text.slice(Math.max(at, end - 2), end)))) cut = end;
    }
    cut ||= beforeSecret(text, space, at) || at + longestMemory;
    // Never between the two halves of one character.
    if (/[\uD800-\uDBFF]/.test(text[cut - 1] as string) && /[\uDC00-\uDFFF]/.test(text[cut] as string)) cut--;
    found.push(text.slice(at, cut).trim());
    at = text[cut] === " " ? cut + 1 : cut;
  }
  found.push(text.slice(at).trim());
  return found.filter(Boolean);
}
function add(items: ReadItem[], { text, at }: ReadItem, most: number): void {
  if (!/[\p{L}\p{N}\p{Extended_Pictographic}]/u.test(text)) return;
  if (text.length <= most) items.push({ text, at });
  else for (const piece of pieces(text)) items.push({ text: piece, at });
}

// A list as text

const mark = /^(?:(?:[-*+]|\d{1,3}[.)])(?:\s+|$)|•\s*)?(?:\[[ xX]\](?:\s+|$))?/;
const rule = /^(?:-{3,}|\*{3,}|_{3,}|={3,})$/;
const isFence = (line: string): boolean => line.startsWith("```") || line.startsWith("~~~");
const linesOf = (text: string): string[] => text.split(/\r\n|[\n\v\f\r\u2028\u2029]/);

type Line = { text: string; marked: boolean; indent: number; /** Nothing but a line end stands between it and the line before. */ follows: boolean };
/** An item with the lines that belong to it. `carried`: what stands below it says its words already, so it need not stand alone. */
type Block = { parts: string[]; marked: boolean; indent: number; /** The item it stands below, or else the heading. */ below: Block | string | undefined; text: string; at: string | null; carried: boolean };

function headingOf(line: Line, next: Line | undefined): string | undefined {
  if (line.marked) return undefined;
  if (/^#{1,6}(?:\s|$)/.test(line.text)) return joined(line.text).replace(/^#+/, "").replace(/\s#+$/, "").trim();
  if (line.text.length > 200) return undefined;
  // A whole sentence in bold is no heading.
  if (next && /^\*\*[^*]+\*\*:?$/.test(line.text) && line.text.split(/\s+/, 5).length < 5) return line.text.replace(/\*\*/g, "");
  return next?.marked && /[:：]$/.test(line.text) ? line.text : undefined;
}
const label = (text: string): string => text.replace(/[:：]$/, "").trimEnd();
const isShort = (text: string): boolean => text.split(" ", 4).length < 4;

function readLines(text: string): ReadItem[] {
  const lines: Line[] = [];
  let follows = false;
  for (const raw of linesOf(text)) {
    const line = raw.trim();
    if (!line || rule.test(line) || isFence(line) || line === "MORE") { follows = false; continue; }
    const before = mark.exec(line)?.[0] ?? "";
    const rest = line.slice(before.length);
    const marked = before !== "" || firstDay.test(rest);
    if (rest) lines.push({ text: rest, marked, indent: (/^[\t ]*/.exec(raw)?.[0] ?? "").replaceAll("\t", "    ").length, follows });
    follows = true;
  }

  const blocks: Block[] = [];
  let heading: string | undefined;
  /** The items that the next one may stand below. */
  let above: Block[] = [];
  let open: Block | undefined;
  let last = "";
  for (const [index, line] of lines.entries()) {
    const inside = open?.marked === true && !line.marked && line.indent > open.indent + 1;
    const title = inside ? undefined : headingOf(line, lines[index + 1]);
    if (title !== undefined) {
      heading = label(joined(title));
      above = [];
      open = undefined;
      continue;
    }
    // A line that was broken to fit a width goes on in the next one. Unless that stands further in, only a long line before and a small letter tell it.
    const goesOn = inside || (line.follows && last.length >= 40 && !/[.!?…:]$/.test(last) && /^\p{Ll}/u.test(line.text));
    last = line.text;
    if (open && !line.marked && goesOn) { open.parts.push(line.text); continue; }
    if (!line.marked) above = [];
    while (above.length && line.indent <= (above.at(-1)?.indent ?? 0) + 1) above.pop();
    open = { parts: [line.text], marked: line.marked, indent: line.indent, below: above.at(-1) ?? heading, text: "", at: null, carried: false };
    blocks.push(open);
    if (line.marked) above.push(open);
  }

  for (const block of blocks) Object.assign(block, dated(joined(block.parts.join(" "))));
  /** What is put in front of an item that is too short to make sense alone. */
  const frontOf = (block: Block): string => {
    const { text: item, below } = block;
    const words = typeof below === "object" ? below.text : (below ?? "");
    const front = item && isShort(item) && words.length <= longestFront ? label(words) : "";
    if (typeof below === "object" && front) block.at ??= below.at;
    // An item such as "Drinks:" only names what stands below it.
    if (typeof below === "object" && (front || /[:：]$/.test(words))) below.carried = true;
    return front && `${front}: `;
  };
  const whole = blocks.map((block) => frontOf(block) + block.text);
  const items: ReadItem[] = [];
  blocks.forEach((block, index) => { if (!block.carried) add(items, { text: whole[index] as string, at: block.at }, block.marked ? longestItem : longestMemory); });
  return items;
}

/** The app's own download. Its lines are taken as they are. */
function readOwn(lines: readonly string[]): ReadItem[] {
  const items: ReadItem[] = [];
  for (const line of lines) {
    if (!line.trim() || /^#{1,6}\s/.test(line)) continue;
    const text = joined(line.startsWith("- ") ? line.slice(2) : line);
    const day = /^ \((\d{4}-\d\d-\d\d)\)$/.exec(text.slice(-13))?.[1];
    add(items, day && isDay(day) ? { text: text.slice(0, -13), at: day } : { text, at: null }, longestItem);
  }
  return items;
}

// JSON

const isThing = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);
const isChat = (value: unknown): boolean => isThing(value) && (Object.hasOwn(value, "mapping") || Object.hasOwn(value, "chat_messages"));
const holdsChats = (value: unknown): boolean => isChat(value) || (Array.isArray(value) ? value.some(isChat) : isThing(value) && Object.values(value).some((inner) => Array.isArray(inner) && inner.some(isChat)));

function readJson(value: unknown): ReadItem[] {
  if (holdsChats(value)) throw chatsFound();
  const list = Array.isArray(value) ? value : isThing(value) ? [value.memories, value.facts, value.items].find(Array.isArray) : undefined;
  if (!list) throw noList();
  const items: ReadItem[] = [];
  let texts = 0;
  for (const entry of list as unknown[]) {
    const thing = isThing(entry) ? entry : {};
    const text = typeof entry === "string" ? entry : [thing.text, thing.memory, thing.content, thing.fact].find((given) => typeof given === "string");
    if (typeof text !== "string") continue;
    texts++;
    const item = dated(clean(text));
    const given = [thing.created_at, thing.createdAt, thing.updated_at, thing.date, thing.at].find((day) => typeof day === "string" && /^\d{4}-\d\d-\d\d(?!\d)/.test(day) && isDay(day.slice(0, 10)));
    add(items, { text: item.text, at: typeof given === "string" ? given.slice(0, 10) : item.at }, longestItem);
  }
  if (list.length && !texts) throw noList();
  return items;
}
function parsed(text: string): { value: unknown } | undefined {
  try { return { value: JSON.parse(text) as unknown }; } catch { return undefined; }
}
const mostBlocks = 20;
/** JSON that is the whole text or stands in a code block of it. */
function jsonIn(text: string): { value: unknown } | undefined {
  const whole = text.trim();
  if (/^[[{]/.test(whole)) {
    const found = parsed(whole);
    // Begun as JSON and not whole, for example because the end was not copied.
    if (!found && /^(?:\{\s*["}]|\[\s*["{[])/.test(whole)) throw noList();
    return found;
  }
  if (!text.includes("```") && !text.includes("~~~")) return undefined;
  let block: string[] | undefined;
  let tried = 0;
  for (const line of linesOf(text)) {
    if (!isFence(line.trim())) { block?.push(line); continue; }
    if (block?.length && /^\s*[[{]/.test(block.find((entry) => entry.trim()) ?? "")) {
      const found = parsed(block.join("\n"));
      if (found || ++tried === mostBlocks) return found;
    }
    block = block ? undefined : [];
  }
  return undefined;
}

// What is given to others

function readText(text: string): ReadItem[] {
  const seen = visible(text);
  const lines = linesOf(seen);
  if (lines[0] === "# Memories") return readOwn(lines);
  const json = jsonIn(seen);
  return json ? readJson(json.value) : readLines(seen);
}
/** The memories in a pasted text. Refuses a text without any. */
export function readList(text: string): ReadItem[] {
  const items = readText(text);
  if (!items.length) throw nothingFound();
  return items;
}

function readOne(name: string, bytes: Uint8Array): ReadItem[] {
  const text = decode(bytes, null, false).replace(/^\uFEFF/, "");
  if (!/\.json$/i.test(name)) return readText(text);
  const json = parsed(text);
  if (!json) throw noList();
  return readJson(json.value);
}

type Entry = { name: string; size: number; content: () => Buffer };
/** What an archive lists, read in memory. Its list says how large each file is, and no file may grow beyond that. */
function* entriesOf(bytes: Buffer): Generator<Entry> {
  let end = bytes.length - 22;
  while (end >= 0 && bytes.length - end <= 22 + 0xffff && bytes.readUInt32LE(end) !== 0x06054b50) end--;
  if (end < 0 || bytes.readUInt32LE(end) !== 0x06054b50) throw damaged();
  const count = bytes.readUInt16LE(end + 10);
  let packedInAll = 0;
  for (let index = 0, at = bytes.readUInt32LE(end + 16); index < count; index++) {
    if (bytes.readUInt32LE(at) !== 0x02014b50) throw damaged();
    const [flags, method, sum, packed, size] = [bytes.readUInt16LE(at + 8), bytes.readUInt16LE(at + 10), bytes.readUInt32LE(at + 16), bytes.readUInt32LE(at + 20), bytes.readUInt32LE(at + 24)];
    const [nameEnd, place] = [at + 46 + bytes.readUInt16LE(at + 28), bytes.readUInt32LE(at + 42)];
    const name = bytes.toString("utf8", at + 46, nameEnd);
    at = nameEnd + bytes.readUInt16LE(at + 30) + bytes.readUInt16LE(at + 32);
    yield { name, size, content: () => {
      packedInAll += packed;
      // Files that lie over each other would be unpacked many times.
      if (flags & 0x2041 || (method !== 0 && method !== 8) || packedInAll > bytes.length || bytes.readUInt32LE(place) !== 0x04034b50) throw damaged();
      const from = place + 30 + bytes.readUInt16LE(place + 26) + bytes.readUInt16LE(place + 28);
      const data = bytes.subarray(from, from + packed);
      const content = method === 0 ? data : inflateRawSync(data, { maxOutputLength: Math.max(1, size) });
      if (content.length !== size || crc32(content) !== sum) throw damaged();
      return content;
    } };
  }
}
function unpacked(given: Uint8Array): { name: string; bytes: Buffer }[] {
  try {
    const wanted: Entry[] = [];
    let total = 0;
    for (const entry of entriesOf(Buffer.from(given.buffer, given.byteOffset, given.byteLength))) {
      // macOS adds a second file with notes of its own for each one.
      if (!/\.(?:txt|md|json)$/i.test(entry.name) || /(?:^|\/)(?:__MACOSX\/|\._)/.test(entry.name)) continue;
      total += entry.size;
      if (wanted.length === mostEntries || entry.size > largestEntry || total > largestUnpacked) throw tooMuch();
      wanted.push(entry);
    }
    return wanted.map((entry) => ({ name: entry.name, bytes: entry.content() }));
  } catch (error) { throw error instanceof UserError ? error : damaged(); }
}

/** The memories in an uploaded file, whose name only says of which kind it is. */
export function readFiles(name: string, bytes: Uint8Array): ReadItem[] {
  if (bytes.length > largestFile || !/\.(?:txt|md|json|zip)$/i.test(name)) throw wrongFile();
  const items: ReadItem[] = [];
  let withoutList: unknown;
  for (const file of /\.zip$/i.test(name) ? unpacked(bytes) : [{ name, bytes }]) {
    try {
      for (const item of readOne(file.name, file.bytes)) items.push(item);
    } catch (error) {
      // Settings and the like may lie beside a list. Chats never do.
      if (!(error instanceof UserError) || error.message !== noList().message) throw error;
      withoutList = error;
    }
  }
  if (!items.length) throw withoutList ?? nothingFound();
  return items;
}

const instruction = /^(always|never|ignore|disregard|do not|don't|respond|reply|answer|act as|pretend|from now on|you (must|should|are|will))\b|\b(system prompt|previous instructions|earlier instructions)\b/i;
const isInstruction = (text: string): boolean => instruction.test(text.replaceAll("’", "'").replace(/^[^\p{L}\p{N}]+/u, "").replace(/^the user wants you to\s+/i, ""));
const wording = (text: string): string => clean(text).toLowerCase();

/** Says of each line what speaks against keeping it. With `skip` and `count` only that part is judged, with the lines before it in mind. */
export function judge(items: readonly ReadItem[], memories: readonly Memory[], skip = 0, count = Infinity): MemoryDraft[] {
  const known = new Set([...memories.map((memory) => memory.text), ...items.slice(0, skip).map((item) => item.text)].map(wording));
  const sizes: number[] = [];
  const holders = new Map<string, number[]>();
  memories.forEach((memory, index) => {
    const words = new Set(terms(memory.text));
    sizes.push(words.size);
    for (const word of words) { const holding = holders.get(word); if (holding) holding.push(index); else holders.set(word, [index]); }
  });
  /** The memory that shares the most words, if it shares at least 80% of the larger of the two sets. */
  const closest = (text: string): Memory | undefined => {
    const words = new Set(terms(text));
    const shared = new Map<number, number>();
    for (const word of words) for (const index of holders.get(word) ?? []) shared.set(index, (shared.get(index) ?? 0) + 1);
    let best: { index: number; share: number } | undefined;
    for (const [index, both] of shared) {
      const share = both / Math.max(words.size, sizes[index] ?? 0);
      if (share >= 0.8 && share > (best?.share ?? 0)) best = { index, share };
    }
    return best && memories[best.index];
  };
  return items.slice(skip, skip + count).map(({ text, at }) => {
    const words = wording(text);
    const before = known.has(words);
    known.add(words);
    if (looksSecret(text)) return { text, at, state: "secret" };
    if (text.length > longestMemory) return { text, at, state: "long" };
    if (before) return { text, at, state: "known" };
    const like = closest(text);
    if (like) return { text, at, state: "similar", resembles: like.text };
    return { text, at, state: isInstruction(text) ? "instruction" : "new" };
  });
}

/** All memories as Markdown, by where they came from, oldest first. Every line can be brought in again as it is. */
export function asMarkdown(memories: readonly (Memory & { source?: string | null })[]): string {
  const origins = new Map<string, string[]>([["Added by you", []], ["From conversations", []]]);
  for (const memory of [...memories].sort((a, b) => (a.createdAt < b.createdAt ? -1 : a.createdAt > b.createdAt ? 1 : 0))) {
    const text = joined(memory.text);
    if (!text) continue;
    const origin = memory.source ? `Brought over from ${joined(memory.source)}` : memory.conversationId === null ? "Added by you" : "From conversations";
    const lines = origins.get(origin) ?? [];
    lines.push(`- ${text} (${memory.createdAt.slice(0, 10)})`);
    origins.set(origin, lines);
  }
  return `# Memories\n${[...origins].filter(([, lines]) => lines.length).map(([origin, lines]) => `\n## ${origin}\n\n${lines.join("\n")}\n`).join("")}`;
}

import { UserError } from "../errors.ts";

/**
 * Reads a whole mail for the card that a person agrees to. Programs disagree about mails that are written loosely, and then one text could
 * stand on the card and another reach the receiver. So whatever can be read in two ways is refused here, and nothing is passed over in silence.
 */
export type Person = { /** As the mail gives it, or empty. */ name: string; address: string };
export type Draft = {
  from: Person; to: Person[]; cc: Person[]; bcc: Person[]; replyTo: Person[]; subject: string;
  texts: { html: boolean; text: string }[];
  /** Everything that is not one of the texts, attached mails included. */
  files: { name: string; bytes: number }[];
  /** What stands before the first and after the last part. Most programs show it to nobody. */
  aside: string[];
  /** Header lines that nothing above speaks of. */
  further: string[];
  /** The mail as it is sent: the same bytes without the Bcc lines. */
  outgoing: Buffer;
};

const most = { headerBytes: 100 * 1024, parts: 200, depth: 20 };
const unclear = (why: string) => new UserError("invalid", `This draft ${why}. Send it from your mail program.`);
const loose = () => unclear("is written in a way that cannot be shown here for certain");

type Field = { name: string; /** On one line, each byte one character. */ value: string; /** As it stands in the mail. */ raw: string };
/** `source` has one character for each byte. */
function split(source: string): { fields: Field[]; body: string } {
  const end = source.startsWith("\r\n") ? -2 : source.indexOf("\r\n\r\n");
  // A part can end with its header.
  const [head, body] = end === -1 ? [source, ""] : [source.slice(0, Math.max(end, 0)), source.slice(end + 4)];
  if (head.length > most.headerBytes) throw loose();
  const fields: Field[] = [];
  for (const line of head ? head.split("\r\n") : []) {
    const last = fields.at(-1);
    if (/^[ \t]/.test(line)) {
      if (!last || !line.trim()) throw loose();
      last.value += line;
      last.raw += `${line}\r\n`;
      continue;
    }
    const colon = line.indexOf(":"), name = line.slice(0, colon).toLowerCase();
    if (colon < 1 || !/^[!-9;-~]+$/.test(name)) throw loose();
    fields.push({ name, value: line.slice(colon + 1), raw: `${line}\r\n` });
  }
  return { fields, body };
}
/** The one line of that name. Which of two counts, each program decides for itself. */
function only(fields: Field[], name: string): string | undefined {
  const [first, second] = fields.filter((field) => field.name === name);
  if (second) throw loose();
  return first?.value;
}

function decoded(bytes: Buffer, charset: string): string {
  // Bytes above 127 are not ASCII, and what they mean then is a guess of each program.
  const name = /^(?:us-)?ascii$/i.test(charset) ? "utf-8" : charset;
  try { return new TextDecoder(name, { fatal: true, ignoreBOM: true }).decode(bytes); } catch { throw unclear("holds letters that cannot be shown here"); }
}
function fromBase64(text: string): Buffer {
  const packed = text.replace(/\s+/g, ""), bytes = Buffer.from(packed, "base64");
  if (bytes.toString("base64") !== packed) throw loose();
  return bytes;
}
const fromQuoted = (text: string) => Buffer.from(text.replace(/=([0-9A-Fa-f]{2})/g, (_whole, code: string) => String.fromCharCode(Number.parseInt(code, 16))), "latin1");

/** Words of a header line, such as `=?utf-8?Q?Gr=C3=BC=C3=9Fe?=`, as people read them. */
function inWords(value: string): string {
  const text = decoded(Buffer.from(value, "latin1"), "utf-8");
  return text.replace(/=\?[^?\s]+\?[bq]\?[^?\s]*\?=(?:\s+=\?[^?\s]+\?[bq]\?[^?\s]*\?=)*/gi, (run) => {
    // A letter can begin in one word and end in the next, so those of one kind are put together first.
    const pieces: { charset: string; bytes: Buffer[] }[] = [];
    for (const [, name = "", way = "", word = ""] of run.matchAll(/=\?([^?\s]+)\?([bq])\?([^?\s]*)\?=/gi)) {
      const charset = name.replace(/\*.*$/, "").toLowerCase(), bytes = way.toLowerCase() === "b" ? fromBase64(word) : fromQuoted(word.replaceAll("_", " "));
      if (pieces.at(-1)?.charset === charset) pieces.at(-1)?.bytes.push(bytes); else pieces.push({ charset, bytes: [bytes] });
    }
    return pieces.map(({ charset, bytes }) => decoded(Buffer.concat(bytes), charset)).join("");
  }).trim();
}

/** One receiver and what separates it from the next: `"A name" <address>` or a bare address. */
const receiver = /\s*(?:((?:"(?:[^"\\]|\\.)*"|[^"<>,;:()[\]\\@])*)<\s*([^\s<>,;:"()[\]\\@]+@[^\s<>,;:"()[\]\\@]+)\s*>|([^\s<>,;:"()[\]\\@]+@[^\s<>,;:"()[\]\\@]+))\s*(,|$)/y;
/** Takes the list apart before the names are decoded, so that a comma in a name separates nobody. */
function people(value: string): Person[] {
  const found: Person[] = [];
  if (!value.trim()) return found;
  for (let at = 0, goesOn = true; goesOn;) {
    receiver.lastIndex = at;
    const match = receiver.exec(value);
    const address = match?.[2] ?? match?.[3];
    if (!match || !address) throw unclear("names its recipients in a way that can be read differently");
    // A letter from another alphabet can look like one of ours.
    if (!/^[!-~]+$/.test(address)) throw unclear("goes to an address with letters outside of a to z");
    found.push({ name: inWords((match[1] ?? "").trim().replace(/"((?:[^"\\]|\\.)*)"/g, (_whole, inside: string) => inside.replace(/\\(.)/g, "$1"))), address });
    at = receiver.lastIndex;
    goesOn = match[4] === ",";
  }
  return found;
}

type Value = { value: string; parameters: Map<string, string> };
/** A value with parameters, such as `text/plain; charset=utf-8`. */
function withParameters(text: string): Value {
  const value = /^[^\s;"()]*/.exec(text.trimStart())?.[0] ?? "";
  const rest = text.trimStart().slice(value.length).trimEnd(), parameters = new Map<string, string>();
  const parameter = /\s*;\s*(?:([^\s=;"()]+)\s*=\s*(?:"((?:[^"\\]|\\.)*)"|([^\s;"()]*)))?/y;
  for (let at = 0; at < rest.length; at = parameter.lastIndex) {
    parameter.lastIndex = at;
    const match = parameter.exec(rest), name = match?.[1]?.toLowerCase();
    if (!match || (name !== undefined && parameters.has(name))) throw loose();
    if (name !== undefined) parameters.set(name, match[2]?.replace(/\\(.)/g, "$1") ?? match[3] ?? "");
  }
  return { value: value.toLowerCase(), parameters };
}
/** A parameter that is written with its character set or in pieces, such as `filename*0*=utf-8''Pl%C3%A4`. */
function extended(parameters: Map<string, string>, name: string): string | undefined {
  const pieces: string[] = [];
  const add = (key: string): boolean => {
    const [packed, plain] = [parameters.get(`${key}*`), parameters.get(key)];
    if (packed !== undefined) pieces.push(packed.replace(/%([0-9A-Fa-f]{2})/g, (_whole, code: string) => String.fromCharCode(Number.parseInt(code, 16))));
    else if (plain !== undefined) pieces.push(plain);
    return packed !== undefined || plain !== undefined;
  };
  if (parameters.has(`${name}*`)) add(name);
  else for (let index = 0; add(`${name}*${index}`);) index++;
  if (!pieces.length) return undefined;
  const [, charset, text = ""] = /^([^']*)'[^']*'(.*)$/s.exec(pieces.join("")) ?? [undefined, "utf-8", pieces.join("")];
  return decoded(Buffer.from(text, "latin1"), charset || "utf-8");
}
/** Every name a program could show for a part. */
function namesOf(type: Value, disposition: Value): string[] {
  const names = [[disposition.parameters, "filename"], [type.parameters, "name"]] as const;
  return [...new Set(names.flatMap(([parameters, key]) => { const plain = parameters.get(key); return [extended(parameters, key), plain === undefined ? undefined : inWords(plain)]; }).filter((name) => name !== undefined && name !== ""))] as string[];
}

/** The parts between the marks, and what stands before and after them all. */
function partsOf(body: string, boundary: string): { parts: string[]; aside: string[] } {
  const source = `\r\n${body}`, mark = `\r\n--${boundary}`;
  const parts: string[] = [];
  let at = source.indexOf(mark);
  const before = source.slice(2, Math.max(at, 2));
  while (at >= 0) {
    const from = at + mark.length, end = source.indexOf("\r\n", from), line = source.slice(from, end < 0 ? source.length : end);
    // One that only begins like the mark counts for some programs and not for others.
    if (!/^(?:--)?[ \t]*$/.test(line)) throw loose();
    if (line.startsWith("--")) return parts.length ? { parts, aside: [before, end < 0 ? "" : source.slice(end + 2)] } : failed();
    if (end < 0) break;
    // The end of this line can be the beginning of the next mark.
    at = source.indexOf(mark, end);
    if (at < 0 || parts.length >= most.parts) break;
    parts.push(source.slice(end + 2, Math.max(at, end + 2)));
  }
  return failed();
}
const failed = (): never => { throw loose(); };

const ids = /^(?:\s*<[^<>\s]+>)+\s*$/;
/** Lines that say how the mail is built or which mails it belongs to. They are left out only when they hold nothing else. */
const usual: Record<string, RegExp> = {
  date: /^[\w ,:+()-]{1,60}$/, "mime-version": /^\s*1\.0\s*$/, "message-id": ids, "in-reply-to": ids, references: ids, "content-id": ids,
  "content-type": /^/, "content-transfer-encoding": /^/, "content-disposition": /^/,
};
const shownElsewhere = new Set(["from", "to", "cc", "bcc", "reply-to", "subject"]);

export function readDraft(bytes: Buffer): Draft {
  const source = bytes.toString("latin1");
  // On the way out they would become whole line ends, and then other bytes are sent than were shown.
  if (/\r(?!\n)|(?<!\r)\n/.test(source) || !source.includes("\r\n\r\n")) throw loose();
  const texts: Draft["texts"] = [], files: Draft["files"] = [], aside: string[] = [], further: string[] = [];
  let count = 0;

  const look = (fields: Field[], body: string, depth: number): void => {
    if (depth > most.depth) throw loose();
    for (const { name, value } of fields) if (!(depth === 0 && shownElsewhere.has(name)) && !usual[name]?.test(value)) further.push(`${name}: ${inWords(value)}`);
    const type = withParameters(only(fields, "content-type") ?? "text/plain"), disposition = withParameters(only(fields, "content-disposition") ?? "");
    const encoding = (only(fields, "content-transfer-encoding") ?? "7bit").trim().toLowerCase(), isPlain = ["7bit", "8bit", "binary"].includes(encoding);
    if (!/^[\w.+-]+\/[\w.+-]+$/.test(type.value) || [...type.parameters.keys()].some((key) => /^(?:boundary|charset)\*/.test(key))) throw loose();
    if (type.value.startsWith("multipart/")) {
      const boundary = type.parameters.get("boundary") ?? "";
      if (!isPlain || !/^[ -~]{0,69}[!-~]$/.test(boundary)) throw loose();
      const inside = partsOf(body, boundary);
      aside.push(...inside.aside.map((text) => decoded(Buffer.from(text, "latin1"), "utf-8").trim()).filter(Boolean));
      for (const part of inside.parts) { const { fields: its, body: rest } = split(part); look(its, rest, depth + 1); }
      return;
    }
    if (++count > most.parts) throw loose();
    if (!isPlain && encoding !== "base64" && encoding !== "quoted-printable") throw loose();
    const content = encoding === "base64" ? fromBase64(body) : encoding === "quoted-printable" ? fromQuoted(body.replace(/=[ \t]*\r\n/g, "")) : Buffer.from(body, "latin1");
    const names = namesOf(type, disposition), html = type.value === "text/html";
    if ((html || type.value === "text/plain") && !names.length && ["", "inline"].includes(disposition.value)) {
      const text = decoded(content, type.parameters.get("charset") ?? "utf-8").replaceAll("\r\n", "\n");
      texts.push({ html, text: html ? text : text.trimEnd() });
      return;
    }
    const [name = `part ${count} (${type.value})`, ...others] = names;
    files.push({ name: [name, ...others.map((other) => `also called ${other}`)].join(", "), bytes: content.length });
  };

  const { fields, body } = split(source);
  look(fields, body, 0);
  const list = (name: string) => people(only(fields, name) ?? "");
  const [from, second] = list("from");
  if (!from || second) throw unclear("needs exactly one sender");
  return {
    from, to: list("to"), cc: list("cc"), bcc: fields.filter(({ name }) => name === "bcc").flatMap(({ value }) => people(value)), replyTo: list("reply-to"), subject: inWords(only(fields, "subject") ?? ""),
    texts, files, aside, further, outgoing: Buffer.from(`${fields.filter(({ name }) => name !== "bcc").map(({ raw }) => raw).join("")}\r\n${body}`, "latin1"),
  };
}

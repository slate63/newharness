import { createHash } from "node:crypto";
import { closeSync, fsyncSync, ftruncateSync, mkdirSync, openSync, readdirSync, readFileSync, readSync, renameSync, rmSync, writeSync } from "node:fs";
import { join } from "node:path";
import type { HolderProblem } from "@newharness/protocol/holder";

export type Outcome = { ok: boolean; value: unknown; problem?: HolderProblem; message?: string };
/** `whole`: a file with all that a command printed or a file holds, when that is more than its result carries. */
export type Kept = Outcome & { whole?: string };
type Entry = { at: number; length: number; bytes: number; whole: boolean };

const mostResults = 200;
const mostBytes = 64 * 1024 * 1024;
/** Lines of results that are gone make the file no longer than this before it is written anew. */
const mostWaste = 8 * 1024 * 1024;
const interrupted: Outcome = { ok: false, value: null, problem: "interrupted", message: "This was begun, and the computer stopped before it had ended. What it did is unknown." };

/** Writes all of it, and has it on the disk before it returns. */
function append(file: number, content: string | Uint8Array): number {
  const bytes = typeof content === "string" ? Buffer.from(content) : content;
  for (let done = 0; done < bytes.length;) done += writeSync(file, bytes, done);
  fsyncSync(file);
  return bytes.length;
}
function syncFolder(folder: string): void {
  // Windows refuses this for a folder.
  if (process.platform === "win32") return;
  const opened = openSync(folder, "r");
  try { fsyncSync(opened); } finally { closeSync(opened); }
}

/**
 * The numbers of the calls for one folder, and their results until the server has them. A number is written down before its call begins, so that no
 * call is ever carried out twice, whatever ends in between.
 */
export class Ledger {
  readonly folderId: string;
  readonly #folder: string;
  readonly #name: string;
  #last = 0;
  #size = 0;
  #live = 0;
  #begun = new Set<number>();
  #results = new Map<number, Entry>();

  /** `folder` is the one for all ledgers of this computer. */
  constructor(folder: string, folderId: string) {
    this.folderId = folderId;
    this.#folder = folder;
    this.#name = createHash("sha256").update(folderId).digest("hex");
    this.#read();
  }
  get #file(): string { return join(this.#folder, `${this.#name}.jsonl`); }
  #wholeOf(n: number): string { return join(this.#folder, `${this.#name}.${n}.txt`); }

  /** The highest number seen. */
  get last(): number { return this.#last; }

  /** "new": it may begin. "begun": it runs, or its result could not be kept. "gone": it is older than the last one, and nothing is known of it any more. */
  find(n: number): "new" | "begun" | "gone" | Kept {
    const entry = this.#results.get(n);
    if (entry) return { ...this.#resultAt(entry), ...(entry.whole ? { whole: this.#wholeOf(n) } : {}) };
    if (this.#begun.has(n)) return "begun";
    return n > this.#last ? "new" : "gone";
  }
  /** Throws when it cannot be written down. The call must not begin then. */
  begin(n: number): void {
    if (n <= this.#last) throw new Error(`The number ${n} was seen before.`);
    this.#write(`${JSON.stringify({ begin: n })}\n`);
    this.#last = n;
    this.#begun.add(n);
  }
  /** Writes a number down for a call that is never asked for again and whose result nobody needs later. Nothing more is written for it. */
  pass(n: number): void {
    if (n <= this.#last) throw new Error(`The number ${n} was seen before.`);
    this.#write(`${JSON.stringify({ last: n })}\n`);
    this.#last = n;
    if (this.#size > this.#live + mostWaste) this.#rewrite();
  }
  /** `whole` is all that a command printed, or the bytes of a file. The oldest results make room for a new one. */
  finish(n: number, outcome: Outcome, whole?: string | Uint8Array): void {
    if (!this.#begun.has(n)) return;
    let extra = 0;
    if (whole !== undefined) {
      const opened = openSync(this.#wholeOf(n), "w", 0o600);
      try { extra = append(opened, whole); } finally { closeSync(opened); }
    }
    const at = this.#size;
    const length = this.#write(`${JSON.stringify({ end: n, outcome, ...(whole === undefined ? {} : { whole: extra }) })}\n`);
    this.#begun.delete(n);
    this.#keep(n, { at, length, bytes: length + extra, whole: whole !== undefined });
    const oldest = [...this.#results.keys()].sort((a, b) => a - b);
    while (this.#results.size > 1 && (this.#results.size > mostResults || this.#live > mostBytes)) this.ack(oldest.shift() as number);
  }
  /** The server has the result, or it is pushed out. */
  ack(n: number): void {
    if (!this.#results.has(n)) return;
    this.#write(`${JSON.stringify({ ack: n })}\n`);
    this.#drop(n);
    if (this.#size > this.#live + mostWaste) this.#rewrite();
  }
  /** Forgets the folder and its numbers. */
  forget(): void {
    for (const n of [...this.#results.keys()]) this.#drop(n);
    rmSync(this.#file, { force: true });
    this.#last = 0;
    this.#size = 0;
    this.#begun.clear();
  }

  #keep(n: number, entry: Entry): void { this.#results.set(n, entry); this.#live += entry.bytes; }
  #drop(n: number): void {
    const entry = this.#results.get(n);
    if (!entry) return;
    this.#results.delete(n);
    this.#live -= entry.bytes;
    if (entry.whole) rmSync(this.#wholeOf(n), { force: true });
  }
  #resultAt({ at, length }: Entry): Outcome {
    const opened = openSync(this.#file, "r");
    try {
      const bytes = Buffer.alloc(length);
      for (let done = 0; done < length;) {
        const read = readSync(opened, bytes, done, length - done, at + done);
        if (read === 0) throw new Error("A result in the ledger is cut short.");
        done += read;
      }
      return (JSON.parse(bytes.toString("utf8")) as { outcome: Outcome }).outcome;
    } finally { closeSync(opened); }
  }
  #write(line: string): number {
    const opened = openSync(this.#file, "a", 0o600);
    try {
      if (this.#size === 0) { this.#size = append(opened, this.#head()); syncFolder(this.#folder); }
      const length = append(opened, line);
      this.#size += length;
      return length;
    } catch (error) {
      // Half a line would spoil the next one.
      ftruncateSync(opened, this.#size);
      throw error;
    } finally { closeSync(opened); }
  }

  /** The first line of the file. It names the folder, because the file's own name does not. */
  #head(): string { return `${JSON.stringify({ folder: this.folderId, last: this.#last })}\n`; }

  #read(): void {
    let bytes: Buffer;
    try { bytes = readFileSync(this.#file); } catch (error) { if ((error as NodeJS.ErrnoException).code === "ENOENT") return; throw error; }
    let at = 0;
    for (let end = bytes.indexOf(10); end >= 0; end = bytes.indexOf(10, at)) {
      const line = bytes.toString("utf8", at, end), length = end + 1 - at;
      let entry: { folder?: string; last?: number; begin?: number; end?: number; whole?: number; ack?: number };
      try { entry = JSON.parse(line) as typeof entry; } catch { entry = {}; }
      this.#last = Math.max(this.#last, entry.last ?? 0, entry.begin ?? 0, entry.end ?? 0);
      if (entry.begin !== undefined) this.#begun.add(entry.begin);
      if (entry.end !== undefined) { this.#begun.delete(entry.end); this.#keep(entry.end, { at, length, bytes: length + (entry.whole ?? 0), whole: entry.whole !== undefined }); }
      if (entry.ack !== undefined) this.#drop(entry.ack);
      at += length;
    }
    // Whatever was cut short at the end is left out, or the next line would be glued to it.
    this.#rewrite();
    for (const n of [...this.#begun].sort((a, b) => a - b)) { rmSync(this.#wholeOf(n), { force: true }); this.finish(n, interrupted); }
  }
  /** Leaves out what is no longer needed. */
  #rewrite(): void {
    const begun = [...this.#begun].map((n) => `${JSON.stringify({ begin: n })}\n`).join("");
    const results = [...this.#results].map(([n, entry]) => ({ n, entry, line: JSON.stringify({ end: n, outcome: this.#resultAt(entry), ...(entry.whole ? { whole: entry.bytes - entry.length } : {}) }) }));
    const making = `${this.#file}.new`;
    const opened = openSync(making, "w", 0o600);
    let at = 0;
    const moved: [number, Entry][] = [];
    try {
      at += append(opened, this.#head() + begun);
      for (const { n, entry, line } of results) {
        const length = Buffer.byteLength(line) + 1;
        moved.push([n, { at, length, bytes: length + entry.bytes - entry.length, whole: entry.whole }]);
        at += append(opened, `${line}\n`);
      }
    } finally { closeSync(opened); }
    renameSync(making, this.#file);
    syncFolder(this.#folder);
    this.#results = new Map();
    this.#live = 0;
    for (const [n, entry] of moved) this.#keep(n, entry);
    this.#size = at;
  }
}

/** The ledgers of all folders this computer has had a call for. */
export class Ledgers {
  readonly #folder: string;
  readonly #ledgers = new Map<string, Ledger>();
  constructor(folder: string) {
    this.#folder = folder;
    mkdirSync(folder, { recursive: true, mode: 0o700 });
    for (const name of readdirSync(folder)) {
      if (!name.endsWith(".jsonl")) { if (name.endsWith(".new")) rmSync(join(folder, name), { force: true }); continue; }
      const bytes = readFileSync(join(folder, name));
      const end = bytes.indexOf(10);
      // It was cut short before the first call began.
      if (end < 0) { rmSync(join(folder, name)); continue; }
      let folderId: unknown;
      try { folderId = (JSON.parse(bytes.toString("utf8", 0, end)) as { folder?: unknown }).folder; } catch { /* said below */ }
      if (typeof folderId !== "string") throw new Error(`The list of calls ${join(folder, name)} is damaged.`);
      this.#ledgers.set(folderId, new Ledger(folder, folderId));
    }
  }
  of(folderId: string): Ledger {
    let ledger = this.#ledgers.get(folderId);
    if (!ledger) this.#ledgers.set(folderId, (ledger = new Ledger(this.#folder, folderId)));
    return ledger;
  }
  /** Undefined for a folder that no call came for. */
  known(folderId: string): Ledger | undefined { return this.#ledgers.get(folderId); }
  last(): Record<string, number> { return Object.fromEntries([...this.#ledgers].map(([folderId, { last }]) => [folderId, last])); }
  forget(folderId: string): void { this.#ledgers.get(folderId)?.forget(); this.#ledgers.delete(folderId); }
}

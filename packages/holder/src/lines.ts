import { closeSync, fsyncSync, fstatSync, openSync, readFileSync, renameSync, truncateSync, writeSync } from "node:fs";
import { dirname } from "node:path";

/** Writes all of it, and has it on the disk before it returns. */
export function append(file: number, content: string | Uint8Array): number {
  const bytes = typeof content === "string" ? Buffer.from(content) : content;
  for (let done = 0; done < bytes.length;) done += writeSync(file, bytes, done);
  fsyncSync(file);
  return bytes.length;
}
export function syncFolder(folder: string): void {
  // Windows refuses this for a folder.
  if (process.platform === "win32") return;
  const opened = openSync(folder, "r");
  try { fsyncSync(opened); } finally { closeSync(opened); }
}

/** What stands in a file of lines, and how far it goes. What was cut short at the end, and a line that is no JSON, is passed over. */
export function readLines(file: string): { lines: unknown[]; end: number } {
  let bytes: Buffer;
  try { bytes = readFileSync(file); } catch (error) { if ((error as NodeJS.ErrnoException).code === "ENOENT") return { lines: [], end: 0 }; throw error; }
  const lines: unknown[] = [];
  let at = 0;
  for (let end = bytes.indexOf(10); end >= 0; end = bytes.indexOf(10, at)) {
    try { lines.push(JSON.parse(bytes.toString("utf8", at, end))); } catch { /* Said above. */ }
    at = end + 1;
  }
  return { lines, end: at };
}

/** A file to which one process adds lines of JSON. The folder it lies in must be there. */
export class LineFile {
  readonly #file: string;
  /** Where the last whole line ends. */
  #end = 0;
  constructor(file: string) { this.#file = file; }
  read(): unknown[] { const { lines, end } = readLines(this.#file); this.#end = end; return lines; }
  /** `lasting`: it is on the disk when this returns. Throws when it cannot be written, and then nothing of it is there. */
  add(line: unknown, { lasting }: { lasting: boolean }): void {
    const opened = openSync(this.#file, "a", 0o600);
    try {
      // Half a line would spoil this one. By its name, because Windows shortens no file that was opened for adding.
      if (fstatSync(opened).size !== this.#end) truncateSync(this.#file, this.#end);
      const bytes = Buffer.from(`${JSON.stringify(line)}\n`);
      try { for (let done = 0; done < bytes.length;) done += writeSync(opened, bytes, done); if (lasting) fsyncSync(opened); } catch (error) { truncateSync(this.#file, this.#end); throw error; }
      const isNew = this.#end === 0;
      this.#end += bytes.length;
      if (isNew && lasting) syncFolder(dirname(this.#file));
    } finally { closeSync(opened); }
  }
  /** Puts these in the place of all lines. A sudden end leaves the old ones or the new ones. */
  replace(lines: readonly unknown[]): void {
    const making = `${this.#file}.new`;
    const opened = openSync(making, "w", 0o600);
    let end: number;
    try { end = append(opened, lines.map((line) => `${JSON.stringify(line)}\n`).join("")); } finally { closeSync(opened); }
    renameSync(making, this.#file);
    syncFolder(dirname(this.#file));
    this.#end = end;
  }
}

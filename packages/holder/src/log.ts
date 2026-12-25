import { randomUUID } from "node:crypto";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import type { HolderProblem } from "@newharness/protocol/holder";
import { z } from "zod";
import { LineFile } from "./lines.ts";
import { seen } from "./names.ts";

/** How a call ended. "begun": it runs, or the app ended before it did. */
export type LoggedResult = "begun" | "done" | HolderProblem;
/** One call, for the list that a person sees. `what` is the kind of the call as the protocol names it, or `putBack` for what the person did here. */
export type LoggedCall = { id: string; folderId: string; at: number; what: string; path: string; result: LoggedResult };

const day = 86_400_000;
const keptDays = 30;
const mostEntries = 5000;
/** Lines that count no more, before the file is written anew. */
const mostWaste = 5000;
const Begin = z.object({ id: z.string(), folderId: z.string(), at: z.number(), what: z.string(), path: z.string(), result: z.string() });
const End = z.object({ end: z.string(), result: z.string() });

/**
 * Every call for a linked folder that was carried out or refused, the oldest first. It holds paths and results: never what a file holds, a command, or
 * the words of anybody. For all folders of this computer, and for one process.
 */
export class CallLog {
  readonly #file: LineFile;
  #entries = new Map<string, LoggedCall>();
  #lines = 0;

  /** `folder` is the app's own. */
  constructor(folder: string) {
    mkdirSync(folder, { recursive: true, mode: 0o700 });
    this.#file = new LineFile(join(folder, "log.jsonl"));
    for (const line of this.#file.read()) {
      this.#lines++;
      const { data: end } = End.safeParse(line), { data: entry } = Begin.safeParse(line);
      if (entry) this.#entries.set(entry.id, entry as LoggedCall);
      else if (end) { const its = this.#entries.get(end.end); if (its) its.result = end.result as LoggedResult; }
    }
    this.#forgetOld();
  }

  /** Written before the call begins, so that one that was cut short is in the list too. Throws when it cannot be written; the entry counts all the same until the app ends. */
  begin(folderId: string, what: string, path = "", result: LoggedResult = "begun"): string {
    const entry: LoggedCall = { id: randomUUID(), folderId, at: Date.now(), what: seen(what).slice(0, 40), path: seen(path).slice(0, 1000), result };
    this.#entries.set(entry.id, entry);
    this.#forgetOld();
    this.#add(entry);
    return entry.id;
  }
  end(id: string, result: LoggedResult): void {
    const entry = this.#entries.get(id);
    if (!entry) return;
    entry.result = result;
    this.#add({ end: id, result });
  }
  /** Of one folder, or of all. */
  entries(folderId?: string): LoggedCall[] {
    this.#forgetOld();
    return [...this.#entries.values()].filter((entry) => folderId === undefined || entry.folderId === folderId).map((entry) => ({ ...entry }));
  }

  #forgetOld(): void {
    const oldest = Date.now() - keptDays * day;
    for (const [id, { at }] of this.#entries) if (this.#entries.size > mostEntries || at < oldest) this.#entries.delete(id); else break;
  }
  #add(line: unknown): void {
    if (this.#lines > this.#entries.size + mostWaste) { this.#file.replace([...this.#entries.values()]); this.#lines = this.#entries.size; return; }
    this.#file.add(line, { lasting: false });
    this.#lines++;
  }
}

import { lstatSync, readdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { z } from "zod";
import { removeTemporary } from "../workspace/files.ts";

const Note = z.object({ folder: z.string(), path: z.string() });
type Note = z.infer<typeof Note>;

/**
 * Which temporary files the server has in offered folders. Each is written down in the server's own data before it is made and struck out when it
 * is gone, so that one which a crash left behind is known for certain to be the server's. Nothing else in such a folder is ever tidied up.
 */
export class TemporaryNotes {
  readonly #file: string;
  readonly #root: string;
  readonly #now = new Map<string, Note>();
  /** From before this start; read when first needed. */
  #left: Note[] | undefined;
  constructor(dataDir: string, offeredDir: string) { this.#file = join(dataDir, "offered-temporary.json"); this.#root = offeredDir; }

  /** Throws when it cannot be written down, and then the file must not be made. */
  note(folder: string, path: string, there: boolean): void {
    const key = JSON.stringify([folder, path]);
    if (there) {
      this.#now.set(key, { folder, path });
      try { this.#save(); } catch (error) { this.#now.delete(key); throw error; }
      return;
    }
    this.#now.delete(key);
    this.#saveIfPossible();
  }
  /** Removes what a crash left behind. What lies in a folder that is away, or cannot be removed now, waits for another start. */
  clear(): void {
    const before = this.#before();
    if (!before.length) return;
    this.#left = before.filter(({ folder, path }) => {
      try {
        const host = join(this.#root, folder);
        // Only a folder right below the place where they are mounted.
        if (/^\.{0,2}$|\//.test(folder) || !lstatSync(host, { throwIfNoEntry: false })?.isDirectory()) return true;
        // Where a disk is away, the empty folder it is mounted on can still be seen.
        return !readdirSync(host).length || !removeTemporary(host, path);
      } catch { return true; }
    });
    this.#saveIfPossible();
  }
  /** After something is gone. A note too many does no harm: there is no file of that name any more. */
  #saveIfPossible(): void { try { this.#save(); } catch { /* The next one that is saved leaves it out. */ } }
  #before(): Note[] {
    if (!this.#left) try { this.#left = z.array(Note).parse(JSON.parse(readFileSync(this.#file, "utf8"))); } catch { this.#left = []; }
    return this.#left;
  }
  #save(): void {
    const text = JSON.stringify([...this.#before(), ...this.#now.values()]);
    writeFileSync(`${this.#file}.new`, text, { mode: 0o600, flush: true });
    renameSync(`${this.#file}.new`, this.#file);
  }
}

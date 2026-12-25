import { isAbsolute } from "node:path";
import { fileURLToPath } from "node:url";
import type { Note, Opened } from "./bridge-shapes.ts";
import { looksLikeLink, readLink } from "./links.ts";
import { largestFile, lookAt, readChosen } from "./opened-files.ts";

/**
 * What was opened with the app waits here until the server's page takes it, which it does only once somebody is signed in. Files are looked at when they
 * come and read when they are taken, one after the other.
 */

const mostFiles = 20;
/** The page holds all of them in memory. */
const largestTogether = largestFile;
/** Whoever signs in later than this may be somebody else. */
const longestWait = 10 * 60_000;
/** So many links within a minute do something. Those beyond count as well, so a page that calls one after the other is soon not heard at all. */
const mostLinks = 5;
const minute = 60_000;
/** Some systems give the files of one drop one by one. */
const together = 200;

/** What a start of the app was given: one link, or files. */
export type Given = { link: string } | { files: string[] };

/**
 * Reads the words that a start was given, without those that belong to Electron. Only on macOS do links and files come another way. No word is taken for
 * a switch. Undefined when something stands beside a link: whoever wrote the link could have put it there, so such a start is given up.
 */
export function readWords(words: string[]): Given | undefined {
  const link = words.find(looksLikeLink);
  if (link !== undefined) return words.every((each) => each === link || each === "--") ? { link } : undefined;
  return { files: words.flatMap((each) => pathIn(each) ?? []) };
}
function pathIn(word: string): string | undefined {
  if (!/^file:/i.test(word)) return isAbsolute(word) ? word : undefined;
  try { return fileURLToPath(word); } catch { return undefined; }
}
/** The same from another start of the app, which may be another version of it. */
export function readGiven(value: unknown): Given | undefined {
  if (typeof value !== "object" || value === null) return undefined;
  const { link, files } = value as Record<string, unknown>;
  if (typeof link === "string") return { link };
  return Array.isArray(files) && files.every((each) => typeof each === "string" && isAbsolute(each)) ? { files: files as string[] } : undefined;
}

export type Surroundings = {
  /** Tells the page that something waits. */
  tell: () => void;
  /** Brings the window to the front. */
  show: () => void;
  /** Asks the person whether this computer is to be connected. Gives why it could not be asked, if so. */
  connect: (join: string) => Promise<Note | undefined>;
};
type Waiting = { since: number } & ({ item: Opened } | { file: ReturnType<typeof lookAt> });

export class Inbox {
  #waiting: Waiting[] = [];
  #around: Surroundings | undefined;
  #join: string | undefined;
  #isAsking = false;
  #noQuestionBefore = 0;
  #links: number[] = [];
  /** Another one each time it is emptied, so that a file that is being read then is not given any more. */
  #turn = {};
  /** Bytes given to the page since nothing was waiting. */
  #given = 0;
  #soon: ReturnType<typeof setTimeout> | undefined;

  /** Once there is a window. */
  open(around: Surroundings): void {
    this.#around = around;
    if (this.#waiting.length) this.#tellSoon();
    const join = this.#join;
    this.#join = undefined;
    if (join !== undefined) void this.#connect(join);
  }

  /** Somebody started the app once more, with nothing to open. */
  show(): void { this.#around?.show(); }
  add(given: Given): void {
    if ("link" in given) this.#addLink(given.link); else this.#addFiles(given.files);
  }

  #addLink(text: string): void {
    const now = performance.now();
    this.#links = [...this.#links.filter((each) => now - each < minute), now].slice(-mostLinks - 1);
    const link = this.#links.length > mostLinks ? null : readLink(text);
    if (!link) return;
    if ("connect" in link) return void this.#connect(link.connect);
    // Only the last link counts, so that many leave one draft and not a row of them.
    this.#waiting = this.#waiting.filter((each) => !("item" in each) || each.item.kind === "note");
    this.#put({ item: "open" in link ? { kind: "conversation", id: link.open } : { kind: "text", text: link.compose } });
  }

  #addFiles(paths: string[]): void {
    const room = mostFiles - this.#waiting.filter((each) => "file" in each).length;
    for (const path of paths.slice(0, Math.max(0, room))) this.#put({ file: lookAt(path) });
    if (paths.length > room) this.#note("too-many");
  }

  /** One of each kind is enough. */
  #note(note: Note): void {
    if (!this.#waiting.some((each) => "item" in each && each.item.kind === "note" && each.item.note === note)) this.#put({ item: { kind: "note", note } });
  }
  #put(what: { item: Opened } | { file: ReturnType<typeof lookAt> }): void {
    this.#waiting.push({ since: performance.now(), ...what });
    this.#tellSoon();
  }
  #tellSoon(): void {
    clearTimeout(this.#soon);
    this.#soon = setTimeout(() => { this.#around?.tell(); this.#around?.show(); }, together);
  }

  /** One question at a time. After it the next link has to wait, or a page could ask again and again until somebody gives in. */
  async #connect(join: string): Promise<void> {
    if (!this.#around) { this.#join = join; return; }
    if (this.#isAsking || performance.now() < this.#noQuestionBefore) return;
    this.#isAsking = true;
    try {
      const note = await this.#around.connect(join);
      if (note) this.#note(note);
    } finally {
      this.#isAsking = false;
      this.#noQuestionBefore = performance.now() + minute;
    }
  }

  #dropOld(): void {
    const from = performance.now() - longestWait, fresh = this.#waiting.filter(({ since }) => since >= from);
    if (fresh.length === this.#waiting.length) return;
    this.#waiting = fresh;
    this.#note("late");
  }
  isWaiting(): boolean {
    this.#dropOld();
    return this.#waiting.length > 0;
  }

  empty(): void {
    this.#waiting = [];
    this.#turn = {};
  }

  /** The next thing for the page, or null when there is nothing more. Whatever becomes of it, it is not given again. */
  async take(): Promise<Opened | null> {
    this.#dropOld();
    const next = this.#waiting.shift();
    if (!next) { this.#given = 0; return null; }
    if ("item" in next) return next.item;
    const turn = this.#turn, file = await next.file;
    if (turn !== this.#turn) return null;
    if ("note" in file) return { kind: "note", ...file };
    if (this.#given + file.size > largestTogether) return { kind: "note", note: "too-large", name: file.name };
    this.#given += file.size;
    const read = await readChosen(file);
    if (turn !== this.#turn) return null;
    return "bytes" in read ? { kind: "file", name: file.name, bytes: read.bytes } : { kind: "note", ...read };
  }
}

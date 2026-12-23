import { findColours } from "./colour-queue.ts";
import type { Mark } from "./marks.ts";

/** How often a text that is still being written gets new colours, and how much of it. */
const pause = 300;
const mostWhileGrowing = 20_000;
const none: readonly Mark[] = [];

/** The colours found for a text. Without marks no colours could be found, and what grows out of that text is not tried again. */
type Known = { text: string; language: string; marks: Mark[] | null };
/** Every text that is on the page. */
const shown = new Set<Colouring>();
/** How long a text that has left the page can still hand on its colours. */
const handOver = 1000;

/** Keeps the colours of one text up to date, also while it is growing. It calls `changed` when there are new ones. */
export class Colouring {
  #known: Known | null = null;
  #asked: { text: string; language: string; drop: () => void } | null = null;
  #lastStart = -pause;
  #timer: ReturnType<typeof setTimeout> | undefined;
  #leaving: ReturnType<typeof setTimeout> | undefined;
  readonly #changed: () => void;
  constructor(changed: () => void) { this.#changed = changed; }

  /** The colours there are at this moment. */
  marks(text: string, language: string): readonly Mark[] {
    return this.#fitting(text, language)?.marks ?? none;
  }

  /** Finds the colours of a text, in place of the one before. */
  want(text: string, language: string, growing: boolean): void {
    clearTimeout(this.#leaving);
    clearTimeout(this.#timer);
    shown.add(this);
    const wanted = growing ? text.slice(0, mostWhileGrowing) : text;
    const known = this.#fitting(wanted, language);
    const isDone = !language || !wanted || known?.text === wanted || (known?.marks === null && wanted.startsWith(known.text));
    const asked = this.#asked;
    if (asked && !isDone && asked.language === language) {
      if (asked.text === wanted) return;
      // The beginning of a growing text is still of use, so the next part waits for it.
      if (growing && wanted.startsWith(asked.text)) return;
    }
    asked?.drop();
    this.#asked = null;
    if (isDone) return;
    const wait = growing ? this.#lastStart + pause - performance.now() : 0;
    if (wait > 0) this.#timer = setTimeout(() => this.#ask(wanted, language), wait);
    else this.#ask(wanted, language);
  }

  /** The text has left the page. */
  stop(): void {
    clearTimeout(this.#timer);
    this.#asked?.drop();
    this.#asked = null;
    this.#leaving = setTimeout(() => shown.delete(this), handOver);
  }

  #ask(text: string, language: string): void {
    this.#lastStart = performance.now();
    const asked = { text, language, drop: () => {} };
    this.#asked = asked;
    asked.drop = findColours(text, language, (marks) => {
      this.#asked = null;
      this.#known = { text, language, marks };
      this.#changed();
    });
  }

  /** A finished reply is drawn anew in place of the growing one. It takes over the colours that are on the page, or they would go out for a moment. */
  #fitting(text: string, language: string): Known | null {
    if (this.#known) return fits(this.#known, text, language) ? this.#known : null;
    for (const other of text ? shown : []) {
      const known = other.#known;
      if (known?.marks?.length && fits(known, text, language) && known.text.length > (this.#known?.text.length ?? 0)) this.#known = known;
    }
    return this.#known;
  }
}

/** Colours of the beginning still fit when more was written behind it, and those of a longer text when its end is gone, such as half a closing fence. */
const fits = (known: Known, text: string, language: string): boolean => known.language === language && (text.startsWith(known.text) || known.text.startsWith(text));

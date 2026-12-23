import { setTimeout as sleep } from "node:timers/promises";

/** How often those who wait look whether the folder is free. */
const everyMs = 500;
const longestMs = 10 * 60_000;

/**
 * Whose turn it is to change files in a folder that several conversations work in. A turn is never given back: it holds only while the piece of work
 * it was taken for goes on, so a stop, a failure or a restart leaves none behind. `workOf` gives an object that is the same for as long as a
 * conversation works without a pause, and undefined while it rests.
 */
export class FolderTurns {
  readonly #workOf: (conversationId: string) => object | undefined;
  readonly #held = new Map<string, { owner: string; work: object }>();
  /** By folder, those who wait, in the order they came. */
  readonly #waiting = new Map<string, object[]>();
  constructor(workOf: (conversationId: string) => object | undefined) { this.#workOf = workOf; }

  /** False when the turn did not come within `limitMs`; throws when stopped. `owner` is the conversation that a helper works for, else the conversation. `waiting` is called once if it does not come at once. */
  async take(name: string, owner: string, signal: AbortSignal, waiting: () => void, limitMs = longestMs): Promise<boolean> {
    signal.throwIfAborted();
    const place = {};
    if (this.#comes(name, owner, place)) return true;
    const line = this.#waiting.get(name) ?? [];
    this.#waiting.set(name, line);
    line.push(place);
    try {
      waiting();
      // Not by the clock of the day, which can be set.
      const until = performance.now() + limitMs;
      for (let left = limitMs; left > 0; left = until - performance.now()) {
        await sleep(Math.min(everyMs, left), undefined, { signal });
        if (this.#comes(name, owner, place)) return true;
      }
      return false;
    } finally {
      line.splice(line.indexOf(place), 1);
      if (!line.length) this.#waiting.delete(name);
    }
  }

  #comes(name: string, owner: string, place: object): boolean {
    const held = this.#held.get(name);
    if (held && this.#workOf(held.owner) === held.work) return held.owner === owner;
    const first = this.#waiting.get(name)?.[0];
    if (first && first !== place) return false;
    const work = this.#workOf(owner);
    if (work) this.#held.set(name, { owner, work }); else this.#held.delete(name);
    return true;
  }
}

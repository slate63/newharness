/** A number of places. Whoever finds none waits in the order of asking. */
class Places {
  #free: number;
  #waiting: (() => void)[] = [];
  constructor(free: number) { this.#free = free; }
  /** Resolves to what gives the place back. Fails with the signal's reason when that comes first. */
  take(signal: AbortSignal): Promise<() => void> {
    return new Promise((resolve, reject) => {
      if (signal.aborted) return void reject(signal.reason as Error);
      const left = () => { this.#waiting = this.#waiting.filter((each) => each !== enter); reject(signal.reason as Error); };
      const enter = () => {
        signal.removeEventListener("abort", left);
        let given = false;
        resolve(() => { if (given) return; given = true; const next = this.#waiting.shift(); if (next) next(); else this.#free++; });
      };
      if (this.#free > 0) { this.#free--; enter(); return; }
      this.#waiting.push(enter);
      signal.addEventListener("abort", left, { once: true });
    });
  }
}

/** In one folder one call that changes something runs at a time, and up to four that only read. */
export class FolderPlaces { readonly changing = new Places(1); readonly reading = new Places(4); }

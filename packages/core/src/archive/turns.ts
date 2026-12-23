type Waiting = { key: string; start: () => void };

/** Lets so much work go on at once, and only one piece of it for each key. The rest waits in the order it came, so nobody can take every place. */
export class Turns {
  readonly #most: number;
  readonly #running = new Set<string>();
  readonly #waiting = new Set<Waiting>();
  constructor(most: number) { this.#most = most; }

  /** Gives the function that ends the turn. Whoever stops waiting gets `refusal`. */
  async take(key: string, signal: AbortSignal, refusal: () => Error): Promise<() => void> {
    if (signal.aborted) throw refusal();
    const { promise, resolve, reject } = Promise.withResolvers<void>();
    const waiting: Waiting = { key, start: resolve };
    const leave = () => { if (this.#waiting.delete(waiting)) reject(refusal()); };
    signal.addEventListener("abort", leave, { once: true });
    this.#waiting.add(waiting);
    this.#next();
    try { await promise; } finally { signal.removeEventListener("abort", leave); }
    let isOver = false;
    return () => {
      if (isOver) return;
      isOver = true;
      this.#running.delete(key);
      this.#next();
    };
  }
  #next(): void {
    for (const waiting of this.#waiting) {
      if (this.#running.size >= this.#most) return;
      if (this.#running.has(waiting.key)) continue;
      this.#waiting.delete(waiting);
      this.#running.add(waiting.key);
      waiting.start();
    }
  }
}

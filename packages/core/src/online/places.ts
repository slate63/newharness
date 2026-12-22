type Waiting = { needs: ReadonlyMap<string, number>; go: () => void };

/** How much may happen at once, counted under several names. Whoever finds no place waits, and the first who can go on does. */
export class Places {
  readonly #taken = new Map<string, number>();
  readonly #waiting = new Set<Waiting>();

  /** Takes a place under each name, which has the given number of them. The answer gives them back. */
  async take(places: Record<string, number>, signal: AbortSignal): Promise<() => void> {
    signal.throwIfAborted();
    const needs = new Map(Object.entries(places));
    if (this.#fits(needs)) this.#count(needs, 1);
    else await new Promise<void>((resolve, reject) => {
      const stop = () => { this.#waiting.delete(waiting); reject(signal.reason as Error); };
      const waiting: Waiting = { needs, go: () => { signal.removeEventListener("abort", stop); resolve(); } };
      this.#waiting.add(waiting);
      signal.addEventListener("abort", stop, { once: true });
    });
    let held = true;
    return () => {
      if (!held) return;
      held = false;
      this.#count(needs, -1);
      for (const next of this.#waiting) if (this.#fits(next.needs)) { this.#waiting.delete(next); this.#count(next.needs, 1); next.go(); }
    };
  }

  #fits(needs: Waiting["needs"]): boolean { return [...needs].every(([name, most]) => (this.#taken.get(name) ?? 0) < most); }
  #count(needs: Waiting["needs"], change: number): void {
    for (const name of needs.keys()) {
      const now = (this.#taken.get(name) ?? 0) + change;
      if (now) this.#taken.set(name, now); else this.#taken.delete(name);
    }
  }
}

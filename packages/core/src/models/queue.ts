export type Priority = 0 | 1 | 2;
/** Chats first, then background jobs, then titles and summaries. */
export const priority = { interactive: 0, job: 1, utility: 2 } as const satisfies Record<string, Priority>;

type Waiting = { user: string; priority: Priority; order: number; start: () => void };

/** One model serves one person at a time. Within a priority, whoever was served longest ago goes next. */
export class ModelQueue {
  #busy = false;
  #order = 0;
  #lastUser: string | undefined;
  readonly #waiting: Waiting[] = [];
  readonly #served = new Map<string, number>();

  /** Resolves with a release function and whether the model last served somebody else. */
  acquire(user: string, level: Priority, signal?: AbortSignal): Promise<{ release: () => void; changedUser: boolean }> {
    return new Promise((resolve, reject) => {
      const abort = () => {
        const index = this.#waiting.indexOf(entry);
        if (index >= 0) this.#waiting.splice(index, 1);
        reject(signal?.reason instanceof Error ? signal.reason : new Error("Stopped."));
      };
      const entry: Waiting = {
        user, priority: level, order: this.#order++,
        start: () => {
          signal?.removeEventListener("abort", abort);
          this.#busy = true;
          this.#served.set(user, this.#order++);
          const changedUser = this.#lastUser !== undefined && this.#lastUser !== user;
          this.#lastUser = user;
          let released = false;
          resolve({ changedUser, release: () => { if (!released) { released = true; this.#busy = false; this.#next(); } } });
        },
      };
      if (signal?.aborted) return abort();
      signal?.addEventListener("abort", abort, { once: true });
      this.#waiting.push(entry);
      this.#next();
    });
  }
  get length(): number { return this.#waiting.length + (this.#busy ? 1 : 0); }

  #next(): void {
    if (this.#busy || !this.#waiting.length) return;
    this.#waiting.sort((a, b) => a.priority - b.priority || (this.#served.get(a.user) ?? -1) - (this.#served.get(b.user) ?? -1) || a.order - b.order);
    this.#waiting.shift()?.start();
  }
}

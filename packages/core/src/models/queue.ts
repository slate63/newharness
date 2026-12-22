export type Priority = 0 | 1 | 2;
/** Chats first, then background jobs, then titles and summaries. */
export const priority = { interactive: 0, job: 1, utility: 2 } as const satisfies Record<string, Priority>;

export type Lease = {
  release: () => void;
  /** The model last served somebody else, whose text may still be in its slots. */
  changedUser: boolean;
  /** Says that the slots are this person's now. Until then, or until the release, nobody else is started. */
  ready: () => void;
};
type Waiting = { user: string; priority: Priority; order: number; source: string; start: () => void };

/**
 * One model serves one person at a time, with as many of their requests at once as its capacity allows. Within a priority,
 * whoever was served longest ago goes next. Only the one whose turn it is can start: if that is another person, the
 * requests under way end first and no more are started before theirs.
 */
export class ModelQueue {
  #order = 0;
  #lastUser: string | undefined;
  /** Where each request under way came from. All of them are the last person's. */
  readonly #running = new Set<{ source: string }>();
  /** The first request after a change of person, until the slots are emptied. */
  #emptying: object | undefined;
  readonly #waiting: Waiting[] = [];
  readonly #served = new Map<string, number>();
  /** By source, because several connections can lead to the same model program. */
  readonly #capacity = new Map<string, number>();

  constructor(capacity = 1) { this.setCapacity(capacity); }

  /** Counts from the next start on. What is under way is never cut short. */
  setCapacity(capacity: number, source = ""): void {
    this.#capacity.set(source, capacity >= 1 ? Math.floor(capacity) : 1);
    this.#next();
  }

  /** Resolves when it is this request's turn. `source` is the connection it goes through. */
  acquire(user: string, level: Priority, signal?: AbortSignal, source = ""): Promise<Lease> {
    return new Promise((resolve, reject) => {
      const abort = () => {
        const index = this.#waiting.indexOf(entry);
        if (index >= 0) this.#waiting.splice(index, 1);
        reject(signal?.reason instanceof Error ? signal.reason : new Error("Stopped."));
        // It may have been the one that the others waited for.
        this.#next();
      };
      const entry: Waiting = {
        user, priority: level, order: this.#order++, source,
        start: () => {
          signal?.removeEventListener("abort", abort);
          const place = { source };
          this.#running.add(place);
          this.#served.set(user, this.#order++);
          const changedUser = this.#lastUser !== undefined && this.#lastUser !== user;
          this.#lastUser = user;
          if (changedUser) this.#emptying = place;
          const ready = () => { if (this.#emptying === place) { this.#emptying = undefined; this.#next(); } };
          resolve({ changedUser, ready, release: () => { if (this.#running.delete(place)) { if (this.#emptying === place) this.#emptying = undefined; this.#next(); } } });
        },
      };
      if (signal?.aborted) return abort();
      signal?.addEventListener("abort", abort, { once: true });
      this.#waiting.push(entry);
      this.#next();
    });
  }
  get length(): number { return this.#waiting.length + this.#running.size; }

  #next(): void {
    for (;;) {
      this.#waiting.sort((a, b) => a.priority - b.priority || (this.#served.get(a.user) ?? -1) - (this.#served.get(b.user) ?? -1) || a.order - b.order);
      const [first] = this.#waiting;
      if (!first || (this.#running.size && !this.#mayJoin(first))) return;
      this.#waiting.shift();
      first.start();
    }
  }
  #mayJoin({ user, source }: Waiting): boolean {
    // Connections to one program can differ, and then the smallest capacity among those in use counts.
    return !this.#emptying && user === this.#lastUser && this.#running.size < Math.min(...[source, ...[...this.#running].map((place) => place.source)].map((each) => this.#capacity.get(each) ?? 1));
  }
}

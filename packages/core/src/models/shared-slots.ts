import { clearSlots, type ModelEndpoint } from "@newharness/runtime";

/** Keeps one person's text on a backend apart from the next person's. A llama.cpp server remembers the last prompt in each of its slots. */
export class SharedSlots {
  /** Backends that have served more than one person and may still hold the earlier one's text. */
  readonly #mixed = new Set<string>();
  /** Connections whose program said it cannot empty a slot. One person's connection never decides for another's to the same address. */
  readonly #cannotErase = new Set<string>();

  /** Called with a place in the model's queue held, before each request. After a change of person the queue starts nobody else until this is done. */
  async enter(slot: string, endpoint: ModelEndpoint, changedUser: boolean): Promise<void> {
    if (!changedUser) return;
    this.#mixed.add(slot);
    // Any address may be a llama.cpp server, whatever it was saved as, so it is asked. One saved as llama.cpp is always asked.
    const key = `${endpoint.connection ?? ""} ${endpoint.baseUrl}`;
    if (endpoint.kind !== "llamacpp" && this.#cannotErase.has(key)) return;
    if ((await clearSlots(endpoint)) === "unsupported") this.#cannotErase.add(key);
  }
  /** Cached counts tell how much of a text a backend has seen before. On one that others use too, that could be their text. */
  showsCache(slot: string): boolean { return !this.#mixed.has(slot); }
}

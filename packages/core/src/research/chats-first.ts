import type { ModelRef } from "@newharness/protocol";
import type { Engine } from "../conversation/engine.ts";
import type { Connections, ResolvedModel } from "../models/connections.ts";
import { priority } from "../models/queue.ts";
import type { UserSpace } from "../users/space.ts";
import type { Clock } from "./run.ts";

/** So long after a message or a reply the person may go on with the chat, and the model should still have it in its memory. */
const pause = 45_000;
/** A piece waits no longer than this for a chat to come to rest. */
const longest = 5 * 60_000;

/** Lets the chats of everybody go before research at the same model. */
export class ChatsFirst {
  readonly #engine: Engine;
  readonly #connections: Connections;
  readonly #clock: Clock;
  /** When each model last had a message or a reply of a chat. */
  readonly #heard = new Map<string, number>();
  /** Pieces that wait for their place at a model. */
  readonly #queued = new Set<{ model: string; giveUp: AbortController }>();
  constructor(engine: Engine, connections: Connections, clock: Clock) { this.#engine = engine; this.#connections = connections; this.#clock = clock; }

  /** Something was said in a chat that somebody follows. Whoever waits in the queue would get the place right after the reply, so it steps back. */
  heard(space: UserSpace, conversationId: string): void {
    if (this.#engine.levelOf(conversationId) !== priority.interactive) return;
    // The one that answered, and the one that answers next.
    for (const ref of [this.#engine.modelInUse(space, conversationId), this.#engine.shownModel(space, conversationId)]) {
      const host = ref && this.#connections.host(space.id, ref);
      if (!host) continue;
      const model = `${host} ${this.#connections.inUse(space.id, ref).model}`;
      this.#heard.set(model, this.#clock.now());
      for (const each of this.#queued) if (each.model === model) each.giveUp.abort(new Error("A chat goes first."));
    }
  }

  /** Calls `work` with a place at the model. One piece takes one place, so a chat waits for one piece at most. */
  async withPlace<T>(space: UserSpace, ref: ModelRef, signal: AbortSignal, work: (model: ResolvedModel) => Promise<T>): Promise<T> {
    const model = await this.#connections.resolve(space.id, ref);
    const key = `${model.queueKey} ${model.ref.model}`;
    const latest = this.#clock.now() + longest;
    for (;;) {
      const from = Math.min(latest, (this.#heard.get(key) ?? -pause) + pause);
      // Something may be said meanwhile, so it looks again.
      if (from > this.#clock.now()) { await this.#clock.until(from, signal); continue; }
      const entry = { model: key, giveUp: new AbortController() };
      if (this.#clock.now() < latest) this.#queued.add(entry);
      const state: { begun?: boolean; result?: T } = {};
      try {
        await this.#engine.withModel(model, space, AbortSignal.any([signal, entry.giveUp.signal]), async () => {
          this.#queued.delete(entry);
          state.begun = true;
          state.result = await work(model);
        }, priority.job);
        return state.result as T;
      } catch (error) {
        if (signal.aborted || state.begun || !entry.giveUp.signal.aborted) throw error;
      } finally { this.#queued.delete(entry); }
    }
  }
}

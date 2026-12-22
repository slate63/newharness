import type { PushedEvent } from "@newharness/protocol";

export type Listener = {
  userId: string;
  sessionId: string;
  /** Conversations, and helpers in them, that this browser has open; it alone gets their live events. */
  open: Set<string>;
  send: (event: PushedEvent) => void;
};

/** Trouble with one browser must not stop the work that made the event. */
function deliver(listener: Listener, event: PushedEvent): void { try { listener.send(event); } catch { /* it catches up from the record when it asks again */ } }

/** Delivers events to the browsers of one person. There is deliberately no way to send to a conversation without naming its owner. */
export class Bus {
  readonly #listeners = new Set<Listener>();
  add(listener: Listener): () => void { this.#listeners.add(listener); return () => this.#listeners.delete(listener); }
  toUser(userId: string, event: PushedEvent): void { for (const l of this.#listeners) if (l.userId === userId) deliver(l, event); }
  toOpen(userId: string, conversationId: string, event: PushedEvent): void {
    for (const l of this.#listeners) if (l.userId === userId && l.open.has(conversationId)) deliver(l, event);
  }
  /** Nothing more will come for this; browsers that had it open need not say so. */
  forget(userId: string, id: string): void { for (const l of this.#listeners) if (l.userId === userId) l.open.delete(id); }
  toEveryone(event: PushedEvent): void { for (const l of this.#listeners) deliver(l, event); }
  /** The conversations a person has open in any browser. */
  openFor(userId: string): Set<string> { return new Set([...this.#listeners].flatMap((l) => (l.userId === userId ? [...l.open] : []))); }
  isOpen(userId: string, conversationId: string): boolean { return [...this.#listeners].some((l) => l.userId === userId && l.open.has(conversationId)); }
}

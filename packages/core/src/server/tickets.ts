import { randomBytes } from "node:crypto";
import type { Readable } from "node:stream";

export type TicketContent = { name: string; mediaType: string; open: () => Readable | string | Buffer | Promise<Readable | string | Buffer> };

/** One-time links for downloads. Each belongs to the person who asked and lasts a minute. */
export class Tickets {
  readonly #open = new Map<string, { userId: string; expires: number; content: TicketContent }>();
  issue(userId: string, content: TicketContent): { ticket: string } {
    const at = Date.now();
    for (const [key, entry] of this.#open) if (entry.expires < at) this.#open.delete(key);
    const ticket = randomBytes(24).toString("base64url");
    this.#open.set(ticket, { userId, expires: at + 60_000, content });
    return { ticket };
  }
  take(ticket: string, userId: string): TicketContent | undefined {
    const entry = this.#open.get(ticket);
    if (!entry || entry.userId !== userId || entry.expires < Date.now()) return undefined;
    this.#open.delete(ticket);
    return entry.content;
  }
}

import { randomBytes } from "node:crypto";
import type { ServerResponse } from "node:http";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { UserError } from "../errors.ts";

/** With `bytes` the browser is told the length, and gets exactly that much or a download that failed. */
export type DownloadBody = Readable | string | Buffer | { body: Readable; bytes: number };
export type TicketContent = {
  name: string; mediaType: string; open: () => DownloadBody | Promise<DownloadBody>;
  /** Called once: when the ticket ran out unopened, or when its download has ended, however it did. One that went well is done before the browser learns that it has everything, so that it can ask for the next at once. */
  done?: () => void;
};

const lifetimeMs = 60_000;
/** A download that takes nothing for so long is ended. */
const quietMs = 600_000;
const pieceBytes = 65_536;

/** One-time links for downloads. Each belongs to the person who asked and lasts a minute. */
export class Tickets {
  readonly #open = new Map<string, { userId: string; expires: number; content: TicketContent; timer: NodeJS.Timeout }>();
  issue(userId: string, content: TicketContent): { ticket: string } {
    const ticket = randomBytes(24).toString("base64url");
    const timer = setTimeout(() => { this.#open.delete(ticket); content.done?.(); }, lifetimeMs).unref();
    this.#open.set(ticket, { userId, expires: Date.now() + lifetimeMs, content, timer });
    return { ticket };
  }
  /** Whoever takes it calls `done` in the end, which `sendDownload` does. */
  take(ticket: string, userId: string): TicketContent | undefined {
    const entry = this.#open.get(ticket);
    if (!entry || entry.userId !== userId || entry.expires < Date.now()) return undefined;
    clearTimeout(entry.timer);
    this.#open.delete(ticket);
    return entry.content;
  }
}

/** Sends what a ticket stands for, or something else that is opened for it; `headers` go before its own. Fails when the server is at fault, and not when the browser went away or took nothing for `quiet` milliseconds. */
export async function sendDownload(content: TicketContent & { headers?: Record<string, string> }, response: ServerResponse, quiet = quietMs): Promise<void> {
  let isDone = false;
  const done = (): void => { if (!isDone) { isDone = true; content.done?.(); } };
  try {
    const opened = await content.open();
    const { body, bytes } = opened instanceof Readable ? { body: opened } : typeof opened === "string" || Buffer.isBuffer(opened) ? { body: Readable.from([opened]) } : opened;
    if (response.destroyed) return void body.destroy();
    let endedBy: "server" | "browser" | undefined;
    const timer = setTimeout(() => response.destroy(), quiet).unref();
    body.once("error", () => { endedBy ??= "server"; });
    response.once("close", () => { endedBy ??= "browser"; body.destroy(); });
    async function* parts(): AsyncGenerator<Buffer> {
      let left = bytes ?? Number.POSITIVE_INFINITY;
      for await (const chunk of body as AsyncIterable<Buffer | string>) {
        const data = (typeof chunk === "string" ? Buffer.from(chunk) : chunk).subarray(0, left);
        // In pieces, because a whole file can come as one chunk, and a slow browser that is still taking it must not pass for a quiet one.
        for (let at = 0; at < data.length; at += pieceBytes) {
          yield data.subarray(at, at + pieceBytes);
          // It goes on here once the browser has room for more.
          timer.refresh();
        }
        left -= data.length;
        if (left === 0) return;
      }
      // The browser was promised more, so it must not take this for all of it.
      if (bytes !== undefined && left) throw new UserError("conflict", "The file became shorter while it was sent.");
      done();
    }
    try {
      response.writeHead(200, {
        "content-type": content.mediaType, "cache-control": "no-store", "x-content-type-options": "nosniff", "content-security-policy": "sandbox; default-src 'none'",
        "content-disposition": `attachment; filename="${content.name.replace(/[^\x20-\x7e]|["\\]/g, "_")}"; filename*=UTF-8''${encodeURIComponent(content.name)}`,
        ...(bytes !== undefined && { "content-length": String(bytes) }), ...content.headers,
      });
      await pipeline(parts, response);
    } catch (error) { if (endedBy !== "browser") throw error; } finally { clearTimeout(timer); }
  } finally { done(); }
}

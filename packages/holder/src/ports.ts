import { once } from "node:events";
import type { Duplex } from "node:stream";
import { Problem } from "./commands.ts";
import type { Streams } from "./streams.ts";

/** Open at the same time, for each person and in all. */
const mostEach = 100;
const mostInAll = 300;
/** Less than other streams have, because there are many: the server keeps what it has not used yet of all of them together. */
const portWindow = 64 * 1024;
/** Between the connection and its stream. */
const takenWithin = 10_000;

/** Connections of the server to ports in the sandbox. They come through the door of one command or one terminal, and are never dialled. */
export class Ports {
  readonly #open = new Map<string, number>();

  /** `connect` asks the one program that was named. */
  async open(ownerId: string, port: number, signal: AbortSignal, connect: () => Promise<Duplex | undefined>): Promise<Duplex> {
    const own = this.#open.get(ownerId) ?? 0;
    if (own >= mostEach || [...this.#open.values()].reduce((sum, each) => sum + each, 0) >= mostInAll) throw new Problem("refused", "Too many connections to programs are open on this computer.");
    this.#open.set(ownerId, own + 1);
    const leave = () => { const left = (this.#open.get(ownerId) ?? 1) - 1; if (left) this.#open.set(ownerId, left); else this.#open.delete(ownerId); };
    let socket: Duplex | undefined;
    try { socket = await connect(); } finally { if (!socket || socket.destroyed) leave(); }
    if (!socket || socket.destroyed) throw new Problem("not-found", `Nothing answers on port ${port}.`);
    const found = socket;
    found.once("close", leave);
    found.on("error", () => found.destroy());
    const unused = setTimeout(() => found.destroy(), takenWithin);
    found.once("close", () => clearTimeout(unused)).once("taken", () => clearTimeout(unused));
    if (signal.aborted) found.destroy();
    return found;
  }

  /** Makes one of a connection and a stream. When one breaks off, so does the other. */
  join(socket: Duplex, streams: Streams, stream: number): void {
    socket.emit("taken");
    const incoming = streams.receive(stream);
    void (async () => {
      try {
        for await (const bytes of incoming) {
          if (socket.destroyed) return;
          if (!socket.write(bytes)) await Promise.race([once(socket, "drain"), once(socket, "close")]);
        }
        socket.end();
      } catch { socket.destroy(); }
    })();
    void streams.send(stream, socket.iterator({ destroyOnReturn: false }), { window: portWindow, stopped: () => socket.destroy() });
  }
}

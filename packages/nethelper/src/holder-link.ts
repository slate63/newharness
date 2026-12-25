import { chmodSync, rmSync } from "node:fs";
import { connect as connectSocket, createServer, isIP, type Socket } from "node:net";
import { connect as connectTls } from "node:tls";
import { WebSocket } from "ws";
import type { Dialer } from "./dial.ts";
import type { EgressPolicy } from "./policy.ts";

/**
 * The connection of a runner to the server it was added to. The network helper keeps it and only passes frames on. They are encrypted between the
 * server and the part that carries calls out, so nothing here can read them or make one up.
 */

/** Whatever carries frames between two sides. */
export type FrameWire = {
  send(frame: string | Uint8Array): void;
  /** The next frame. Fails once the other side has gone and everything it sent was read. */
  next(): Promise<string | Uint8Array>;
  /** What was sent before still arrives. */
  close(): void;
};
type HeldWire = FrameWire & { readonly closed: boolean; /** Tells the holder that from now on its frames reach the server. */ opened(): void };

/** As the server sets it for a frame, with room for what encryption adds. */
const largestFrame = 1_100_000;
/** More waiting frames than this, and the sender has to wait. */
const mostWaiting = 4 * 1024 * 1024;
/** Seconds before each new try. The last one is repeated. */
const waits = [1, 2, 4, 8, 16, 30];
/** A connection that held this long counts as a good one, so the next try comes early. */
const goodAfter = 30_000;
const pingEvery = 15_000;
const silentFor = 30_000;

/** Frames in the order in which they came, for whoever asks next. */
class Inbox {
  readonly #flow: { pause(): void; resume(): void };
  #frames: (string | Uint8Array)[] = [];
  #bytes = 0;
  #held = false;
  #over: Error | undefined;
  #asked: { give: (frame: string | Uint8Array) => void; fail: (reason: Error) => void } | undefined;
  constructor(flow: { pause(): void; resume(): void }) { this.#flow = flow; }
  get over(): boolean { return this.#over !== undefined; }
  put(frame: string | Uint8Array): void {
    if (this.#over) return;
    if (this.#asked) { const { give } = this.#asked; this.#asked = undefined; give(frame); return; }
    this.#frames.push(frame);
    this.#bytes += frame.length;
    if (this.#bytes > mostWaiting && !this.#held) { this.#held = true; this.#flow.pause(); }
  }
  end(reason: Error): void {
    this.#over ??= reason;
    this.#asked?.fail(this.#over);
    this.#asked = undefined;
  }
  next(): Promise<string | Uint8Array> {
    const frame = this.#frames.shift();
    if (frame !== undefined) {
      this.#bytes -= frame.length;
      if (this.#held && this.#bytes < mostWaiting / 2) { this.#held = false; this.#flow.resume(); }
      return Promise.resolve(frame);
    }
    if (this.#over) return Promise.reject(this.#over);
    return new Promise((give, fail) => { this.#asked = { give, fail }; });
  }
}

// On the private socket a frame is one byte for its kind, four for its length, and its content.
const kinds = { text: 0, binary: 1, opened: 2 } as const;
const gone = "The connection was closed.";

function wireOf(socket: Socket, whenOpened: () => void = () => {}): HeldWire {
  const inbox = new Inbox(socket);
  let rest: Buffer = Buffer.alloc(0);
  const write = (kind: number, content: Uint8Array) => {
    if (socket.destroyed || socket.writableEnded) return;
    const head = Buffer.alloc(5);
    head.writeUInt8(kind, 0);
    head.writeUInt32BE(content.length, 1);
    socket.write(Buffer.concat([head, content]));
  };
  socket.on("data", (chunk: Buffer) => {
    rest = rest.length ? Buffer.concat([rest, chunk]) : chunk;
    while (rest.length >= 5) {
      const kind = rest.readUInt8(0), length = rest.readUInt32BE(1);
      if (length > largestFrame) return void socket.destroy(new Error("A frame is too large."));
      if (rest.length < 5 + length) return;
      const content = rest.subarray(5, 5 + length);
      rest = rest.subarray(5 + length);
      if (kind === kinds.opened) whenOpened();
      else inbox.put(kind === kinds.text ? content.toString("utf8") : content);
    }
  });
  socket.on("error", (error) => inbox.end(error));
  socket.on("end", () => socket.end());
  socket.on("close", () => inbox.end(new Error(gone)));
  return {
    get closed() { return inbox.over || socket.writableEnded; },
    opened: () => write(kinds.opened, new Uint8Array()),
    send: (frame) => (typeof frame === "string" ? write(kinds.text, Buffer.from(frame)) : write(kinds.binary, frame)),
    next: () => inbox.next(),
    close: () => void socket.end(),
  };
}

function wireOfWebSocket(outward: WebSocket): FrameWire {
  const inbox = new Inbox({ pause: () => outward.pause(), resume: () => outward.resume() });
  let heard = Date.now();
  const alive = () => { heard = Date.now(); };
  const beat = setInterval(() => { if (Date.now() - heard > silentFor) outward.terminate(); else outward.ping(); }, pingEvery);
  outward.on("pong", alive).on("ping", alive);
  outward.on("message", (data: Buffer, isBinary: boolean) => { alive(); inbox.put(isBinary ? data : data.toString("utf8")); });
  outward.on("error", () => outward.terminate());
  outward.on("close", () => { clearInterval(beat); inbox.end(new Error(gone)); });
  return { send: (frame) => { if (outward.readyState === WebSocket.OPEN) outward.send(frame); }, next: () => inbox.next(), close: () => outward.close() };
}

/** Where a server is, as the rules for ways out name it. */
export function placeOf(address: string): { host: string; port: number; entry: string } {
  const url = new URL(address);
  const host = url.hostname.replace(/^\[|\]$/g, "");
  const port = Number(url.port || (url.protocol === "https:" ? 443 : 80));
  return { host, port, entry: host.includes(":") ? `[${host}]:${port}` : `${host}:${port}` };
}

/**
 * What a runner's network helper lets out, whatever it is asked for. The server it was added to is reached for that purpose alone, also at a private
 * address. Commands and programs reach the hosts they are given, and a private one only when whoever runs this computer has listed it. While the server
 * is offline they reach nothing.
 */
export function runnerPolicy({ address, allowedPrivate }: { address: string; allowedPrivate: string[] }, asked: EgressPolicy): EgressPolicy {
  const { entry } = placeOf(address);
  const { sandbox = [], package: packages = [], connector = [] } = asked.hosts;
  return { offline: asked.offline, allowedPrivate, privateFor: { server: [entry] }, hosts: { server: [entry], sandbox, package: packages, connector } };
}

/** One connection to the server, through the logged way out. A certificate is checked as usual, although the frames need none. */
async function reach(address: string, dial: Dialer): Promise<FrameWire> {
  const { host, port } = placeOf(address);
  const plain = await dial({ host, port, purpose: "server", user: "" });
  plain.on("error", () => plain.destroy());
  const isEncrypted = new URL(address).protocol === "https:";
  const target = new URL("/api/holder", address);
  target.protocol = isEncrypted ? "wss:" : "ws:";
  return new Promise((resolve, reject) => {
    const outward = new WebSocket(target, {
      createConnection: () => (isEncrypted ? connectTls({ socket: plain, host, ...(isIP(host) ? {} : { servername: host }) }) : plain),
      handshakeTimeout: 10_000, maxPayload: largestFrame, perMessageDeflate: false,
    });
    const failed = (error: Error) => { plain.destroy(); reject(error); };
    outward.once("error", failed);
    // Made at once, so that no frame that follows the answer directly is missed.
    outward.once("open", () => { outward.off("error", failed); resolve(wireOfWebSocket(outward)); });
  });
}

async function pass(from: FrameWire, to: FrameWire): Promise<void> { for (;;) to.send(await from.next()); }

export type LinkOptions = {
  /** Of the server, such as `http://192.168.1.5:8080`. */
  address: string;
  /** The private socket on which the holder is met. */
  socket: string;
  /** The way out that is checked and logged. */
  dial: Dialer;
  log?: (line: string) => void;
  /** For tests. */
  wait?: (ms: number) => Promise<void>;
};
export type HolderLink = {
  /** Makes no new connection, and resolves once the holder has left the one there is. */
  close(): Promise<void>;
};

/** Joins each connection of the holder to one of its own to the server, and tries again for as long as the holder is there. Without a holder it connects to nothing. */
export function openHolderLink({ address, socket, dial, log = () => {}, wait = (ms) => new Promise((done) => { setTimeout(done, ms); }) }: LinkOptions): HolderLink {
  let holder: HeldWire | undefined;
  let arrived: (() => void) | undefined;
  let closed = false;
  rmSync(socket, { force: true });
  const door = createServer({ allowHalfOpen: true }, (client) => {
    // There is one holder. A new connection of it takes the place of the one before.
    holder?.close();
    holder = wireOf(client);
    arrived?.();
  });
  door.listen(socket, () => chmodSync(socket, 0o600));

  const present = async (): Promise<HeldWire> => {
    while (!holder || holder.closed) await new Promise<void>((done) => { arrived = done; });
    return holder;
  };
  /** The same reason is written once, however often it is tried again. */
  let said = "";
  const say = (line: string) => { if (line !== said) log(line); said = line; };
  const work = async (): Promise<void> => {
    for (let tries = 0; !closed;) {
      if (tries) await wait((waits[Math.min(tries, waits.length) - 1] as number) * 1000);
      tries++;
      let inward = await present();
      if (closed) return;
      let connected = Infinity;
      try {
        const outward = await reach(address, dial);
        // It may have come anew meanwhile.
        inward = await present();
        connected = Date.now();
        said = "";
        inward.opened();
        await Promise.race([pass(inward, outward), pass(outward, inward)]).catch(() => undefined);
        outward.close();
        inward.close();
      } catch (error) { say(`${address} cannot be reached: ${(error as Error).message}. Trying again.`); }
      if (Date.now() - connected > goodAfter) tries = 1;
    }
  };
  void work();
  return {
    close: async () => {
      closed = true;
      door.close();
      while (holder && !holder.closed) await new Promise((done) => { setTimeout(done, 20); });
    },
  };
}

/** The holder's side: meets the network helper on the private socket, and resolves once the server can hear it. */
export function meetHelper(socket: string): Promise<FrameWire> {
  return new Promise((resolve) => {
    const attempt = connectSocket({ path: socket, allowHalfOpen: true });
    const again = () => setTimeout(() => void meetHelper(socket).then(resolve), 250);
    const wire = wireOf(attempt, () => { attempt.off("close", again); resolve(wire); });
    attempt.once("close", again);
  });
}

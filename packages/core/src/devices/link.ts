import type { Duplex } from "node:stream";
import { FromHolder, holderVersion, type ToHolder } from "@newharness/protocol/holder";
import { type Channel, ChannelError, greetAsServer, type Wire } from "@newharness/protocol/holder-channel";
import { type WebSocket, WebSocketServer } from "ws";
import { Backoff } from "../accounts/backoff.ts";
import { addressOf } from "../address/address.ts";
import type { Upgrade } from "../feature.ts";
import type { Services } from "../server/services.ts";
import { DatabaseError } from "../storage/database.ts";
import type { Calls, Line } from "./calls.ts";
import type { Connection, Devices } from "./devices.ts";
import { Streams } from "./streams.ts";

export const holderPath = "/api/holder";
/** A frame of the channel holds up to 1 MB, and a little is around it. */
const largestFrame = 1_100_000;
const greetingMs = 10_000;
const mostGreeting = 20;
const pingMs = 15_000;
const silentMs = 30_000;
const seenEveryMs = 60_000;
/** What may wait to be sent to one computer. */
const mostWaiting = 32 * 1024 * 1024;

/** The connection ended. That is nobody's fault. */
class Ended extends Error {}

/** The frames of one connection, one after the other. */
class Frames implements Wire {
  readonly #socket: WebSocket;
  readonly #waiting: (string | Uint8Array)[] = [];
  #next: { resolve: (frame: string | Uint8Array) => void; reject: (error: Error) => void } | undefined;
  #ended = false;
  /** Until the computer has proved who it is, it gets no more room than it needs. */
  greeting = true;
  onFrame: () => void = () => {};

  constructor(socket: WebSocket) {
    this.#socket = socket;
    socket.on("message", (data, isBinary) => {
      this.onFrame();
      // One piece, because that is how `ws` gives it out unless told otherwise.
      const bytes = data as Buffer;
      const frame = isBinary ? bytes : bytes.toString("utf8");
      const next = this.#next;
      this.#next = undefined;
      if (next) return next.resolve(frame);
      this.#waiting.push(frame);
      if (this.greeting && this.#waiting.length > 4) socket.terminate();
    });
    socket.on("close", () => { this.#ended = true; this.#next?.reject(new Ended()); this.#next = undefined; });
  }
  next(): Promise<string | Uint8Array> {
    const frame = this.#waiting.shift();
    if (frame !== undefined) return Promise.resolve(frame);
    if (this.#ended) return Promise.reject(new Ended());
    return new Promise((resolve, reject) => { this.#next = { resolve, reject }; });
  }
  send(frame: string | Uint8Array): void {
    if (this.#socket.readyState !== this.#socket.OPEN) return;
    if (this.#socket.bufferedAmount > mostWaiting) return this.#socket.terminate();
    this.#socket.send(frame);
  }
}

const messageTypes = new Set<string>(FromHolder.options.map((option) => option.shape.type.value));
/** A message, checked. Undefined for a kind that this server does not know: a newer computer of the same main version may send it. */
function read(message: unknown): FromHolder | undefined {
  const { data, success } = FromHolder.safeParse(message);
  if (success) return data;
  const type = typeof message === "object" && message !== null ? (message as { type?: unknown }).type : undefined;
  if (typeof type === "string" && !messageTypes.has(type)) return undefined;
  throw new ChannelError("A message is not as it should be.");
}

/** `/api/holder`: where computers that were added connect, each proving its key. Nobody is signed in here, and no cookie is looked at. */
export function holderLink(services: Services, devices: Devices): { upgrade: Upgrade; close: () => void } {
  const { config, db } = services;
  const address = addressOf(services);
  const backoff = new Backoff(db);
  const sockets = new WebSocketServer({ noServer: true, maxPayload: largestFrame });
  const all = new Set<WebSocket>();
  let greeting = 0, isClosed = false;

  const refuse = (socket: Duplex, status: string): true => { socket.end(`HTTP/1.1 ${status}\r\nconnection: close\r\ncontent-length: 0\r\n\r\n`); return true; };
  /** Who counts for wrong tries, where addresses can be told apart. */
  const subjectOf = (from: string): string | undefined => (config.countAddresses ? `holder-address:${from}` : undefined);

  async function serve(ws: WebSocket, from: string): Promise<void> {
    const frames = new Frames(ws);
    const late = setTimeout(() => ws.terminate(), greetingMs);
    let isGreeting = true;
    const greeted = (): void => { if (!isGreeting) return; isGreeting = false; greeting--; clearTimeout(late); frames.greeting = false; };
    ws.on("close", greeted);
    const wrong = (): void => { const subject = subjectOf(from); if (subject !== undefined) backoff.fail(subject); };

    let channel: Channel | undefined, beat: NodeJS.Timeout | undefined, leave: ((isAway: boolean) => void) | undefined;
    try {
      const { channel: opened, hello } = await greetAsServer(frames, devices.identity());
      channel = opened;
      const send = (message: ToHolder): void => { if (ws.readyState === ws.OPEN) opened.send(message); };
      const end = (message: Extract<ToHolder, { type: "refused" }>): void => {
        // It may be over already, and then there is nobody to tell.
        try { send(message); } catch { /* it is closed below */ }
        ws.close(4403, message.why);
        setTimeout(() => ws.terminate(), 5000).unref();
      };
      const { major } = hello.version;
      if (major !== holderVersion.major) {
        if (major > holderVersion.major) return end({ type: "refused", why: "newer", message: "The server is older than this runner. Update the server first." });
        return end({ type: "refused", why: "older", message: devices.tooOld(devices.known(hello)) });
      }
      /** The next message, while data can only be a mistake. */
      const next = async (): Promise<FromHolder> => {
        for (;;) {
          const frame = await frames.next();
          const got = typeof frame === "string" ? undefined : opened.receive(frame);
          if (typeof frame === "string" || (got && "stream" in got)) throw new ChannelError("The computer did not say what it is.");
          const message = got && read(got.message);
          if (message) return message;
        }
      };

      let first = await next();
      if (first.type === "join") {
        const joined = devices.join(hello, first);
        if ("why" in joined) { if (joined.wrong) wrong(); return end({ type: "refused", why: joined.why, message: joined.message }); }
        send({ type: "joined", deviceId: joined.id, server: joined.server, account: joined.account });
        first = await next();
      }
      if (first.type !== "here") throw new ChannelError("The computer did not say what it is.");
      const id = devices.known(hello);
      if (id === undefined) return end({ type: "refused", why: "removed", message: "This computer does not belong to the server. Add it in Settings, Computers." });
      // The server can have stopped meanwhile.
      if (isClosed) return ws.terminate();
      greeted();

      const streams = new Streams({ send, sendData: (stream, bytes) => { if (ws.readyState === ws.OPEN) opened.sendData(stream, bytes); } });
      const line: Line = { send, streams, last: first.last };
      const connection: Connection = { refuse: (why, message) => { end({ type: "refused", why, message }); }, drop: () => ws.terminate() };
      // First, so that nothing it is asked for goes out before.
      send({ type: "offline", on: services.settings().offline });
      send({ type: "welcome", deviceId: id });
      leave = (isAway) => { leave = undefined; streams.close(new Error("The connection to the computer was lost.")); devices.disconnected(id, line, isAway); };
      const calls = devices.connected(id, first, line, connection);
      devices.folders(id, first.folders);

      let answeredAt = Date.now(), seenAt = Date.now();
      const answered = (): void => { answeredAt = Date.now(); };
      frames.onFrame = answered;
      ws.on("pong", answered);
      beat = setInterval(() => {
        try {
          // The command that drops a second factor runs beside the server and only takes the row away.
          if (!devices.exists(id)) return devices.lookAgain();
          if (Date.now() - answeredAt >= silentMs) { leave?.(true); return ws.terminate(); }
          if (Date.now() - seenAt >= seenEveryMs) { devices.seen(id); seenAt = Date.now(); }
        } catch (error) {
          // While the database is away nothing can be asked of the server anyway, so the check can wait for the next beat.
          if (!(error instanceof DatabaseError)) config.log(`Connection of a computer: ${String(error)}`);
        }
        ws.ping();
      }, pingMs);

      for (;;) {
        const frame = await frames.next();
        if (typeof frame === "string") throw new ChannelError("A frame was not encrypted.");
        const got = opened.receive(frame);
        if (!got) continue;
        const problem = "stream" in got ? streams.data(got.stream, got.bytes) : take(read(got.message), { id, devices, calls, streams }, () => { leave?.(true); ws.close(1000); });
        if (problem !== undefined) throw new ChannelError(problem);
      }
    } catch (error) {
      if (error instanceof Ended || isClosed) return;
      // A proof that fails counts as a wrong password does. Once the computer is known, a mistake is no attack on the door.
      if (error instanceof ChannelError && isGreeting) wrong();
      config.log(`Connection of a computer: ${error instanceof ChannelError ? error.message : error instanceof Error ? (error.stack ?? error.message) : String(error)}`);
      ws.terminate();
    } finally {
      clearInterval(beat);
      leave?.(false);
      channel?.close();
    }
  }

  return {
    upgrade: (request, socket, head) => {
      if (request.url !== holderPath || address.routeFor(request.headers.host)) return false;
      // A browser says where a page is from. No page has any business here, this server's own neither.
      if (request.headers.origin !== undefined) return refuse(socket, "403 Forbidden");
      const from = String(request.headers["x-nh-client"] ?? "");
      const subject = subjectOf(from);
      if (subject !== undefined && backoff.wait(subject) > 0) return refuse(socket, "429 Too Many Requests");
      if (greeting >= mostGreeting || isClosed) return refuse(socket, "503 Service Unavailable");
      sockets.handleUpgrade(request, socket, head, (ws) => {
        greeting++;
        all.add(ws);
        ws.on("error", () => ws.terminate());
        ws.on("close", () => all.delete(ws));
        void serve(ws, from);
      });
      return true;
    },
    close: () => {
      isClosed = true;
      devices.close();
      for (const ws of all) ws.terminate();
      sockets.close();
    },
  };
}

/** What the computer says while it is connected. Gives a reason when it did not keep to the rules. */
function take(message: FromHolder | undefined, { id, devices, calls, streams }: { id: string; devices: Devices; calls: Calls; streams: Streams }, away: () => void): string | undefined {
  switch (message?.type) {
    case "result": calls.result(message); return undefined;
    case "output": calls.output(message); return undefined;
    case "credit": streams.credit(message.stream, message.bytes); return undefined;
    case "end": return streams.ended(message.stream, message.problem);
    case "bye": away(); return undefined;
    case "ended": devices.ended(id, message); return undefined;
    case "connections": devices.log(id, message); return undefined;
    case "folders": devices.folders(id, message.folders); return undefined;
    case "asking": calls.asking(message); return undefined;
    case "asked": calls.asked(message); return undefined;
    case "person": devices.personIs(id, message.at); return undefined;
    default: return undefined;
  }
}

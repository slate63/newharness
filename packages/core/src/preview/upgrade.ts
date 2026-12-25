import type { IncomingMessage } from "node:http";
import type { Duplex } from "node:stream";
import type { Upgrade } from "../feature.ts";
import type { Services } from "../server/services.ts";
import type { Previews } from "./previews.ts";
import { ask, headersFor, Silence } from "./proxy.ts";
import { isAtOtherHost, wantedOf } from "./where.ts";

/** What a browser needs to hear of the program's answer. Nothing else of it is passed on: a cookie would be taken here as from any answer. */
const answered = ["sec-websocket-accept", "sec-websocket-protocol", "sec-websocket-extensions"] as const;
/** When one side has ended, the other gets this long for what is still on its way. */
const lastWords = 1000;

const refuse = (socket: Duplex, status: string): void => { socket.end(`HTTP/1.1 ${status}\r\nconnection: close\r\ncontent-length: 0\r\n\r\n`); setTimeout(() => socket.destroy(), lastWords).unref(); };
function join(one: Duplex, other: Duplex): void {
  const over = (each: Duplex) => () => { each.end(); setTimeout(() => each.destroy(), lastWords).unref(); };
  one.once("close", over(other));
  other.once("close", over(one));
  one.pipe(other).pipe(one);
}

/**
 * WebSockets below `/preview/`, for the program that a preview shows. Every upgrade there ends here, and none reaches the interface's own connection.
 * Nothing was checked before, so the host name and the address, which is the permission, are looked at as for any other request.
 */
export const previewUpgrade = (s: Pick<Services, "config">, all: Previews): Upgrade => (request, socket, head) => {
  if (!(request.url ?? "").startsWith("/preview/")) return false;
  socket.on("error", () => socket.destroy());
  void open(s, all, request, socket, head).catch(() => refuse(socket, "502 Bad Gateway"));
  return true;
};

async function open(s: Pick<Services, "config">, all: Previews, request: IncomingMessage, socket: Duplex, head: Buffer): Promise<void> {
  const url = new URL(request.url ?? "/", s.config.origin);
  const { token, path, port: other } = wantedOf(url);
  const shown = isAtOtherHost(s.config, request) ? undefined : all.take(token)?.program;
  if (!shown) return refuse(socket, "404 Not Found");
  if (request.method !== "GET" || request.headers.upgrade?.toLowerCase() !== "websocket" || !request.headers["sec-websocket-key"]) return refuse(socket, "400 Bad Request");
  const leave = await shown.enter();
  if (!leave) return refuse(socket, "503 Service Unavailable");
  if (socket.destroyed) return leave();
  socket.once("close", leave);
  shown.hold(socket);
  const port = other ?? shown.port;
  const connection = await shown.connect(port);
  if (!connection) return refuse(socket, "502 Bad Gateway");
  if (socket.destroyed) return void connection.destroy();
  socket.once("close", () => connection.destroy());
  const silence = new Silence(connection);
  const { headers } = request;
  const asking = ask(connection, { method: "GET", path, headers: {
    ...headersFor(request, shown, port, path), connection: "Upgrade", upgrade: "websocket",
    ...Object.fromEntries(["sec-websocket-key", "sec-websocket-version", "sec-websocket-protocol", "sec-websocket-extensions"].flatMap((name) => (headers[name] === undefined ? [] : [[name, headers[name]]]))),
  } });
  const [answer, start] = await new Promise<[IncomingMessage, Buffer]>((resolve, reject) => {
    asking.once("upgrade", (said, _same, rest) => resolve([said, rest]));
    asking.once("response", () => reject(new Error("The program takes no WebSocket here.")));
    asking.on("error", reject);
    asking.once("close", () => reject(new Error("The program gave no answer.")));
    asking.end();
  });
  silence.end();
  shown.cookies.take(answer.headers["set-cookie"], path.split("?")[0] ?? "/");
  const lines = answered.flatMap((name) => (answer.headers[name] === undefined ? [] : [`${name}: ${String(answer.headers[name])}`]));
  socket.write(["HTTP/1.1 101 Switching Protocols", "upgrade: websocket", "connection: Upgrade", ...lines, "", ""].join("\r\n"));
  if (start.length) socket.write(start);
  if (head.length) connection.write(head);
  join(socket, connection);
}

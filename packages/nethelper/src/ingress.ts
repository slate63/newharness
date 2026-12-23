import { createServer, request as httpRequest, type IncomingMessage, type RequestListener, type Server, type ServerResponse } from "node:http";
import { createServer as createTlsServer } from "node:https";
import type { Duplex } from "node:stream";
import type { TLSSocket } from "node:tls";
import { addressInRanges } from "./addresses.ts";

export type IngressOptions = {
  coreSocket: string;
  /** Host names (without port) the server answers to; anything else is refused, which stops DNS rebinding. */
  hosts: string[];
  trustedProxies: string[];
  tls?: { cert: string; key: string };
  /** How long the rest of an upload that was answered already is read and thrown away before the connection is cut. */
  discardMs?: number;
};

export function clientAddress(request: IncomingMessage, trustedProxies: readonly string[]): string {
  const peer = (request.socket.remoteAddress ?? "").replace(/^::ffff:/, "");
  if (!addressInRanges(peer, trustedProxies)) return peer;
  const chain = String(request.headers["x-forwarded-for"] ?? "").split(",").map((part) => part.trim()).filter(Boolean);
  // The nearest address the trusted proxies did not add themselves is the client.
  for (const address of chain.reverse()) if (!addressInRanges(address, trustedProxies)) return address;
  return peer;
}

/**
 * Ends an answer once the whole request was read. An upload can be refused while most of it is still on its way: closing the connection then
 * would often lose the answer, and one that is kept would never get to the next request.
 */
function endOnceRead(request: IncomingMessage, response: ServerResponse, discardMs: number): void {
  if (request.complete || request.destroyed) return void response.end();
  const timer = setTimeout(() => response.end(() => request.destroy()), discardMs);
  request.once("end", () => response.end());
  request.once("close", () => clearTimeout(timer));
  request.resume();
}

/** Whether a request came over TLS. The connection itself says so, never the client. */
export const isEncrypted = (request: IncomingMessage): boolean => (request.socket as Partial<TLSSocket>).encrypted === true;

/** The name a request was sent to, without its port. */
export const hostOf = (request: IncomingMessage): string => String(request.headers.host ?? "").toLowerCase().replace(/:\d+$/, "");

/** Whether a name without its port is one of these. An IPv6 address counts with and without its brackets. */
export function oneOf(hosts: readonly string[]): (host: string) => boolean {
  const allowed = new Set(hosts.map((host) => host.toLowerCase()));
  return (host) => allowed.has(host.replace(/^\[|\]$/g, ""));
}

export const notHere = "This server does not answer to that address.";

export type PassingOptions = Pick<IngressOptions, "coreSocket" | "discardMs"> & {
  /** Why a request is not passed on, or nothing. It is asked at each request. */
  refusal: (request: IncomingMessage) => string | undefined;
  trustedProxies: () => readonly string[];
};

/** Passes requests to the core over its private socket, marking who asked and how. */
export function passToCore(options: PassingOptions): { handler: RequestListener; upgrade: (request: IncomingMessage, client: Duplex, head: Buffer) => void } {
  const headersFor = (request: IncomingMessage) => {
    const headers = { ...request.headers };
    // Whatever the sender claims about its own address and connection is replaced.
    headers["x-nh-client"] = clientAddress(request, options.trustedProxies());
    headers["x-nh-scheme"] = isEncrypted(request) ? "https" : "http";
    return headers;
  };
  const handler: RequestListener = (request, response) => {
    const refused = request.url === "/health" ? undefined : options.refusal(request);
    if (refused) return void response.writeHead(421, { "content-type": "text/plain" }).end(`${refused}\n`);
    // Whether a connection is kept is a matter of the two at its ends. The core closing its own early would lose its answer.
    const { connection: _asked, "keep-alive": _askedFor, ...headers } = headersFor(request);
    let isAnswered = false;
    const forward = httpRequest(
      { socketPath: options.coreSocket, method: request.method, path: request.url, headers },
      (answer) => {
        const { connection: _kept, "keep-alive": _keptFor, ...answered } = answer.headers;
        response.writeHead(answer.statusCode ?? 502, answered);
        // An answer that breaks off must end here too, or the browser would wait for the rest for ever.
        answer.on("error", () => response.destroy());
        answer.pipe(response, { end: false });
        answer.once("end", () => { isAnswered = true; request.unpipe(forward); endOnceRead(request, response, options.discardMs ?? 10_000); });
      },
    );
    forward.on("error", () => {
      if (isAnswered) return;
      if (response.headersSent) response.destroy();
      else response.writeHead(503, { "content-type": "text/plain" }).end("The server is starting.\n");
    });
    response.on("close", () => forward.destroy());
    request.pipe(forward);
  };
  const upgrade = (request: IncomingMessage, client: Duplex, head: Buffer) => {
    client.on("error", () => client.destroy());
    if (options.refusal(request)) return void client.destroy();
    const forward = httpRequest({
      socketPath: options.coreSocket, method: request.method, path: request.url, headers: headersFor(request),
    });
    forward.on("upgrade", (answer, upstream, upstreamHead) => {
      const lines = [`HTTP/1.1 101 Switching Protocols`];
      for (let i = 0; i < answer.rawHeaders.length; i += 2) lines.push(`${answer.rawHeaders[i]}: ${answer.rawHeaders[i + 1]}`);
      client.write(`${lines.join("\r\n")}\r\n\r\n`);
      if (upstreamHead.length) client.write(upstreamHead);
      if (head.length) upstream.write(head);
      upstream.on("error", () => client.destroy());
      upstream.pipe(client).pipe(upstream);
      client.on("close", () => upstream.destroy());
    });
    forward.on("response", (answer) => client.end(`HTTP/1.1 ${answer.statusCode} Refused\r\nconnection: close\r\ncontent-length: 0\r\n\r\n`));
    forward.on("error", () => client.destroy());
    forward.end();
  };
  return { handler, upgrade };
}

/** The only listener of a server whose address was set where it is started. It speaks http or https, never both. */
export function createIngressServer(options: IngressOptions): Server {
  const isOwn = oneOf(options.hosts);
  const { handler, upgrade } = passToCore({
    coreSocket: options.coreSocket, ...(options.discardMs === undefined ? {} : { discardMs: options.discardMs }),
    refusal: (request) => (isOwn(hostOf(request)) ? undefined : notHere), trustedProxies: () => options.trustedProxies,
  });
  const server = options.tls ? (createTlsServer(options.tls, handler) as unknown as Server) : createServer(handler);
  return server.on("upgrade", upgrade);
}

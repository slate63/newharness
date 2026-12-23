import { createServer, request as httpRequest, type IncomingMessage, type RequestListener, type Server, type ServerResponse } from "node:http";
import { createServer as createTlsServer } from "node:https";
import type { Duplex } from "node:stream";
import { addressInRanges } from "./addresses.ts";
import { isHomeHost } from "./public-address.ts";

export type IngressOptions = {
  coreSocket: string;
  /** Host names (without port) the server answers to; anything else is refused, which stops DNS rebinding. */
  hosts: string[];
  /** Also answer to every address and name of a home network. */
  homeNetwork?: boolean;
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

/** The only listener: passes requests to the core over its private socket, marking who asked. */
export function createIngressServer(options: IngressOptions): Server {
  const allowed = new Set(options.hosts.map((host) => host.toLowerCase()));
  const headersFor = (request: IncomingMessage) => {
    const headers = { ...request.headers };
    // Whatever the sender claims about its own address is replaced.
    headers["x-nh-client"] = clientAddress(request, options.trustedProxies);
    return headers;
  };
  const hostAllowed = (request: IncomingMessage) => {
    const host = String(request.headers.host ?? "").toLowerCase().replace(/:\d+$/, "");
    return allowed.has(host.replace(/^\[|\]$/g, "")) || (options.homeNetwork === true && isHomeHost(host));
  };
  const handler: RequestListener = (request, response) => {
    if (request.url !== "/health" && !hostAllowed(request)) {
      response.writeHead(421, { "content-type": "text/plain" }).end("This server does not answer to that address.\n");
      return;
    }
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
  const server = options.tls ? (createTlsServer(options.tls, handler) as unknown as Server) : createServer(handler);
  server.on("upgrade", (request: IncomingMessage, client: Duplex, head: Buffer) => {
    client.on("error", () => client.destroy());
    if (!hostAllowed(request)) return client.destroy();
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
  });
  return server;
}

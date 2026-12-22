import { lookup } from "node:dns/promises";
import { createServer, type Server } from "node:http";
import { connect, isIP, type Socket } from "node:net";
import { decide, type EgressPolicy, type EgressRequest, type Purpose, purposes, refuseUnresolved } from "./policy.ts";

export type ConnectionRecord = {
  at: string;
  user: string;
  purpose: string;
  host: string;
  port: number;
  allowed: boolean;
  reason: string;
  bytesUp: number;
  bytesDown: number;
};

const isPurpose = (name: string): name is Purpose => (purposes as readonly string[]).includes(name);

/** Tries each address in turn: a name often has an IPv6 address nobody listens on. All were checked beforehand. */
export async function connectFirst(addresses: readonly string[], port: number, lastWait = 20_000): Promise<Socket> {
  let failure: Error | undefined;
  for (const [index, host] of addresses.slice(0, 6).entries()) {
    try {
      return await new Promise<Socket>((resolve, reject) => {
        const socket = connect({ host, port });
        socket.setTimeout(index < addresses.length - 1 ? 5000 : lastWait, () => socket.destroy(new Error("connection timed out")));
        socket.once("connect", () => { socket.setTimeout(0); socket.removeListener("error", reject); resolve(socket); });
        socket.once("error", reject);
      });
    } catch (error) { failure = error as Error; }
  }
  throw failure ?? new Error("connection failed");
}

export type EgressOptions = {
  policy: () => EgressPolicy;
  record: (entry: ConnectionRecord) => void;
  /** For tests, like `dial`. The start file of the helper sets neither, and nothing outside the code can. */
  resolve?: (host: string) => Promise<string[]>;
  /** Opens a connection to one of the addresses that were checked. */
  dial?: (addresses: readonly string[], port: number) => Promise<Socket>;
};

export async function resolveAll(host: string): Promise<string[]> {
  if (isIP(host)) return [host];
  return (await lookup(host, { all: true })).map((entry) => entry.address);
}

/** Splits `host:port` or `[v6]:port`. */
export function splitAuthority(authority: string): { host: string; port: number } | undefined {
  const match = /^(?:\[([0-9a-fA-F:.%]+)\]|([^:[\]\s]+)):(\d{1,5})$/.exec(authority);
  const port = Number(match?.[3]);
  const host = match?.[1] ?? match?.[2];
  return host && port > 0 && port < 65536 ? { host, port } : undefined;
}

/** The only way out: a CONNECT proxy that checks, pins and records every connection. */
export function createEgressServer(options: EgressOptions): Server {
  const resolve = options.resolve ?? resolveAll;
  const dial = options.dial ?? connectFirst;
  const server = createServer((_request, response) => {
    response.writeHead(405).end("only CONNECT is supported");
  });
  server.on("connect", (request, client: Socket, head: Buffer) => {
    client.on("error", () => client.destroy());
    const refuse = (status: string, reason: string, target?: EgressRequest) => {
      if (target) {
        options.record({ at: new Date().toISOString(), ...target, allowed: false, reason, bytesUp: 0, bytesDown: 0 });
      }
      client.end(`HTTP/1.1 ${status}\r\nx-nh-reason: ${encodeURIComponent(reason)}\r\nconnection: close\r\ncontent-length: 0\r\n\r\n`);
    };
    const target = splitAuthority(request.url ?? "");
    const purpose = String(request.headers["x-nh-purpose"] ?? "");
    if (!target || !isPurpose(purpose)) return refuse("400 Bad Request", "malformed request");
    const wanted: EgressRequest = { ...target, purpose, user: String(request.headers["x-nh-user"] ?? "") };
    const refused = refuseUnresolved(options.policy(), wanted);
    if (refused) return refuse("403 Forbidden", refused.reason, wanted);
    // The rules are asked again afterwards: they may change while the name is looked up.
    void resolve(target.host).catch(() => [] as string[]).then((addresses) => {
      const decision = decide(options.policy(), wanted, addresses);
      if (!decision.allowed) return refuse("403 Forbidden", decision.reason, wanted);
      void dial(decision.addresses, target.port).then((upstream) => {
        client.write("HTTP/1.1 200 Connection established\r\n\r\n");
        if (head.length) upstream.write(head);
        client.pipe(upstream);
        upstream.pipe(client);
        upstream.on("error", () => client.destroy());
        upstream.once("close", () => {
          client.end();
          options.record({
            at: new Date().toISOString(), ...wanted, allowed: true, reason: "",
            bytesUp: upstream.bytesWritten, bytesDown: upstream.bytesRead,
          });
        });
        client.once("close", () => upstream.destroy());
        if (client.destroyed) upstream.destroy();
      }, (error: Error) => refuse("502 Bad Gateway", error.message || "connection failed", wanted));
    });
  });
  return server;
}

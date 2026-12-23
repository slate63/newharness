import { isIP, type Socket } from "node:net";
import { connect as tlsConnect } from "node:tls";
import { Agent, fetch as undiciFetch } from "undici";
import type { Fetch } from "./types.ts";

type Connect = (target: { host: string; port: number }) => Promise<Socket>;

/** A `fetch` whose every connection is opened by `connect`. Encryption is end to end; the helper sees only the host. */
export function fetchThrough(connect: Connect): Fetch & { close: () => Promise<void> } {
  const agent = new Agent({
    bodyTimeout: 0, headersTimeout: 0, keepAliveTimeout: 10_000,
    connect: (options, callback) => {
      const secure = options.protocol === "https:";
      const host = options.hostname.replace(/^\[|\]$/g, "");
      connect({ host, port: Number(options.port) || (secure ? 443 : 80) }).then((socket) => {
        if (!secure) return callback(null, socket);
        const name = options.servername || host;
        // A number is no server name, and asking for one throws. The certificate is then compared with `host`.
        const encrypted = tlsConnect({ socket, host, ...(!isIP(name) && { servername: name }), ALPNProtocols: ["http/1.1"] });
        encrypted.once("secureConnect", () => callback(null, encrypted));
        encrypted.once("error", (error) => callback(error, null));
      }).catch((error: Error) => callback(error, null));
    },
  });
  const run = (async (url, init) => (await undiciFetch(url, { redirect: "manual", ...init, dispatcher: agent })) as unknown as Response) as Fetch;
  return Object.assign(run, { close: () => agent.close() });
}

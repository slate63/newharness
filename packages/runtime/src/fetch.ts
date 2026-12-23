import { isIP, type Socket } from "node:net";
import { connect as tlsConnect, type TLSSocket } from "node:tls";
import { Agent, fetch as undiciFetch } from "undici";
import { AccountError } from "./account-error.ts";
import type { Fetch } from "./types.ts";

export type Connect = (target: { host: string; port: number }) => Promise<Socket>;

const bare = (fingerprint: string) => fingerprint.replaceAll(":", "").toLowerCase();

/**
 * Encrypts a connection that is already open. `ready` is called once the other side has shown who it is, and nothing may be sent before.
 * With `certificate`, the SHA-256 of one a person agreed to, exactly that one is taken, whoever signed it and whatever name is in it. Any other ends the connection.
 */
export function encrypt(socket: Socket, host: string, options: { certificate?: string | null; name?: string; protocols?: string[] }, ready: () => void): TLSSocket {
  const { certificate, name = host, protocols } = options;
  const pinned = typeof certificate === "string";
  // A number is no server name, and asking for one throws. The certificate is then compared with `host`.
  // Who signed it counts for every certificate but an agreed one, which is compared below before anything is sent.
  const encrypted = tlsConnect({ socket, host, rejectUnauthorized: !pinned, ...(!isIP(name) && { servername: name }), ...(protocols && { ALPNProtocols: protocols }) });
  // Whoever uses the connection listens for errors too. One that comes before or after must not end the whole server.
  encrypted.on("error", () => { /* reported to the user of the connection */ });
  encrypted.once("secureConnect", () => {
    const offered = pinned ? encrypted.getPeerCertificate().fingerprint256 : undefined;
    if (pinned && (!offered || bare(offered) !== bare(certificate))) {
      encrypted.destroy(new AccountError("certificate", `The certificate of ${host} has changed. Review it before you go on.`, offered));
      return;
    }
    ready();
  });
  return encrypted;
}

/** A `fetch` whose every connection is opened by `connect`. Encryption is end to end; the helper sees only the host. `certificate` as for `encrypt`. */
export function fetchThrough(connect: Connect, certificate?: string | null): Fetch & { close: () => Promise<void> } {
  // A server that lets the encryption wait would keep `close` waiting as well.
  const encrypting = new Set<Socket>();
  let closed = false;
  const agent = new Agent({
    bodyTimeout: 0, headersTimeout: 0, keepAliveTimeout: 10_000,
    connect: (options, callback) => {
      const secure = options.protocol === "https:";
      const host = options.hostname.replace(/^\[|\]$/g, "");
      connect({ host, port: Number(options.port) || (secure ? 443 : 80) }).then((socket) => {
        if (closed) { socket.destroy(); return callback(new Error("The connection was closed."), null); }
        if (!secure) return callback(null, socket);
        const encrypted = encrypt(socket, host, { certificate, name: options.servername || host, protocols: ["http/1.1"] }, () => callback(null, encrypted));
        encrypting.add(encrypted);
        encrypted.once("secureConnect", () => encrypting.delete(encrypted));
        encrypted.once("close", () => encrypting.delete(encrypted));
        encrypted.once("error", (error) => callback(error, null));
      }).catch((error: Error) => callback(error, null));
    },
  });
  const run = (async (url, init) => (await undiciFetch(url, { redirect: "manual", ...init, dispatcher: agent })) as unknown as Response) as Fetch;
  return Object.assign(run, { close: () => {
    closed = true;
    for (const socket of encrypting) socket.destroy(new Error("The connection was closed."));
    return agent.close();
  } });
}

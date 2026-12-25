import { chmodSync, mkdirSync, rmSync } from "node:fs";
import { createServer, request as httpRequest, type Server } from "node:http";
import { join } from "node:path";
import { type Dialer, hostMatches, type Purpose, splitAuthority } from "@newharness/nethelper";
import { newId } from "../storage/ids.ts";

/**
 * The way out for one sandbox: a private socket that lets through only the hosts allowed for it. The check
 * is made here for the task and again by the network helper for the server.
 */
export class SandboxEgress {
  readonly #folder: string;
  readonly #dial: Dialer;
  readonly #open = new Map<string, { path: string; server: Server }>();
  readonly #refused = new Map<string, Set<string>>();
  constructor(folder: string, dial: Dialer) {
    this.#folder = folder;
    this.#dial = dial;
    rmSync(folder, { recursive: true, force: true });
    mkdirSync(folder, { recursive: true, mode: 0o700 });
  }

  /** Returns the socket for `key`, making it if needed, or nothing when no host is allowed. */
  async socket(key: string, options: { user: string; purpose: Purpose; hosts: () => string[]; evenIfNone?: boolean; /** Told of each refused host once, and `takeRefused` then has none. */ refused?: (host: string) => void }): Promise<string | undefined> {
    // Even with no host allowed a socket is useful where the user could be asked: it shows what was wanted.
    if (!options.hosts().length && !options.evenIfNone) { this.close(key); return undefined; }
    const existing = this.#open.get(key);
    if (existing) return existing.path;
    const told = new Set<string>();
    const allowed = (host: string, port: number) => {
      if (options.hosts().some((entry) => hostMatches(entry, host, port))) return true;
      if (options.refused) {
        // The program chooses the names, so they are not all kept.
        if (!told.has(host) && told.size < 100) { told.add(host); options.refused(host); }
        return false;
      }
      this.#refused.set(key, (this.#refused.get(key) ?? new Set()).add(host));
      return false;
    };
    const dial = (host: string, port: number) => this.#dial({ host, port, purpose: options.purpose, user: options.user });
    // Plain HTTP through a proxy arrives as a request for a whole address.
    const server = createServer((request, response) => {
      const url = URL.canParse(request.url ?? "") ? new URL(request.url as string) : undefined;
      const port = Number(url?.port || 80);
      if (!url || url.protocol !== "http:" || !allowed(url.hostname, port)) { response.writeHead(403, { "content-type": "text/plain" }).end(`${url?.hostname ?? "That address"} is not allowed here.\n`); return; }
      dial(url.hostname, port).then((socket) => {
        const { "proxy-connection": _drop, ...headers } = request.headers;
        const forward = httpRequest({ createConnection: () => socket, method: request.method, path: url.pathname + url.search, headers: { ...headers, host: url.host, connection: "close" } }, (answer) => { response.writeHead(answer.statusCode ?? 502, answer.headers); answer.pipe(response); });
        forward.on("error", () => response.destroy());
        request.pipe(forward);
      }, (error: Error) => response.writeHead(502, { "content-type": "text/plain" }).end(`${error.message}\n`));
    });
    server.on("connect", (request, client, head) => {
      client.on("error", () => client.destroy());
      const target = splitAuthority(request.url ?? "");
      if (!target || !allowed(target.host, target.port)) { client.end("HTTP/1.1 403 Forbidden\r\nconnection: close\r\ncontent-length: 0\r\n\r\n"); return; }
      dial(target.host, target.port).then((upstream) => {
        upstream.on("error", () => client.destroy());
        client.write("HTTP/1.1 200 Connection established\r\n\r\n");
        if (head.length) upstream.write(head);
        client.pipe(upstream).pipe(client);
        client.on("close", () => upstream.destroy());
      }, () => client.end("HTTP/1.1 502 Bad Gateway\r\nconnection: close\r\ncontent-length: 0\r\n\r\n"));
    });
    const path = join(this.#folder, `${newId().slice(-12)}.sock`);
    await new Promise<void>((resolve, reject) => { server.once("error", reject); server.listen(path, resolve); });
    chmodSync(path, 0o600);
    this.#open.set(key, { path, server });
    return path;
  }
  /** Hosts refused for `key` since this was last asked. */
  takeRefused(key: string): string[] { const hosts = [...(this.#refused.get(key) ?? [])]; this.#refused.delete(key); return hosts; }
  close(key: string): void {
    const entry = this.#open.get(key);
    if (!entry) return;
    this.#open.delete(key);
    entry.server.close();
    entry.server.closeAllConnections();
    rmSync(entry.path, { force: true });
  }
  closeAll(): void { for (const key of [...this.#open.keys()]) this.close(key); }
}

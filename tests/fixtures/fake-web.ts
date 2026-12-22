import { appendFileSync, existsSync, mkdtempSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";

export type FakeAnswer = { status?: number; headers?: Record<string, string>; body?: string | Buffer; delayMs?: number; /** After the head, before the body. */ bodyDelayMs?: number };
/** Where `helper-with-web.ts` finds the pretended web: its port on this computer, and the folder with its names. */
export type FakeWebPlace = { port: number; folder: string };

const publicAddress = "93.184.215.14";
const plainName = (host: string) => host.toLowerCase().replace(/\.$/, "");
const sitesFile = (folder: string) => join(folder, "sites.json");
const lookupsFile = (folder: string) => join(folder, "lookups");

/** The helper's side: the addresses of a pretended site, or undefined for a name that no site has. The name is kept as looked up. */
export function lookUp(folder: string, host: string): string[] | undefined {
  const name = plainName(host);
  appendFileSync(lookupsFile(folder), `${name}\n`);
  return new Map(JSON.parse(readFileSync(sitesFile(folder), "utf8")) as [string, string[]][]).get(name);
}

/**
 * Web sites for tests, told apart by the `Host` header. They speak plain `http`: the core checks certificates itself, and nobody signs one for a pretended site.
 * A site at 127.0.0.1 is not pretended: the helper really connects there, as it does for the scripted model.
 */
export class FakeWeb {
  readonly requests: { host: string; path: string; headers: Record<string, string> }[] = [];
  readonly folder = mkdtempSync(join(tmpdir(), "nh-web-"));
  readonly #sites = new Map<string, { answer: (path: string, headers: Record<string, string>) => FakeAnswer; addresses: string[] }>();
  readonly #servers = new Set<Server>();
  constructor() { this.#save(); }

  /** Adds a site, or changes it, also while a server runs. */
  site(host: string, answer: (path: string, headers: Record<string, string>) => FakeAnswer, addresses: string[] = [publicAddress]): void {
    this.#sites.set(plainName(host), { answer, addresses });
    this.#save();
  }
  /** Every name the helper looked up, in order. An address is not looked up. */
  lookups(): string[] {
    const file = lookupsFile(this.folder);
    return existsSync(file) ? readFileSync(file, "utf8").split("\n").filter(Boolean) : [];
  }
  async listen(): Promise<FakeWebPlace> {
    const server = createServer((request, response) => this.#answer(request, response));
    this.#servers.add(server);
    await new Promise<void>((resolve, reject) => { server.once("error", reject); server.listen(0, "127.0.0.1", resolve); });
    return { port: (server.address() as AddressInfo).port, folder: this.folder };
  }
  close(): void {
    for (const server of this.#servers) { server.closeAllConnections(); server.close(); }
    this.#servers.clear();
  }

  /** Renamed into place, because the helper may be reading it. */
  #save(): void {
    const file = sitesFile(this.folder);
    writeFileSync(`${file}.new`, JSON.stringify([...this.#sites].map(([host, { addresses }]) => [host, addresses])));
    renameSync(`${file}.new`, file);
  }
  #answer(request: IncomingMessage, response: ServerResponse): void {
    const host = plainName((request.headers.host ?? "").replace(/:\d+$/, "").replace(/^\[|\]$/g, ""));
    const path = request.url ?? "/";
    const headers = Object.fromEntries(Object.entries(request.headers).map(([name, value]) => [name, String(value)]));
    this.requests.push({ host, path, headers });
    const site = this.#sites.get(host);
    // Nobody lives at this address.
    if (!site) { request.destroy(); return; }
    const { status = 200, headers: own = {}, body = "", delayMs = 0, bodyDelayMs = 0 } = site.answer(path, headers);
    request.resume();
    setTimeout(() => {
      response.writeHead(status, own);
      if (!bodyDelayMs) return void response.end(body);
      response.flushHeaders();
      setTimeout(() => response.end(body), bodyDelayMs);
    }, delayMs);
  }
}

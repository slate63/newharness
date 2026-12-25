import { execFileSync, spawn } from "node:child_process";
import { mkdtempSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { text } from "node:stream/consumers";

/** A git host that is only git's own: `git http-backend` behind a small web server. It writes down who asked for what. */
export class GitHttp {
  readonly folder = mkdtempSync(join(tmpdir(), "nh-git-host-"));
  readonly requests: { method: string; path: string; authorization: string | undefined }[] = [];
  /** `name:password` it wants. Empty: anyone may read and write. */
  signIn = "";
  /** Awaited before each answer. */
  before: () => Promise<void> = async () => {};
  /** Asked first: an answer that is not git's. Only a request below /api/ comes with its body, because git reads its own. */
  instead: ((request: { method: string; path: string; headers: Record<string, string>; body: string }) => { status?: number; headers?: Record<string, string>; body?: string | Buffer } | undefined) | undefined;
  readonly #server: Server = createServer((request, response) => {
    const url = new URL(request.url ?? "/", "http://host");
    const { authorization } = request.headers;
    this.requests.push({ method: request.method ?? "", path: url.pathname, authorization });
    const answered = (body: string): boolean => {
      const other = this.instead?.({ method: request.method ?? "", path: request.url ?? "", headers: Object.fromEntries(Object.entries(request.headers).map(([key, value]) => [key, String(value)])), body });
      if (other) response.writeHead(other.status ?? 200, other.headers).end(other.body);
      return other !== undefined;
    };
    if (url.pathname.startsWith("/api/")) {
      void text(request).then((body) => { if (!answered(body)) response.writeHead(404).end(); });
      return;
    }
    if (answered("")) return;
    void this.before().then(() => {
      if (this.signIn && authorization !== `Basic ${Buffer.from(this.signIn).toString("base64")}`) { response.writeHead(401, { "www-authenticate": 'Basic realm="git"' }).end(); return; }
      const cgi = spawn("git", ["http-backend"], { stdio: ["pipe", "pipe", "ignore"], env: {
        PATH: process.env.PATH ?? "", GIT_PROJECT_ROOT: this.folder, GIT_HTTP_EXPORT_ALL: "1", REMOTE_USER: "someone", PATH_INFO: decodeURIComponent(url.pathname), QUERY_STRING: url.search.slice(1), REQUEST_METHOD: request.method ?? "",
        CONTENT_TYPE: request.headers["content-type"] ?? "", HTTP_CONTENT_ENCODING: request.headers["content-encoding"] ?? "", GIT_PROTOCOL: String(request.headers["git-protocol"] ?? ""), GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: "/dev/null",
      } });
      cgi.stdin.on("error", () => {});
      request.pipe(cgi.stdin);
      const parts: Buffer[] = [];
      cgi.stdout.on("data", (part: Buffer) => parts.push(part));
      cgi.once("close", () => {
        const all = Buffer.concat(parts);
        const end = all.indexOf("\r\n\r\n");
        const headers = all.subarray(0, end).toString("latin1").split("\r\n").map((line) => [line.slice(0, line.indexOf(":")), line.slice(line.indexOf(":") + 1).trim()] as const);
        const status = Number.parseInt(headers.find(([name]) => name === "Status")?.[1] ?? "200", 10);
        response.writeHead(status, Object.fromEntries(headers.filter(([name]) => name !== "Status"))).end(all.subarray(end + 4));
      });
    });
  });
  /** Makes an empty repository and gives the folder it is in. */
  repository(name: string): string {
    const folder = join(this.folder, name);
    execFileSync("git", ["init", "-q", "--bare", "-b", "main", folder]);
    return folder;
  }
  address(name: string): string { return `http://127.0.0.1:${(this.#server.address() as AddressInfo).port}/${name}`; }
  async listen(): Promise<this> { await new Promise<void>((resolve) => { this.#server.listen(0, "127.0.0.1", resolve); }); return this; }
  close(): void { this.#server.closeAllConnections(); this.#server.close(); }
}

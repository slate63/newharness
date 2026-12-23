import { createHash } from "node:crypto";
import { createServer, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { zip } from "./archives.ts";
import type { FakeAnswer } from "./fake-web.ts";

export type FakeCommit = { sha: string; message: string; author: string; /** The account, when the host knows it. */ login?: string; at: string };
export type FakePull = { number: number; title: string; body: string | null; login: string; at: string };
export type FakeRelease = { id: number; tag: string; name: string | null; body: string | null; login: string; draft?: boolean; at: string };
/** A run of the checks. */
export type FakeRun = { id: number; attempt?: number; name: string; title: string; branch: string; login: string; conclusion: "success" | "failure"; at: string };
/** Lists have the newest first, as the hosts give them. */
export type FakeRepository = {
  private?: boolean; defaultBranch: string;
  /** Branches as `heads/<name>`, tags as `tags/<name>`, and the commit each stands for. */
  refs: Record<string, string>;
  /** By branch. */
  commits: Record<string, FakeCommit[]>;
  /** By commit and path. */
  files: Record<string, Record<string, string | Buffer>>;
  pulls: FakePull[]; issues: FakePull[]; releases: FakeRelease[]; runs: FakeRun[];
  /** By the id of the job. */
  logs: Record<string, string>;
};
export type FakeRequest = { method: string; path: string; headers: Record<string, string>; body: string; /** Whether the second port was asked. */ storage: boolean; at: number };
/** `endless`: the body is sent again and again until the other side hangs up. `silent`: it is sent, and then nothing more comes. */
export type HostAnswer = FakeAnswer & { endless?: boolean; silent?: boolean };

const json = (value: unknown, status = 200): HostAnswer => ({ status, headers: { "content-type": "application/json; charset=utf-8" }, body: JSON.stringify(value) });

/** A git host for tests, with a second port in the part of the storage host that archives and logs lie on. */
export class FakeGitHost {
  readonly kind: "github";
  readonly repositories: Record<string, FakeRepository> = {};
  readonly requests: FakeRequest[] = [];
  /** Accepted sign-ins. Any other is refused. */
  tokens: string[] = [];
  /** Sent with every answer of the first port. */
  headers: Record<string, string> = {};
  /** Asked first, on both ports. */
  instead: ((request: FakeRequest) => HostAnswer | undefined) | undefined;
  /** How often an archive or a log leads on before it is there. */
  redirects = 1;
  /** The most requests that were open at the same time, and how many connections were closed. */
  mostAtOnce = 0;
  closed = 0;
  address = "";
  storage = "";
  #open = 0;
  readonly #servers: Server[] = [];
  constructor(kind: "github") { this.kind = kind; }

  repository(path: string, given: Partial<FakeRepository> = {}): FakeRepository {
    return (this.repositories[path] = { defaultBranch: "main", refs: {}, commits: {}, files: {}, pulls: [], issues: [], releases: [], runs: [], logs: {}, ...given });
  }
  async listen(): Promise<this> {
    for (const storage of [false, true]) {
      const server = createServer(async (request, response) => {
        this.mostAtOnce = Math.max(this.mostAtOnce, ++this.#open);
        response.once("close", () => { this.#open--; this.closed++; });
        const chunks: Buffer[] = [];
        for await (const chunk of request) chunks.push(chunk as Buffer);
        const headers = Object.fromEntries(Object.entries(request.headers).map(([name, value]) => [name, String(value)]));
        send(response, this.answer({ method: request.method ?? "", path: request.url ?? "", headers, body: Buffer.concat(chunks).toString(), storage }));
      });
      this.#servers.push(server);
      await new Promise<void>((resolve) => { server.listen(0, "127.0.0.1", resolve); });
      this[storage ? "storage" : "address"] = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    }
    return this;
  }
  close(): void { for (const server of this.#servers) { server.closeAllConnections(); server.close(); } }

  /** What it says, also for a test that brings the request in another way. */
  answer(given: Partial<FakeRequest> & { path: string }): HostAnswer {
    const request: FakeRequest = { method: "GET", headers: {}, body: "", storage: false, at: performance.now(), ...given };
    this.requests.push(request);
    const instead = this.instead?.(request);
    if (instead) return instead;
    const url = new URL(request.path, "http://host");
    if (request.storage) return this.#stored(url);
    const answer = this.#github(request, url);
    const tag = `"${createHash("sha256").update(answer.body ?? "").digest("hex").slice(0, 16)}"`;
    const headers = { ...answer.headers, ...this.headers };
    if (request.method !== "GET" || (answer.status ?? 200) !== 200) return { ...answer, headers };
    return request.headers["if-none-match"] === tag ? { status: 304, headers: { etag: tag, ...this.headers } } : { ...answer, headers: { etag: tag, ...headers } };
  }
  #leadsTo(path: string, left: number): HostAnswer { return { status: 302, headers: { location: `${this.storage}${path}${path.includes("?") ? "&" : "?"}left=${left}` } }; }
  #stored(url: URL): HostAnswer {
    const left = Number(url.searchParams.get("left"));
    if (left > 0) return this.#leadsTo(url.pathname, left - 1);
    const [, what = "", owner = "", name = "", id = ""] = url.pathname.split("/");
    const repository = this.repositories[`${owner}/${name}`];
    if (what === "logs") return { headers: { "content-type": "text/plain" }, body: repository?.logs[id] ?? "" };
    const files = Object.entries(repository?.files[id] ?? {});
    return { headers: { "content-type": "application/zip" }, body: zip(...files.map(([path, content]) => ({ name: `${owner}-${name}-${id.slice(0, 7)}/${path}`, content }))) };
  }
  #github({ headers, method }: FakeRequest, url: URL): HostAnswer {
    const missing = json({ message: "Not Found" }, 404);
    const path = url.pathname.replace(/^\/api\/v3(?=\/)/, "");
    const token = /^Bearer (.+)$/.exec(headers.authorization ?? "")?.[1];
    if (headers.authorization !== undefined && !(token && this.tokens.includes(token))) return json({ message: "Bad credentials" }, 401);
    if (path === "/meta") return json({ verifiable_password_authentication: true, installed_version: "3.17.0" });
    const [, repos, owner = "", name = "", ...rest] = path.split("/").map(decodeURIComponent);
    const repository = repos === "repos" ? this.repositories[`${owner}/${name}`] : undefined;
    if (!repository || (repository.private && !token)) return missing;
    const page = `https://${headers.host ?? "host"}/${owner}/${name}`.replace("https://127", "http://127");
    const most = Number(url.searchParams.get("per_page") ?? 30);
    const [what = "", ...more] = rest;
    if (what === "") return json({ default_branch: repository.defaultBranch, private: repository.private ?? false });
    if (what === "commits" && more.length) {
      const ref = more.join("/"), { refs } = repository;
      const commit = refs[ref] ?? refs[`heads/${ref}`] ?? refs[`tags/${ref}`] ?? (Object.values(refs).includes(ref) ? ref : undefined);
      return commit ? { headers: { "content-type": "application/vnd.github.sha; charset=utf-8" }, body: commit } : json({ message: `No commit found for SHA: ${ref}` }, 422);
    }
    if (what === "commits") {
      return json((repository.commits[url.searchParams.get("sha") ?? repository.defaultBranch] ?? []).slice(0, most).map(({ sha, message, author, login, at }) => ({
        sha, html_url: `${page}/commit/${sha}`, commit: { message, author: { name: author, date: at } }, author: login ? { login } : null,
      })));
    }
    if (what === "zipball") return this.#leadsTo(`/zip/${owner}/${name}/${more[0] ?? ""}`, this.redirects - 1);
    if (what === "contents") {
      const files = repository.files[url.searchParams.get("ref") ?? ""] ?? {}, file = files[more.join("/")];
      if (file !== undefined) return { headers: { "content-type": "application/vnd.github.raw+json; charset=utf-8" }, body: file };
      return Object.keys(files).some((each) => each.startsWith(`${more.join("/")}/`)) ? json([{ type: "file" }]) : missing;
    }
    const pull = ({ number, title, body, login, at }: FakePull, folder: string) => ({ number, title, body, user: { login }, created_at: at, html_url: `${page}/${folder}/${number}` });
    if (what === "pulls" && method === "GET") return json(repository.pulls.slice(0, most).map((each) => pull(each, "pull")));
    if (what === "issues") {
      const all = [...repository.issues.map((each) => pull(each, "issues")), ...repository.pulls.map((each) => ({ ...pull(each, "pull"), pull_request: {} }))];
      return json(all.toSorted((a, b) => b.number - a.number).slice(0, most));
    }
    if (what === "releases") return json(repository.releases.slice(0, most).map(({ id, tag, name: title, body, login, draft = false, at }) => ({ id, tag_name: tag, name: title, body, draft, published_at: draft ? null : at, author: { login }, html_url: `${page}/releases/tag/${tag}` })));
    if (what === "actions" && more[0] === "runs") {
      const [status, branch] = [url.searchParams.get("status"), url.searchParams.get("branch")];
      const runs = repository.runs.filter((run) => (!status || run.conclusion === status) && (!branch || run.branch === branch));
      return json({ total_count: runs.length, workflow_runs: runs.slice(0, most).map(({ id, attempt = 1, name: workflow, title, branch: on, login, at }) => ({ id, run_attempt: attempt, name: workflow, display_title: title, head_branch: on, actor: { login }, updated_at: at, html_url: `${page}/actions/runs/${id}` })) });
    }
    if (what === "actions" && more[0] === "jobs" && more[2] === "logs") return repository.logs[more[1] ?? ""] === undefined ? missing : this.#leadsTo(`/logs/${owner}/${name}/${more[1] ?? ""}`, this.redirects - 1);
    return method === "GET" ? missing : json({}, 201);
  }
}

function send(response: ServerResponse, { status = 200, headers = {}, body = "", delayMs = 0, endless = false, silent = false }: HostAnswer): void {
  setTimeout(() => {
    response.writeHead(status, headers);
    if (!endless && !silent) return void response.end(body);
    response.write(body);
    if (!endless) return;
    const more = () => { while (!response.destroyed && response.write(body)); };
    response.on("drain", more);
    more();
  }, delayMs);
}

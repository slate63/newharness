import { createHash } from "node:crypto";
import { createServer, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { zip } from "./archives.ts";
import type { HostKind } from "../../packages/core/src/git-hosts/types.ts";
import type { FakeAnswer } from "./fake-web.ts";

export type FakeCommit = { sha: string; message: string; author: string; /** The account, when the host knows it. */ login?: string; /** GitLab shows this instead of an account. */ email?: string; at: string };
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
  readonly kind: HostKind;
  readonly repositories: Record<string, FakeRepository> = {};
  readonly requests: FakeRequest[] = [];
  /** Accepted sign-ins. Any other is refused. */
  tokens: string[] = [];
  /** Whose tokens they are, and what they may do. Without `scopes` the host does not say, as for a fine-grained token. */
  account: { login: string; scopes?: string } = { login: "ada" };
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
  constructor(kind: HostKind) { this.kind = kind; }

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
    const answer = this.kind === "github" ? this.#github(request, url) : this.kind === "gitlab" ? this.#gitlab(request, url) : this.#forgejo(request, url);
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
    return archiveOf(repository, id, `${owner}-${name}-${id.slice(0, 7)}`);
  }
  #github({ headers, method }: FakeRequest, url: URL): HostAnswer {
    const missing = json({ message: "Not Found" }, 404);
    const path = url.pathname.replace(/^\/api\/v3(?=\/)/, "");
    const token = /^Bearer (.+)$/.exec(headers.authorization ?? "")?.[1];
    if (headers.authorization !== undefined && !(token && this.tokens.includes(token))) return json({ message: "Bad credentials" }, 401);
    if (path === "/meta") return json({ verifiable_password_authentication: true, installed_version: "3.17.0" });
    if (path === "/user") return token ? { ...json({ login: this.account.login }), headers: { "content-type": "application/json", ...(this.account.scopes === undefined ? {} : { "x-oauth-scopes": this.account.scopes }) } } : json({ message: "Requires authentication" }, 401);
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
  /** Tells nobody its version without a sign-in, knows a project by one encoded path, and gives archives itself. */
  #gitlab({ headers }: FakeRequest, url: URL): HostAnswer {
    const missing = (what: string) => json({ message: `404 ${what} Not Found` }, 404);
    if (!url.pathname.startsWith("/api/v4/")) return json({ error: "404 Not Found" }, 404);
    const token = headers["private-token"];
    if (token !== undefined && !this.tokens.includes(token)) return json({ message: "401 Unauthorized" }, 401);
    const [, , , top, id = "", ...rest] = url.pathname.split("/").map(decodeURIComponent);
    if (top === "version") return token ? json({ version: "18.7.0", revision: "ceb07b24cb0" }) : json({ message: "401 Unauthorized" }, 401);
    const { login } = this.account;
    if (top === "user" && token) return json(id === "emails" ? [{ id: 1, email: `second-${login}@mail.example`, confirmed_at: "2026-01-01T00:00:00Z" }, { id: 2, email: "grace@mail.example", confirmed_at: null }] : { id: 5, username: login, email: `${login}@mail.example`, commit_email: `${login}@mail.example`, public_email: "" });
    const repository = top === "projects" ? this.repositories[id] : undefined;
    if (!repository || (repository.private && !token)) return missing("Project");
    const page = `http://${headers.host ?? "host"}/${id}/-`, asked = url.searchParams;
    const newest = <T>(all: T[]) => all.slice(0, Number(asked.get("per_page") ?? 20));
    const [what = "", kind = "", name = "", raw] = rest;
    if (what === "") return json({ id: 7, path_with_namespace: id, default_branch: Object.keys(repository.refs).length ? repository.defaultBranch : null });
    if (what === "repository" && kind === "commits" && name) {
      const commit = commitAt(repository, name);
      return commit ? json({ id: commit, short_id: commit.slice(0, 8) }) : missing("Commit");
    }
    if (what === "repository" && kind === "commits") {
      return json(newest(repository.commits[asked.get("ref_name") ?? repository.defaultBranch] ?? []).map(({ sha, message, author, login: by, email = `${by ?? author}@mail.example`, at }) => ({ id: sha, title: message.split("\n", 1)[0], message, author_name: author, author_email: email, committer_email: email, authored_date: at, created_at: at, web_url: `${page}/commit/${sha}` })));
    }
    if (what === "repository" && kind === "archive.zip") return archiveOf(repository, asked.get("sha") ?? "", `shop-${asked.get("sha") ?? ""}`);
    if (what === "repository" && kind === "files" && raw === "raw") {
      const file = repository.files[asked.get("ref") ?? ""]?.[name];
      return file === undefined ? missing("File") : { headers: { "content-type": "text/plain" }, body: file };
    }
    const numbered = ({ number, title, body, login, at }: FakePull) => ({ iid: number, title, description: body, author: { username: login }, created_at: at, web_url: `${page}/${what}/${number}` });
    if (what === "merge_requests") return json(newest(repository.pulls).map(numbered));
    if (what === "issues") return json(newest(repository.issues).map(numbered));
    if (what === "releases") return json(newest(repository.releases).map(({ tag, name: title, body, login, draft, at }) => ({ tag_name: tag, name: title ?? tag, description: body, released_at: at, author: { username: login }, ...(draft ? { upcoming_release: true } : {}), _links: { self: `${page}/releases/${tag}` } })));
    if (what === "pipelines") {
      const runs = repository.runs.filter((run) => (asked.get("status") !== "failed" || run.conclusion === "failure") && (!asked.get("ref") || run.branch === asked.get("ref")) && (!asked.get("username") || run.login === asked.get("username")?.toLowerCase()));
      return json(newest(runs).map(({ id: run, attempt = 1, name: title, branch, at }) => ({ id: run, status: "failed", ref: branch, name: title, updated_at: at.replace(/00Z$/, `0${attempt}Z`), web_url: `${page}/pipelines/${run}` })));
    }
    return missing("Page");
  }
  /** Forgejo began as a copy of Gitea and is asked in the same way. Only Forgejo knows the first address. */
  #forgejo({ headers }: FakeRequest, url: URL): HostAnswer {
    const missing = json({ message: "The target couldn't be found." }, 404), asked = url.searchParams;
    if (this.kind === "forgejo" && url.pathname === "/api/forgejo/v1/version") return json({ version: "13.0.3+gitea-1.22.0" });
    if (!url.pathname.startsWith("/api/v1/")) return { status: 404, headers: { "content-type": "text/html" }, body: "<h1>Not found</h1>" };
    const token = /^token (.+)$/.exec(headers.authorization ?? "")?.[1];
    if (headers.authorization !== undefined && !(token && this.tokens.includes(token))) return json({ message: "invalid username, password or token" }, 401);
    const [, , , top, owner = "", name = "", what = "", ...more] = url.pathname.split("/").map(decodeURIComponent);
    if (top === "version") return json({ version: this.kind === "gitea" ? "1.25.3" : "13.0.3+gitea-1.22.0" });
    const repository = top === "repos" ? this.repositories[`${owner}/${name}`] : undefined;
    if (!repository || (repository.private && !token)) return missing;
    const page = `http://${headers.host ?? "host"}/${owner}/${name}`;
    const newest = <T>(all: T[]) => all.slice(0, Math.min(50, Number(asked.get("limit") ?? 30)));
    if (what === "") return json({ default_branch: repository.defaultBranch, empty: Object.keys(repository.refs).length === 0 });
    if (what === "commits") {
      if (Object.keys(repository.refs).length === 0) return json({ message: "Git Repository is empty." }, 409);
      const ref = asked.get("sha") ?? repository.defaultBranch, commit = commitAt(repository, ref);
      if (!commit) return missing;
      const all = repository.commits[ref] ?? [{ sha: commit, message: "", author: "Grace", at: "2026-12-23T08:00:00Z" } as FakeCommit];
      return json(newest(all).map(({ sha, message, author, login, at }) => ({ sha, html_url: `${page}/commit/${sha}`, commit: { message, author: { name: author, date: at } }, author: login ? { login } : null })));
    }
    if (what === "archive") return archiveOf(repository, (more[0] ?? "").replace(/\.zip$/, ""), "shop");
    if (what === "raw") {
      const file = repository.files[asked.get("ref") ?? ""]?.[more.join("/")];
      return file === undefined ? missing : { headers: { "content-type": "application/octet-stream" }, body: file };
    }
    const numbered = ({ number, title, body, login, at }: FakePull) => ({ number, title, body, user: { login }, created_at: at, html_url: `${page}/${what}/${number}` });
    // One that cannot be loaded stands there as null.
    if (what === "pulls") return json([...newest(repository.pulls).map(numbered), null]);
    if (what === "issues") return json(newest([...repository.issues, ...(asked.get("type") === "issues" ? [] : repository.pulls)]).map(numbered));
    if (what === "releases") return json(newest(repository.releases.filter(({ draft }) => !draft || asked.get("draft") !== "false")).map(({ id, tag, name: title, body, login, draft = false, at }) => ({ id, tag_name: tag, name: title ?? "", body: body ?? "", draft, published_at: at, author: { login }, html_url: `${page}/releases/tag/${tag}` })));
    return missing;
  }
}

const commitAt = ({ refs }: FakeRepository, ref: string) => refs[`heads/${ref}`] ?? refs[`tags/${ref}`] ?? (Object.values(refs).includes(ref) ? ref : undefined);
function archiveOf(repository: FakeRepository | undefined, commit: string, folder: string): HostAnswer {
  const files = Object.entries(repository?.files[commit] ?? {});
  return { headers: { "content-type": "application/zip" }, body: zip(...files.map(([path, content]) => ({ name: `${folder}/${path}`, content }))) };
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

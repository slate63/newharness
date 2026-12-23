/**
 * How the other hosts are asked was read on 2026-12-23 at
 * GitLab: https://docs.gitlab.com/api/rest/ (base address, encoded paths, pages) and /api/rest/authentication/ (`PRIVATE-TOKEN`, 401),
 * /api/commits/, /api/repositories/ (archive), /api/repository_files/ (one file), /api/projects/, /api/version/,
 * /api/merge_requests/, /api/issues/, /api/releases/, /api/pipelines/ (what is new), /administration/settings/user_and_ip_rate_limits/ (waiting);
 * that the version needs a sign-in stands only in `lib/api/metadata.rb` of its source.
 * Forgejo: https://forgejo.org/docs/latest/user/api-usage/ (sign-in, pages) and https://codeberg.org/swagger.v1.json (every address),
 * and its source for `/api/forgejo/v1/version`, the order of lists and the words to those who are not signed in.
 * Gitea: https://docs.gitea.com/development/api-usage, and the descriptions in `routers/api/v1` of its source.
 */
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { member } from "../../../../tests/fixtures/assistant.ts";
import type { TestClient } from "../../../../tests/fixtures/client.ts";
import { FakeWeb } from "../../../../tests/fixtures/fake-web.ts";
import { type FakeCommit, FakeGitHost, type FakeRepository, type HostAnswer } from "../../../../tests/fixtures/git-host.ts";
import { startTestServer, type TestServer } from "../../../../tests/fixtures/server.ts";
import type { Services } from "../server/services.ts";
import type { UserSpace } from "../users/space.ts";
import { GitHosts, gitHosts, type LookState, type News, type Repository, type SignIn } from "./index.ts";

const [first, second, third] = ["a", "b", "c"].map((sign) => sign.repeat(40)) as [string, string, string];
const token = "glpat-zanzibar", signal = new AbortController().signal, git = { purpose: "git", signal } as const;
const at = "2026-12-23T09:00:00Z", unknown = "The git host does not know this repository, or the token may not see it.";
const unlike = "This address does not answer like GitHub, GitLab, Forgejo or Gitea.";
const commit = (sha: string, more: Partial<FakeCommit> = {}): FakeCommit => ({ sha, message: `Change ${sha.slice(0, 3)}\n\nWhy.`, author: "Grace", login: "grace", at, ...more });
const pull = (number: number, login = "grace") => ({ number, title: `Pull ${number}`, body: null, login, at });
const run = (id: number, more: Partial<FakeRepository["runs"][number]> = {}) => ({ id, name: "Tests", title: "Change", branch: "main", login: "ada", conclusion: "failure" as const, at, ...more });
const bytesOf = async (pieces: AsyncIterable<Uint8Array>) => { const all: Uint8Array[] = []; for await (const piece of pieces) all.push(piece); return Buffer.concat(all); };
const json = (value: unknown, status = 200): HostAnswer => ({ status, headers: { "content-type": "application/json" }, body: JSON.stringify(value) });

/** What differs from kind to kind: where a repository lies, how the token travels, and where things are asked for. */
const kinds = [
  { kind: "github", name: "GitHub", path: "team/shop", signedIn: { authorization: `Bearer ${token}` }, base: "/api/v3/repos/team/shop", archive: `/zipball/${first}`, file: `/contents/src/a%20b.ts?ref=${first}` },
  { kind: "gitlab", name: "GitLab", path: "group/part/shop", signedIn: { "private-token": token }, base: "/api/v4/projects/group%2Fpart%2Fshop", archive: `/repository/archive.zip?sha=${first}`, file: `/repository/files/src%2Fa%20b%2Ets/raw?ref=${first}` },
  { kind: "forgejo", name: "Forgejo", path: "team/shop", signedIn: { authorization: `token ${token}` }, base: "/api/v1/repos/team/shop", archive: `/archive/${first}.zip`, file: `/raw/src/a%20b.ts?ref=${first}` },
  { kind: "gitea", name: "Gitea", path: "team/shop", signedIn: { authorization: `token ${token}` }, base: "/api/v1/repos/team/shop", archive: `/archive/${first}.zip`, file: `/raw/src/a%20b.ts?ref=${first}` },
] as const;

const web = new FakeWeb();
let server: TestServer, ada: TestClient, bob: TestClient, space: UserSpace, bobs: UserSpace, hosts: GitHosts;
const s = () => server.core.services;
const place = (address: string) => new URL(address).host;
const spaceOf = async (client: TestClient) => s().spaces.get((await client.call("server.info", {})).user.id);
beforeAll(async () => {
  server = await startTestServer({ web });
  ada = await server.administrator();
  bob = await member(server, ada);
  [space, bobs] = [await spaceOf(ada), await spaceOf(bob)];
  hosts = gitHosts(s());
}, 60_000);
afterEach(() => { for (const { id } of [space, bobs]) hosts.requests.forget(id); hosts.signIns = () => []; });
afterAll(async () => { await server.stop(); });

describe.each(kinds)("$name", ({ kind, name, path, signedIn, base, archive, file }) => {
  let host: FakeGitHost, project: FakeRepository, repository: Repository;
  const asked = () => host.requests.filter((each) => each.path.startsWith(base));
  const signIn = () => { const account: SignIn = { id: "account-1", address: host.address, userName: "Ada", token }; hosts.signIns = (whose) => (whose.id === space.id ? [account] : []); };
  const look = (what: News["what"][], state: LookState | null, branch: string | null = null) => hosts.look(space, repository, { kinds: what, branch }, state, signal);
  const keys = ({ news }: { news: News[] }) => news.map(({ key }) => key);
  beforeAll(async () => { host = await new FakeGitHost(kind).listen(); });
  beforeEach(async () => {
    Object.assign(host, { requests: [], headers: {}, instead: undefined, tokens: [token] });
    project = host.repository(path, {
      refs: { "heads/main": first, "heads/feature/cart": second, "tags/v1": third }, commits: { main: [commit(first)] },
      files: { [first]: { "src/a b.ts": "let a = 1;\n", ".gitlab-ci.yml": "test: {}\n", "data.json": '{"a":1}', "logo.png": Buffer.from([0, 255, 10]) } },
    });
    repository = { address: host.address, path };
    await ada.confirmed("server.updateSettings", { allowedPrivate: [place(host.address), place(host.storage)], hostList: [] });
  });
  afterAll(() => { host.close(); });

  it("is recognised by its answers, once and without the sign-in", async () => {
    signIn();
    const its = new GitHosts(s());
    s().network.addSource("git", () => its.requests.hosts("git"));
    its.signIns = hosts.signIns;
    for (let times = 0; times < 2; times++) expect((await its.connect(space, repository, git)).adapter).toMatchObject({ kind, name });
    const order = ["/api/forgejo/v1/version", "/api/v1/version", "/api/v4/version", "/api/v3/meta"];
    expect(host.requests.map((each) => each.path)).toEqual(order.slice(0, { forgejo: 1, gitea: 2, gitlab: 3, github: 4 }[kind]));
    expect(JSON.stringify(host.requests)).not.toContain(token);
  });
  it("gives the commit of a branch, a tag, a commit and the default branch", async () => {
    signIn();
    for (const [ref, sha] of [["feature/cart", second], ["v1", third], [third, third]] as const) expect(await hosts.commitOf(space, repository, ref, git)).toEqual({ commit: sha, ref });
    expect(await hosts.commitOf(space, repository, null, git)).toEqual({ commit: first, ref: "main" });
    expect(asked().length).toBeGreaterThanOrEqual(5);
    for (const { headers } of asked()) expect(headers).toMatchObject(signedIn);
  });
  it("says in words what is missing", async () => {
    await expect(hosts.commitOf(space, repository, "gone?x=1#y", git)).rejects.toThrow("This repository has no branch, tag or commit gone?x=1#y.");
    for (const ref of ["main", null]) await expect(hosts.commitOf(space, { ...repository, path: "team/gone" }, ref, git)).rejects.toThrow(unknown);
    project.private = true;
    await expect(hosts.commitOf(space, repository, "main", git)).rejects.toThrow(unknown);
    signIn();
    expect((await hosts.commitOf(space, repository, "main", git)).commit).toBe(first);
    host.tokens = [];
    await expect(hosts.commitOf(space, repository, "main", git)).rejects.toThrow("The git host refused the token. It may have ended. Enter a new one.");
    host.instead = () => ({ body: "<html>" });
    await expect(hosts.commitOf(space, repository, "main", git)).rejects.toThrow(`${name} gave an answer that cannot be used.`);
  });
  it("gives an archive up to a limit", async () => {
    const get = (mostBytes: number, sha = first) => hosts.archive(space, repository, sha, { ...git, mostBytes });
    const bytes = await bytesOf(await get(1_000_000));
    expect(bytes.subarray(0, 2).toString()).toBe("PK");
    expect(bytes.toString("latin1")).toContain("/data.json");
    expect(asked().map((each) => each.path)).toEqual([base + archive]);
    await expect(get(50).then(bytesOf)).rejects.toThrow("The answer of 127.0.0.1 is larger than 50 bytes.");
    await expect(hosts.archive(space, { ...repository, path: "team/gone" }, first, { ...git, mostBytes: 50 }).then(bytesOf)).rejects.toThrow();
  });
  it("gives a file as its bytes, or not at all", async () => {
    const get = (wanted: string, mostBytes = 1000) => hosts.file(space, repository, first, wanted, { ...git, mostBytes });
    expect(Buffer.from((await get("src/a b.ts")) ?? []).toString()).toBe("let a = 1;\n");
    expect(asked().at(-1)?.path).toBe(base + file);
    expect(Buffer.from((await get("logo.png")) ?? [])).toEqual(Buffer.from([0, 255, 10]));
    expect(Buffer.from((await get("data.json")) ?? []).toString()).toBe('{"a":1}');
    expect(Buffer.from((await get(".gitlab-ci.yml")) ?? []).toString()).toBe("test: {}\n");
    for (const none of ["gone.ts", "src"]) expect(await get(none)).toBeUndefined();
    await expect(get("src/a b.ts", 5)).rejects.toThrow("larger than 5 bytes");
  });

  it("notes where things stand first, and then tells of new commits", async () => {
    signIn();
    const begun = await look(["commits"], null);
    expect(begun).toMatchObject({ news: [], waitMs: 300_000, unsupported: [] });
    project.commits.main = [commit(third, { login: "ada", author: "ada" }), commit(second), commit(first)];
    const { news, state } = await look(["commits"], begun.state);
    expect(news).toEqual([
      { what: "commits", key: second, title: "Change bbb", author: kind === "gitlab" ? "Grace" : "grace", own: false, address: `${host.address}/${path}/${kind === "gitlab" ? "-/" : ""}commit/${second}`, at, text: "Change bbb\n\nWhy." },
      expect.objectContaining({ key: third, author: "ada", own: true }),
    ]);
    expect(await look(["commits"], state)).toEqual({ news: [], state, waitMs: 300_000, unsupported: [] });
    expect(asked().at(-1)?.headers["if-none-match"]).toBe(state.tags.commits);
    project.commits["feature/cart"] = [commit(second)];
    expect(keys(await look(["commits"], state, "feature/cart"))).toEqual([]);
    expect(new URL(asked().at(-1)?.path ?? "", host.address).search).toContain("feature%2Fcart");
    hosts.signIns = () => [];
    expect((await look(["commits"], state)).waitMs).toBe(900_000);
  });
  it("tells of pull requests, issues, releases and, where it can, failed runs", async () => {
    signIn();
    const every: News["what"][] = ["pull-requests", "issues", "releases", "failed-runs"], hasRuns = kind === "github" || kind === "gitlab";
    const { state, unsupported } = await look(every, null);
    expect(unsupported).toEqual(hasRuns ? [] : ["failed-runs"]);
    project.pulls = [pull(3, "ada")];
    project.issues = [pull(2)];
    project.releases = [{ id: 6, tag: "v2", name: null, body: null, login: "ada", draft: true, at }, { id: 5, tag: "v1", name: "One", body: "Notes", login: "ada", at }];
    project.runs = [run(9), run(8, { conclusion: "success" })];
    const { news, state: next } = await look(every, state);
    expect(news.map(({ what, title, own }) => [what, title, own])).toEqual([
      ["pull-requests", `${kind === "gitlab" ? "!" : "#"}3 Pull 3`, true], ["issues", "#2 Pull 2", false], ["releases", "One", true], ...(hasRuns ? [["failed-runs", "Tests", true]] : []),
    ]);
    // The draft is published, and a run fails again.
    project.releases[0] = { ...(project.releases[0] as FakeRepository["releases"][number]), draft: false };
    project.runs = [run(9, { attempt: 2 })];
    expect((await look(every, next)).news.map(({ what, title }) => [what, title])).toEqual([["releases", "v2"], ...(hasRuns ? [["failed-runs", "Tests"]] : [])]);
  });
  it("gives at most 50, and takes no old one for new when others go away", async () => {
    project.pulls = Array.from({ length: 80 }, (_, index) => pull(80 - index));
    const { state } = await look(["pull-requests"], null);
    project.pulls.splice(3, 5);
    project.pulls.unshift(pull(81));
    const next = await look(["pull-requests"], state);
    expect(keys(next)).toEqual(["81"]);
    project.pulls.unshift(...Array.from({ length: 70 }, (_, index) => pull(151 - index)));
    const many = keys(await look(["pull-requests"], next.state));
    expect([many.length, many[0], many.at(-1)]).toEqual([50, "102", "151"]);
  });
  it("knows that a shorter page was cut when the host names a next one", async () => {
    const link = { link: `<${host.address}/x?page=2>; rel="next", <${host.address}/x?page=9>; rel="last"` };
    project.pulls = [pull(3), pull(2)];
    host.headers = link;
    const { state } = await look(["pull-requests"], null);
    project.pulls = [pull(3), pull(1)];
    expect(keys(await look(["pull-requests"], state))).toEqual([]);
  });
  it("begins with nothing in a repository without a commit", async () => {
    const { refs, commits } = project;
    [project.refs, project.commits] = [{}, {}];
    if (kind === "github") host.instead = ({ path: at }) => (at.includes("/commits") ? json({ message: "Git Repository is empty." }, 409) : undefined);
    await expect(hosts.commitOf(space, repository, null, git)).rejects.toThrow("This repository holds no commit yet.");
    const { state } = await look(["commits"], null);
    host.instead = undefined;
    Object.assign(project, { refs, commits });
    expect(keys(await look(["commits"], state))).toEqual([first]);
  });
});

describe("other hosts", () => {
  const from = (address: string, path = "team/shop") => hosts.commitOf(space, { address, path }, "main", git);
  it("are found by their answers, not by their names", async () => {
    web.site("gitlab.example.org", (path, headers) => forge.answer({ path, headers }));
    const forge = new FakeGitHost("forgejo");
    forge.repository("team/shop", { refs: { "heads/main": first } });
    expect((await from("http://gitlab.example.org")).commit).toBe(first);
  });
  it("say so when another kind of server answers", async () => {
    const answers: Record<string, HostAnswer> = {
      page: { body: "<h1>Hello</h1>" }, version: json({ version: 3 }), closed: json({}, 401), refusing: json({ message: "Forbidden" }, 403), "sign-in": { status: 302, headers: { location: "http://login.example.org/" } },
    };
    for (const [name, answer] of Object.entries(answers)) {
      web.site(`${name}.example.org`, () => answer);
      await expect(from(`http://${name}.example.org`), name).rejects.toThrow(unlike);
    }
  });
  it("are not guessed at while one is down or asks to wait", async () => {
    web.site("down.example.org", () => ({ status: 502, body: "" }));
    await expect(from("http://down.example.org")).rejects.toThrow("down.example.org answered with an error (502).");
    web.site("busy.example.org", () => ({ status: 429, headers: { "retry-after": "60" }, body: "Retry later" }));
    await expect(from("http://busy.example.org")).rejects.toThrow("busy.example.org asks us to wait until");
  });
  it.each(["forgejo", "gitea"] as const)("are recognised when they show nothing without a sign-in: %s", async (kind) => {
    const forge = new FakeGitHost(kind), name = `closed-${kind}.example.org`;
    forge.tokens = [token];
    forge.repository("team/shop", { refs: { "heads/main": first } });
    forge.instead = ({ path, headers }) => (path.startsWith(kind === "forgejo" ? "/api/" : "/api/v1/") && !headers.authorization ? json({ message: "Only signed in user is allowed to call APIs." }, 403) : undefined);
    web.site(name, (path, headers) => forge.answer({ path, headers }));
    await expect(from(`http://${name}`)).rejects.toThrow(unknown);
    hosts.signIns = () => [{ id: "account-2", address: `http://${name}`, userName: "Ada", token }];
    expect((await from(`http://${name}`)).commit).toBe(first);
    expect((await hosts.connect(space, { address: `http://${name}`, path: "team/shop" }, git)).adapter.kind).toBe(kind);
  });
  it("tell when an issue list is switched off, and when a branch is gone", async () => {
    const forge = new FakeGitHost("gitea"), repository = { address: "http://gitea.example.org", path: "team/shop" };
    forge.repository("team/shop", { refs: { "heads/main": first }, commits: { main: [commit(first)] } });
    forge.instead = ({ path }) => (path.includes("/issues") ? json({}, 404) : undefined);
    web.site("gitea.example.org", (path, headers) => forge.answer({ path, headers }));
    const look = (what: News["what"], branch: string | null, path = repository.path) => hosts.look(space, { ...repository, path }, { kinds: [what], branch }, null, signal);
    expect((await look("issues", null)).unsupported).toEqual(["issues"]);
    await expect(look("issues", null, "team/gone")).rejects.toThrow(unknown);
    await expect(look("commits", "gone")).rejects.toThrow("This repository has no branch, tag or commit gone.");
  });
  it("are left alone until GitLab's allowance begins anew", async () => {
    const lab = new FakeGitHost("gitlab"), repository = { address: "http://lab.example.org", path: "group/part/shop" };
    lab.repository("group/part/shop", { refs: { "heads/main": first }, commits: { main: [commit(first)] } });
    web.site("lab.example.org", (path, headers) => lab.answer({ path, headers }));
    await hosts.connect(space, repository, git);
    lab.headers = { "ratelimit-remaining": "0", "ratelimit-reset": String(Math.ceil(Date.now() / 1000) + 1800) };
    const { waitMs } = await hosts.look(space, repository, { kinds: ["commits"], branch: null }, null, signal);
    expect(waitMs).toBeGreaterThan(900_000);
    const before = lab.requests.length;
    await expect(hosts.commitOf(space, repository, "main", git)).rejects.toThrow("GitLab asks us to wait until");
    expect(lab.requests.length).toBe(before);
  });
  it("for gitlab.com are known by name, and a member may reach them only from the list", async () => {
    const lab = new FakeGitHost("gitlab"), seen: string[] = [];
    lab.repository("group/part/shop", { refs: { "heads/main": first } });
    const made = new GitHosts({ ...s(), fetchFor: () => async (url, init) => {
      const { origin, pathname, search } = new URL(url);
      seen.push(origin + pathname);
      const { status = 200, headers, body = "" } = lab.answer({ path: pathname + search, headers: init?.headers ?? {} });
      return new Response(typeof body === "string" ? body : new Uint8Array(body), { status, headers: headers ?? {} });
    } } as Services);
    const itself = { address: "https://gitlab.com", path: "group/part/shop" };
    await expect(made.commitOf(bobs, itself, "main", git)).rejects.toThrow("gitlab.com is not on the administrator's list of hosts.");
    await ada.confirmed("server.updateSettings", { hostList: ["gitlab.com"] });
    expect((await made.commitOf(bobs, itself, "main", git)).commit).toBe(first);
    expect(seen).toEqual(["https://gitlab.com/api/v4/projects/group%2Fpart%2Fshop/repository/commits/main"]);
  });
  it("tell at GitLab what the account did itself, by its addresses and its name", async () => {
    const lab = await new FakeGitHost("gitlab").listen();
    try {
      await ada.confirmed("server.updateSettings", { allowedPrivate: [place(lab.address)], hostList: [] });
      lab.tokens = [token];
      hosts.signIns = () => [{ id: "account-1", address: lab.address, userName: "ada", token }];
      const project = lab.repository("group/shop", { refs: { "heads/main": first }, commits: { main: [commit(first)] } }), repository = { address: lab.address, path: "group/shop" };
      const look = (state: LookState | null) => hosts.look(space, repository, { kinds: ["commits", "failed-runs"], branch: "main" }, state, signal);
      const { state } = await look(null), sha = (digit: number) => String(digit).repeat(40);
      const emails = ["Ada@Mail.example", "second-ada@mail.example", "5-ada@users.noreply.gitlab.com", "15-ada@users.noreply.gitlab.com", "grace@mail.example"];
      project.commits.main = [...emails.map((email, index) => commit(sha(index + 1), { email })), commit(first)];
      project.runs = [run(9), run(8, { login: "grace" })];
      const { news, state: next } = await look(state);
      expect(news.map(({ own }) => own)).toEqual([false, false, true, true, true, false, true]);
      // The host asks to wait before it said whose they are: nothing is told, and nothing is lost.
      project.commits.main.unshift(commit(sha(6), { email: "ada@mail.example" }));
      lab.instead = ({ path: at }) => (at.endsWith("/user") ? { status: 429, headers: { "retry-after": "1" }, body: "" } : undefined);
      const waiting = await look(next);
      expect(waiting.news).toEqual([]);
      hosts.requests.forget(space.id);
      lab.instead = undefined;
      expect((await look(waiting.state)).news.map(({ key, own }) => [key, own])).toEqual([[sha(6), true]]);
    } finally { lab.close(); }
  });
  it("are read from the address GitLab shows for a folder", () => {
    expect(hosts.parse("https://gitlab.com/group/part/shop/-/tree/main/x/y")).toEqual({ repository: { address: "https://gitlab.com", path: "group/part/shop" }, ref: "main", folder: "x/y" });
  });
});

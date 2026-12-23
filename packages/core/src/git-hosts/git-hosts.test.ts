/**
 * How GitHub is asked was read on 2026-12-23 at
 * https://docs.github.com/en/rest/using-the-rest-api/getting-started-with-the-rest-api (base address, sign-in, user agent, version),
 * https://docs.github.com/en/enterprise-server@3.17/rest/meta/meta (Enterprise: `/api/v3`, and how it is recognised),
 * https://docs.github.com/en/rest/commits/commits (commit of a ref, `application/vnd.github.sha`, 409 and 422),
 * https://docs.github.com/en/rest/repos/contents (one file, archives and their redirect),
 * https://docs.github.com/en/rest/actions/workflow-runs, /pulls/pulls, /issues/issues and /releases/releases (what is new),
 * https://docs.github.com/en/rest/using-the-rest-api/best-practices-for-using-the-rest-api and /troubleshooting-the-rest-api (waiting, `etag`, missing rights).
 */
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { member } from "../../../../tests/fixtures/assistant.ts";
import type { TestClient } from "../../../../tests/fixtures/client.ts";
import { FakeWeb } from "../../../../tests/fixtures/fake-web.ts";
import { type FakeCommit, FakeGitHost, type FakeRepository, type FakeRequest } from "../../../../tests/fixtures/git-host.ts";
import { startTestServer, type TestServer } from "../../../../tests/fixtures/server.ts";
import type { Services } from "../server/services.ts";
import type { UserSpace } from "../users/space.ts";
import { GitHosts, gitHosts, type LookState, type News, type Repository, type SignIn } from "./index.ts";

const [first, second, third] = ["a", "b", "c"].map((sign) => sign.repeat(40)) as [string, string, string];
const token = "ghp_zanzibar";
const commit = (sha: string, more: Partial<FakeCommit> = {}): FakeCommit => ({ sha, message: `Change ${sha.slice(0, 3)}\n\nWhy.`, author: "Grace", login: "grace", at: "2026-12-23T08:00:00Z", ...more });
const bytesOf = async (pieces: AsyncIterable<Uint8Array>) => { const all: Uint8Array[] = []; for await (const piece of pieces) all.push(piece); return Buffer.concat(all); };
/** Asked to find out what kind of host it is. */
const isFinding = (path: string) => /\/(?:meta|version)$/.test(path);
const signal = new AbortController().signal;
const git = { purpose: "git", signal } as const;

describe("the address of a repository", () => {
  const { parse } = new GitHosts({} as Services);
  it("is read with its ref and folder", () => {
    const at = (address: string, path: string, ref: string | null = null, folder = "") => ({ repository: { address, path }, ref, folder });
    expect(parse("https://github.com/a/b/tree/main/x/y")).toEqual(at("https://github.com", "a/b", "main", "x/y"));
    expect(parse("https://github.com/a/b.git#v1")).toEqual(at("https://github.com", "a/b", "v1"));
    expect(parse("https://git.example.org/g/s/n")).toEqual(at("https://git.example.org", "g/s/n"));
    expect(parse(" https://github.com./a/b/ ")).toEqual(at("https://github.com", "a/b"));
    expect(parse("http://git.example.org:3000/a/b/tree/feature%20x#readme")).toEqual(at("http://git.example.org:3000", "a/b", "feature x"));
    expect(parse("https://github.com/a/tree")).toEqual(at("https://github.com", "a/tree"));
  });
  it.each([
    "", "a/b", "git@github.com:a/b.git", "ssh://git@github.com/a/b", "file:///a/b", "https://github.com", "https://github.com/a", "https://github.com/a/b/pull/3", "https://user:pass@github.com/a/b", "https://token@github.com/a/b",
    "https://github.com/a/..%2f..%2fuser", "https://github.com/a/b%5c..", "https://github.com/a/b#../../user", "https://github.com/a/b/tree/main/%2e%2e%2fx", "https://github.com/a/%", "https://github.com/a//b", `https://github.com/a/${"b".repeat(2000)}`,
  ])("is not %s", (address) => { expect(parse(address)).toBeUndefined(); });
});

describe("git hosts", () => {
  const web = new FakeWeb();
  let host: FakeGitHost, server: TestServer, ada: TestClient, bob: TestClient, space: UserSpace, bobs: UserSpace, hosts: GitHosts, repository: Repository, project: FakeRepository, account: SignIn;
  const s = () => server.core.services;
  const allow = (change: { allowedPrivate?: string[]; hostList?: string[]; offline?: boolean }) => ada.confirmed("server.updateSettings", change);
  const place = (address: string) => new URL(address).host;
  const asked = (part = "") => host.requests.filter(({ path }) => path.includes(part) && !isFinding(path));
  const open = (purpose: "git" | "plugin" = "git") => s().network.current().hosts[purpose] ?? [];
  const spaceOf = async (client: TestClient) => s().spaces.get((await client.call("server.info", {})).user.id);
  const signIn = () => { hosts.signIns = (whose) => (whose.id === space.id ? [account] : []); };
  /** One that gives up sooner. */
  const hasty = (waits: { withoutProgressMs?: number; betweenChangesMs?: number }) => {
    const made = new GitHosts(s(), waits);
    s().network.addSource("git", () => made.requests.hosts("git"));
    return made;
  };

  beforeAll(async () => {
    host = await new FakeGitHost("github").listen();
    server = await startTestServer({ web });
    ada = await server.administrator();
    bob = await member(server, ada);
    [space, bobs] = [await spaceOf(ada), await spaceOf(bob)];
    hosts = gitHosts(s());
    account = { id: "account-1", address: host.address, userName: "Ada", token };
  }, 60_000);
  beforeEach(async () => {
    host.tokens = [token];
    project = host.repository("team/shop", {
      refs: { "heads/main": first, "heads/feature/cart": second, "tags/v1": third },
      commits: { main: [commit(first)] },
      files: { [first]: { "src/a b.ts": "let a = 1;\n", "data.json": '{"a":1}', "logo.png": Buffer.from([0, 255, 10]) } },
    });
    repository = { address: host.address, path: "team/shop" };
    await allow({ allowedPrivate: [place(host.address), place(host.storage)], hostList: [], offline: false });
  });
  afterEach(() => {
    vi.useRealTimers();
    Object.assign(host, { requests: [], headers: {}, instead: undefined, redirects: 1, mostAtOnce: 0, closed: 0 });
    // What a host asked for stays with a person. Each test begins without.
    for (const { id } of [space, bobs]) hosts.requests.forget(id);
    hosts.signIns = () => [];
    expect([...open(), ...open("plugin")]).toEqual([]);
  });
  afterAll(async () => { await server.stop(); host.close(); });

  describe("a commit", () => {
    it("is found for a branch, a tag, a commit and the default branch", async () => {
      expect(await hosts.commitOf(space, repository, "feature/cart", git)).toEqual({ commit: second, ref: "feature/cart" });
      expect(await hosts.commitOf(space, repository, "v1", git)).toEqual({ commit: third, ref: "v1" });
      expect(await hosts.commitOf(space, repository, third, git)).toEqual({ commit: third, ref: third });
      expect(await hosts.commitOf(space, repository, null, git)).toEqual({ commit: first, ref: "main" });
      expect(asked()[0]?.headers).toMatchObject({ accept: "application/vnd.github.sha", "user-agent": expect.stringMatching(/^NewHarness\//), "x-github-api-version": "2022-11-28" });
    });
    it("is refused in words when it, the repository or the right to it is missing", async () => {
      await expect(hosts.commitOf(space, repository, "gone", git)).rejects.toThrow("This repository has no branch, tag or commit gone.");
      const unknown = "The git host does not know this repository, or the token may not see it.";
      await expect(hosts.commitOf(space, { ...repository, path: "team/gone" }, null, git)).rejects.toThrow(unknown);
      project.private = true;
      await expect(hosts.commitOf(space, repository, "main", git)).rejects.toThrow(unknown);
      signIn();
      expect((await hosts.commitOf(space, repository, "main", git)).commit).toBe(first);
      host.tokens = [];
      await expect(hosts.commitOf(space, repository, "main", git)).rejects.toThrow("The git host refused the token. It may have ended. Enter a new one.");
      host.instead = () => ({ status: 403, headers: { "x-accepted-github-permissions": "pull_requests=write,contents=read; issues=write" }, body: "{}" });
      await expect(hosts.commitOf(space, repository, "main", git)).rejects.toThrow("The token may not do this. It needs: Pull requests, write; Contents, read.");
      host.instead = () => ({ status: 502, body: token });
      await expect(hosts.commitOf(space, repository, "main", git)).rejects.toThrow("127.0.0.1 answered with an error (502).");
      host.instead = () => ({ body: "<html>" });
      await expect(hosts.commitOf(space, repository, "main", git)).rejects.toThrow("GitHub gave an answer that cannot be used.");
    });
    it("is not asked for with a name that leads elsewhere", async () => {
      for (const path of ["../..", "team/..", "team/../../user", "team", "team/", "team\\shop/x"]) await expect(hosts.commitOf(space, { ...repository, path }, "main", git)).rejects.toThrow("That is not the address of a repository.");
      for (const ref of ["..", "../../..", "a/../b", ""]) await expect(hosts.commitOf(space, repository, ref, git)).rejects.toThrow("That is not the name of a branch");
      const { ask } = await hosts.connect(space, repository, git);
      for (const path of ["/repos/../user", "/repos/%2e%2e/user", "/repos/.%2E?x", "/repos\\..\\user", "@evil.example/"]) await expect(ask(path)).rejects.toThrow("That is not a name a git host knows.");
      await expect(hosts.archive(space, repository, "main", { ...git, mostBytes: 10 })).rejects.toThrow("That is not a full commit id.");
      await expect(hosts.file(space, repository, first, "../x", { ...git, mostBytes: 10 })).rejects.toThrow("That is not the path of a file.");
      expect(asked()).toEqual([]);
      // A sign in a name does not become a part of the request.
      await expect(hosts.commitOf(space, repository, "main?x=1#y", git)).rejects.toThrow("no branch");
      expect(asked().at(-1)?.path).toMatch(/\/commits\/main%3Fx%3D1%23y$/);
    });
  });

  describe("an archive", () => {
    const archive = (mostBytes = 1_000_000, by = hosts, until = signal) => by.archive(space, repository, first, { purpose: "git", signal: until, mostBytes });
    it("comes from the storage host, which gets no sign-in", async () => {
      signIn();
      const bytes = await bytesOf(await archive());
      expect(bytes.subarray(0, 2).toString()).toBe("PK");
      expect(bytes.toString("latin1")).toContain("team-shop-aaaaaaa/data.json");
      const [asking, stored] = asked();
      expect(asking).toMatchObject({ storage: false, path: `/api/v3/repos/team/shop/zipball/${first}`, headers: { authorization: `Bearer ${token}` } });
      expect(stored?.storage).toBe(true);
      expect(JSON.stringify(stored)).not.toContain(token);
      expect(Object.keys(stored?.headers ?? {})).not.toContain("authorization");
    });
    it("follows three redirects and not four", async () => {
      host.redirects = 3;
      expect((await bytesOf(await archive())).length).toBeGreaterThan(100);
      host.redirects = 4;
      await expect(archive()).rejects.toThrow("127.0.0.1 leads on in a way that is not followed.");
    });
    it("gets no sign-in when it is led back to the host either", async () => {
      signIn();
      host.instead = ({ storage, path }) => (storage ? { status: 302, headers: { location: `${host.address}/api/v3/back` } } : path.endsWith("/back") ? { body: "back" } : undefined);
      expect((await bytesOf(await archive())).toString()).toBe("back");
      expect(asked("/back")[0]?.headers.authorization).toBeUndefined();
    });
    it("ends above its limit, also when it never ends by itself", async () => {
      await expect(archive(50).then(bytesOf)).rejects.toThrow("The answer of 127.0.0.1 is larger than 50 bytes.");
      host.instead = ({ storage }) => (storage ? { body: Buffer.alloc(65_536), endless: true } : undefined);
      await expect(archive(3_000_000).then(bytesOf)).rejects.toThrow("The answer of 127.0.0.1 is larger than 3 MB.");
      await vi.waitFor(() => { expect(host.closed).toBe(host.requests.length); });
    });
    it("lets go of the host when it stands still, is given up or is left unread", async () => {
      host.instead = ({ storage }) => (storage ? { body: "PK", silent: true } : undefined);
      const soon = hasty({ withoutProgressMs: 200 });
      await expect(archive(1000, soon).then(bytesOf)).rejects.toThrow("127.0.0.1 does not answer.");
      await archive(1000, soon);
      expect(open()).toEqual([place(host.storage)]);
      await vi.waitFor(() => { expect(open()).toEqual([]); });
      const stop = new AbortController(), pieces = await archive(1000, hosts, stop.signal);
      stop.abort(new Error("Given up."));
      await expect(bytesOf(pieces)).rejects.toThrow("Given up.");
      for await (const piece of await archive()) { expect(piece.length).toBe(2); break; }
      expect(open()).toEqual([]);
      host.instead = undefined;
      expect((await hosts.commitOf(space, repository, "main", git)).commit).toBe(first);
    });
  });

  describe("a file", () => {
    const file = (path: string, mostBytes = 1000) => hosts.file(space, repository, first, path, { ...git, mostBytes });
    it("comes as its bytes, or not at all", async () => {
      expect(Buffer.from((await file("logo.png")) ?? [])).toEqual(Buffer.from([0, 255, 10]));
      expect(Buffer.from((await file("src/a b.ts")) ?? []).toString()).toBe("let a = 1;\n");
      expect(Buffer.from((await file("data.json")) ?? []).toString()).toBe('{"a":1}');
      expect(await file("gone.ts")).toBeUndefined();
      // A folder is no file.
      expect(await file("src")).toBeUndefined();
      await expect(file("src/a b.ts", 5)).rejects.toThrow("larger than 5 bytes");
    });
    it("has a limit when nobody gives one", async () => {
      host.instead = ({ path }) => (isFinding(path) ? undefined : { body: Buffer.alloc(65_536), endless: true });
      const { ask } = await hosts.connect(space, repository, git);
      await expect(ask("/x")).rejects.toThrow("The answer of 127.0.0.1 is larger than 5 MB.");
    });
  });

  describe("the way there", () => {
    it("is open only while a request runs, and for its purpose alone", async () => {
      const seen: { git: string[]; plugin: string[]; storage: boolean }[] = [];
      host.instead = ({ storage }) => { seen.push({ git: open(), plugin: open("plugin"), storage }); return undefined; };
      await bytesOf(await hosts.archive(space, repository, first, { purpose: "plugin", signal, mostBytes: 1_000_000 }));
      expect(open("plugin")).toEqual([]);
      await hosts.commitOf(space, repository, "main", git);
      expect(seen.slice(-3)).toEqual([
        { git: [], plugin: [place(host.address)], storage: false }, { git: [], plugin: [place(host.storage)], storage: true }, { git: [place(host.address)], plugin: [], storage: false },
      ]);
      expect(open()).toEqual([]);
      const { status } = await s().fetchFor("git", space.id)(`${host.address}/`).catch(() => ({ status: "refused" }));
      expect(status).toBe("refused");
    });
    it("takes one request at a time for each person and host", async () => {
      await hosts.commitOf(space, repository, "main", git);
      host.instead = () => ({ delayMs: 100, body: first });
      host.mostAtOnce = 0;
      await Promise.all(["main", "v1", "feature/cart"].map((ref) => hosts.commitOf(space, repository, ref, git)));
      expect(host.mostAtOnce).toBe(1);
      expect(open()).toEqual([]);
    });
    it("leaves a second between two changes", async () => {
      const { ask } = await hosts.connect(space, repository, git);
      await Promise.all([ask("/repos/team/shop/pulls", { method: "POST", body: { title: "é" } }), ask("/repos/team/shop/pulls", { method: "POST" }), ask("/repos/team/shop")]);
      const [one, two] = asked().filter(({ method }) => method === "POST");
      expect(one).toMatchObject({ body: '{"title":"é"}', headers: { "content-type": "application/json" } });
      expect((two?.at ?? 0) - (one?.at ?? 0)).toBeGreaterThan(950);
    });
    it("is refused to a member whose host is not on the list, by name and port", async () => {
      const other = new FakeGitHost("github"), wanted = { address: "http://git.example.org:3000", path: "team/shop" };
      other.repositories["team/shop"] = project;
      web.site("git.example.org", (path, headers) => other.answer({ path, headers }));
      const from = (address: string) => hosts.commitOf(bobs, { ...wanted, address }, "main", git);
      await expect(from(wanted.address)).rejects.toThrow("git.example.org is not on the administrator's list of hosts. Ask them to add it.");
      await allow({ hostList: ["git.example.org:3000"] });
      expect(await from(wanted.address)).toEqual({ commit: first, ref: "main" });
      const before = other.requests.length;
      for (const address of ["http://git.example.org:4000", "http://git.example.org", "https://git.example.org", "http://git.example.org.evil.example:3000"]) await expect(from(address)).rejects.toThrow("is not on the administrator's list of hosts");
      // Taken off the list, it is closed at once, although it is known already.
      await allow({ hostList: [] });
      await expect(from(wanted.address)).rejects.toThrow("is not on the administrator's list of hosts");
      expect(other.requests.length).toBe(before);
    });
    it("does not lead to a private address that is not listed", async () => {
      await allow({ allowedPrivate: [] });
      await expect(hosts.commitOf(space, { ...repository, path: "team/shop" }, "main", git)).rejects.toThrow("127.0.0.1 is a private address the administrator has not listed.");
      await allow({ allowedPrivate: [place(host.address)] });
      await expect(hosts.archive(space, repository, first, { ...git, mostBytes: 1000 })).rejects.toThrow("127.0.0.1 is a private address the administrator has not listed.");
      expect(host.requests.some(({ storage }) => storage)).toBe(false);
    });
    it("does not lead from the internet to a listed service at home", async () => {
      const outside = new FakeGitHost("github");
      outside.storage = host.storage;
      outside.repositories["team/shop"] = project;
      web.site("forge.example.org", (path, headers) => outside.answer({ path, headers }));
      await expect(hosts.archive(space, { address: "http://forge.example.org", path: "team/shop" }, first, { ...git, mostBytes: 1000 })).rejects.toThrow("forge.example.org leads on to 127.0.0.1, which is not allowed.");
      // A member may be led to another service at home only when it is on the list.
      await allow({ hostList: [place(host.address)] });
      await expect(hosts.archive(bobs, repository, first, { ...git, mostBytes: 1000 })).rejects.toThrow("which is not allowed.");
      expect(host.requests.some(({ storage }) => storage)).toBe(false);
      await allow({ hostList: [place(host.address), place(host.storage)] });
      expect((await bytesOf(await hosts.archive(bobs, repository, first, { ...git, mostBytes: 10_000 }))).length).toBeGreaterThan(100);
    });
    it("keeps to the host for everything but archives and logs", async () => {
      signIn();
      project.logs["7"] = "npm test failed";
      const { ask } = await hosts.connect(space, repository, git);
      await expect(ask("/repos/team/shop/actions/jobs/7/logs")).rejects.toThrow("leads on in a way that is not followed");
      expect(asked().some(({ storage }) => storage)).toBe(false);
      expect(Buffer.from((await ask("/repos/team/shop/actions/jobs/7/logs", { anywhere: true })).body).toString()).toBe("npm test failed");
      // A repository with a new name is still at the same host.
      host.instead = ({ path }) => (path.includes("/old/") ? { status: 301, headers: { location: "/api/v3/repos/team/shop" } } : undefined);
      expect((await ask("/repos/old/shop")).status).toBe(200);
      expect(asked().at(-1)?.headers.authorization).toBe(`Bearer ${token}`);
      await expect(ask("/repos/old/shop", { method: "POST", body: {} })).rejects.toThrow("not followed");
      for (const location of ["ftp://127.0.0.1/x", `${host.address.replace("//", "//user:pass@")}/x`, "http://"]) {
        host.instead = () => ({ status: 302, headers: { location } });
        await expect(ask("/x", { anywhere: true })).rejects.toThrow("not followed");
      }
    });
    it("says when another kind of server answers, or nobody", async () => {
      web.site("plain.example.org", () => ({ body: "<h1>Hello</h1>" }));
      web.site("closed.example.org", () => ({ status: 401, body: "{}" }));
      for (const name of ["plain", "closed"]) await expect(hosts.commitOf(space, { address: `http://${name}.example.org`, path: "a/b" }, "main", git)).rejects.toThrow("This address does not answer like GitHub, GitLab, Forgejo or Gitea.");
      await expect(hosts.commitOf(space, { address: "http://nobody.example.org", path: "a/b" }, "main", git)).rejects.toThrow("nobody.example.org does not answer.");
      await allow({ offline: true });
      await expect(hosts.commitOf(space, repository, "main", git)).rejects.toThrow("The server's offline mode is on.");
    });
  });

  describe("a sign-in", () => {
    it("goes only to its own address, and never to find out what a host is", async () => {
      const other = new FakeGitHost("github");
      other.repositories["team/shop"] = project;
      for (const port of ["", ":3000"]) web.site("same.example.org", (path, headers) => other.answer({ path, headers, storage: false, body: port }));
      const at = (address: string) => ({ address, path: "team/shop" });
      hosts.signIns = () => [{ ...account, address: "http://same.example.org:3000" }];
      other.tokens = [token];
      for (const address of ["http://same.example.org", "http://same.example.org:4000"]) await hosts.commitOf(space, at(address), "main", git);
      expect(JSON.stringify(other.requests)).not.toContain(token);
      await hosts.commitOf(space, at("http://same.example.org:3000"), "main", git);
      expect(other.requests.slice(-2).map(({ path, headers }) => [path.replace("/api/v3", ""), headers.authorization])).toEqual([["/meta", undefined], ["/repos/team/shop/commits/main", `Bearer ${token}`]]);
    });
    it("is not taken when none is wanted, and must fit when one is named", async () => {
      signIn();
      const look = (hostId: string | null) => hosts.look(space, repository, { kinds: ["commits"], branch: null, hostId }, null, signal);
      await look(null);
      expect(asked().at(-1)?.headers.authorization).toBeUndefined();
      await look("account-1");
      expect(asked().at(-1)?.headers.authorization).toBe(`Bearer ${token}`);
      await expect(look("gone")).rejects.toThrow("This sign-in belongs to another git host, or is gone.");
      hosts.signIns = () => [{ ...account, address: host.address.replace("http:", "https:") }];
      await expect(look("account-1")).rejects.toThrow("This sign-in belongs to another git host, or is gone.");
      const { way } = await hosts.connect(space, repository, git);
      await expect(hosts.requests.ask({ ...way, signIn: { ...account, address: host.storage } })("/x")).rejects.toThrow("This sign-in belongs to another git host.");
    });
    it("for github.com goes to its interface, which is open to whoever may reach github.com", async () => {
      const inside = new FakeGitHost("github"), seen: { url: string; hosts: string[]; headers: Record<string, string> }[] = [];
      inside.tokens = [token];
      inside.storage = "https://codeload.github.com";
      inside.repositories["team/shop"] = project;
      const made: GitHosts = new GitHosts({ ...s(), fetchFor: () => async (url, init) => {
        const { host: name, pathname, search } = new URL(url);
        seen.push({ url, hosts: made.requests.hosts("git"), headers: init?.headers ?? {} });
        const { status = 200, headers, body = "" } = inside.answer({ path: pathname + search, headers: init?.headers ?? {}, storage: name !== "api.github.com" });
        return new Response(typeof body === "string" ? body : new Uint8Array(body), { status, headers: headers ?? {} });
      } });
      made.signIns = () => [{ ...account, address: "https://github.com" }];
      const itself = { address: "https://github.com", path: "team/shop" };
      await expect(made.commitOf(bobs, itself, "main", git)).rejects.toThrow("github.com is not on the administrator's list of hosts.");
      await allow({ hostList: ["github.com"] });
      expect((await made.commitOf(bobs, itself, "main", git)).commit).toBe(first);
      await bytesOf(await made.archive(bobs, itself, first, { ...git, mostBytes: 10_000 }));
      expect(seen.map(({ url, hosts: names, headers }) => [new URL(url).origin, names, headers.authorization])).toEqual([
        ["https://api.github.com", ["api.github.com:443"], `Bearer ${token}`], ["https://api.github.com", ["api.github.com:443"], `Bearer ${token}`], ["https://codeload.github.com", ["codeload.github.com:443"], undefined],
      ]);
      // Never on in clear text.
      inside.storage = "http://codeload.github.com";
      await expect(made.archive(bobs, itself, first, { ...git, mostBytes: 10_000 })).rejects.toThrow("not followed");
    });
  });

  describe("watching", () => {
    const look = (kinds: News["what"][], state: LookState | null, branch: string | null = null) => hosts.look(space, repository, { kinds, branch }, state, signal);
    const keys = ({ news }: { news: News[] }) => news.map(({ key }) => key);
    const pull = (number: number, login = "grace") => ({ number, title: `Pull ${number}`, body: null, login, at: "2026-12-23T09:00:00Z" });
    const run = (id: number, more: Partial<FakeRepository["runs"][number]> = {}) => ({ id, name: "Tests", title: "Change", branch: "main", login: "ada", conclusion: "failure" as const, at: "2026-12-23T09:00:00Z", ...more });

    it("notes where things stand first, and then tells what is new", async () => {
      signIn();
      const begun = await look(["commits"], null);
      expect(begun).toMatchObject({ news: [], waitMs: 300_000, unsupported: [] });
      project.commits.main = [commit(third, { login: "ada" }), commit(second, { login: undefined as never, author: "Ada" }), commit(first)];
      const { news, state } = await look(["commits"], begun.state);
      expect(news).toEqual([
        { what: "commits", key: second, title: "Change bbb", author: "Ada", own: false, address: `${host.address}/team/shop/commit/${second}`, at: "2026-12-23T08:00:00Z", text: "Change bbb\n\nWhy." },
        expect.objectContaining({ key: third, author: "ada", own: true }),
      ]);
      const before = asked().length;
      expect(await look(["commits"], state)).toEqual({ news: [], state, waitMs: 300_000, unsupported: [] });
      expect(asked().slice(before)).toEqual([expect.objectContaining({ headers: expect.objectContaining({ "if-none-match": state.tags.commits }) })]);
    });
    it("tells of pull requests, issues, releases and failed runs, each as its own", async () => {
      const kinds: News["what"][] = ["pull-requests", "issues", "releases", "failed-runs"];
      const { state } = await look(kinds, null);
      project.pulls = [pull(3)];
      project.issues = [pull(2)];
      project.releases = [{ id: 6, tag: "v2-draft", name: null, body: null, login: "ada", draft: true, at: "" }, { id: 5, tag: "v1", name: null, body: "Notes", login: "ada", at: "2026-12-23T09:00:00Z" }];
      project.runs = [run(9), run(8, { conclusion: "success" })];
      const { news, state: next } = await look(kinds, state);
      expect(news.map(({ what, key, title }) => [what, key, title])).toEqual([["pull-requests", "3", "#3 Pull 3"], ["issues", "2", "#2 Pull 2"], ["releases", "5", "v1"], ["failed-runs", "9/1", "Tests"]]);
      // The draft is published, a run that began earlier fails later, and one fails again.
      project.releases[0] = { ...(project.releases[0] as FakeRepository["releases"][number]), draft: false };
      project.runs = [run(9, { attempt: 2 }), run(8)];
      expect(keys(await look(kinds, next))).toEqual(["6", "8/1", "9/2"]);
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
    it("begins anew for another branch, and for a kind that was not asked for before", async () => {
      project.commits["feature/cart"] = [commit(second)];
      const { state } = await look(["commits"], null, "main");
      expect(keys(await look(["commits", "issues"], state, "feature/cart"))).toEqual([]);
    });
    it("shortens what is long, and links only to the host", async () => {
      const { state } = await look(["commits"], null);
      host.instead = () => ({ body: JSON.stringify([{ sha: second, html_url: "javascript:alert(1)", commit: { message: "x".repeat(20_000), author: null }, author: null }]) });
      expect((await look(["commits"], state)).news).toEqual([expect.objectContaining({ title: "x".repeat(300), text: "x".repeat(10_000), address: `${host.address}/team/shop`, author: "" })]);
    });
    it("waits as long as the host asks, and at least 15 minutes without a sign-in", async () => {
      expect((await look(["commits"], null)).waitMs).toBe(900_000);
      host.headers = { "x-poll-interval": "1000" };
      expect((await look(["commits"], null)).waitMs).toBe(1_000_000);
      host.headers = { "x-poll-interval": "9999999999" };
      expect((await look(["commits"], null)).waitMs).toBe(86_400_000);
      host.headers = { "retry-after": "1200" };
      expect((await look(["commits"], null)).waitMs).toBe(1_200_000);
    });
    it("keeps what it knew when the host refuses for now, and asks nothing until then", async () => {
      vi.useFakeTimers({ toFake: ["Date"], now: new Date("2026-12-23T12:50:00Z") });
      await ada.call("settings.update", { timeZone: "Europe/Berlin" });
      const { state } = await look(["commits"], null);
      host.instead = () => ({ status: 403, headers: { "x-ratelimit-remaining": "0", "x-ratelimit-reset": String(Date.parse("2026-12-23T13:20:00Z") / 1000) }, body: "{}" });
      expect(await look(["commits", "issues"], state)).toEqual({ news: [], state, waitMs: 1_800_000, unsupported: [] });
      const before = host.requests.length;
      await expect(hosts.commitOf(space, repository, "main", git)).rejects.toThrow("GitHub asks us to wait until 14:20.");
      expect(host.requests.length).toBe(before);
      // Another account has an allowance of its own.
      host.instead = undefined;
      signIn();
      expect((await hosts.commitOf(space, repository, "main", git)).commit).toBe(first);
      hosts.signIns = () => [];
      vi.setSystemTime(new Date("2026-12-23T13:20:01Z"));
      expect((await hosts.commitOf(space, repository, "main", git)).commit).toBe(first);
      // A limit that names no time.
      host.instead = () => ({ status: 403, body: '{"message":"You have exceeded a secondary rate limit."}' });
      await expect(hosts.commitOf(space, repository, "main", git)).rejects.toThrow("GitHub asks us to wait until 14:21.");
    });
    it("says what a host cannot tell, and takes an empty repository as it is", async () => {
      host.instead = ({ path }: FakeRequest) => (path.includes("/issues") ? { status: 410, body: "{}" } : path.includes("/commits") ? { status: 409, body: "{}" } : undefined);
      const { state, unsupported } = await look(["issues", "commits"], null);
      expect(unsupported).toEqual(["issues"]);
      host.instead = undefined;
      expect(keys(await look(["commits"], state))).toEqual([first]);
    });
  });
});

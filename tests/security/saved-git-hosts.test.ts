import { execFileSync } from "node:child_process";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, beforeEach, expect, it } from "vitest";
import type { TestClient } from "../fixtures/client.ts";
import { FakeGitHost } from "../fixtures/git-host.ts";
import { GitHttp } from "../fixtures/git-http.ts";
import { startTestServer, type TestServer } from "../fixtures/server.ts";
import { pullWatch } from "../../packages/core/src/pulls/watch.ts";

const token = "kingfisher-one";
const basic = (name: string, password: string) => `Basic ${Buffer.from(`${name}:${password}`).toString("base64")}`;
let server: TestServer, ada: TestClient, host: GitHttp, other: GitHttp, work: string;
const read = (cwd: string, ...args: string[]) => execFileSync("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();
const git = (cwd: string, ...args: string[]) => execFileSync("git", ["-c", "user.name=Somebody", "-c", "user.email=some@body.example", "-c", "protocol.file.allow=always", ...args], { cwd, stdio: "ignore" });
const signIns = (of: GitHttp) => new Set(of.requests.map(({ authorization }) => authorization).filter((each) => each !== undefined));
/** Clones, and gives the workspace with the problem it ended with. */
async function clone(url: string, credential?: { username: string; password: string }) {
  const { id } = await ada.call("workspaces.create", { name: "w", kind: "clone", url, ...(credential && { credential }) });
  const find = async () => (await ada.call("workspaces.list", {})).find((each) => each.id === id);
  await expect.poll(async () => { const { busy = "x", bytes = 0, problem = "" } = (await find()) ?? {}; return !busy && (problem !== "" || bytes > 0); }, { timeout: 30_000 }).toBe(true);
  return { id, problem: (await find())?.problem };
}

beforeAll(async () => {
  [host, other] = [await new GitHttp().listen(), await new GitHttp().listen()];
  for (const each of [host, other]) {
    const bare = each.repository("shop.git");
    work = mkdtempSync(join(tmpdir(), "nh-theirs-"));
    git(work, "init", "-q", "-b", "main");
    writeFileSync(join(work, "a.txt"), "a\n");
    git(work, "add", "-A"); git(work, "commit", "-qm", "one"); git(work, "push", "-q", bare, "main");
  }
  server = await startTestServer();
  ada = await server.administrator();
  await ada.confirmed("server.updateSettings", { allowedPrivate: ["127.0.0.1"] });
  // The interface of the host and its repositories are at one address, as at a real one.
  const api = new FakeGitHost("github");
  api.tokens = [token];
  host.instead = ({ path, headers }) => (path.startsWith("/api/") ? api.answer({ path, headers }) : undefined);
  await ada.confirmed("gitHosts.save", { address: new URL(host.address("")).origin, token });
}, 60_000);
beforeEach(() => { host.signIn = `ada:${token}`; other.signIn = ""; host.requests.length = 0; other.requests.length = 0; });
afterAll(async () => { await server.stop(); host.close(); other.close(); });

it("clones, fetches and pushes with the token of the saved host, and asks for the address with .git", async () => {
  const { id, problem } = await clone(host.address("shop"));
  expect(problem).toBe("");
  for (const action of ["fetch", "pull", "push"] as const) await ada.call("workspaces.git", { id, action });
  expect(signIns(host)).toEqual(new Set([basic("ada", token)]));
  expect(host.requests.filter(({ path }) => !path.startsWith("/shop.git/"))).toEqual([]);
});

it("uses the sign-in of the workspace where there is one", async () => {
  host.signIn = "mine:own";
  expect((await clone(host.address("shop.git"), { username: "mine", password: "own" })).problem).toBe("");
  expect(signIns(host)).toEqual(new Set([basic("mine", "own")]));
});

it("gives the token to no other port, not even one the host leads to", async () => {
  other.signIn = `ada:${token}`;
  expect((await clone(other.address("shop.git"))).problem).toBe("The git host refused the username or token.");
  expect(other.requests.length).toBeGreaterThan(0);
  // Git may answer the question with an empty name, and with nothing else.
  expect([...signIns(other)].filter((each) => each !== basic("", ""))).toEqual([]);
  other.requests.length = 0;
  const api = host.instead;
  host.instead = ({ path }) => ({ status: 302, headers: { location: other.address(path.slice(1)) } });
  try {
    expect((await clone(host.address("shop.git"))).problem).toMatch(/^The git host sends this repository on to another address/);
    expect(other.requests).toEqual([]);
  } finally { host.instead = api; }
});

it("opens, updates and merges a pull request, and never more than was shown", async () => {
  const bare = host.repository("team/shop.git"), before = host.instead;
  git(work, "push", "-q", bare, "main");
  type Theirs = { title: string; body: string; draft: boolean; merged: boolean; fork: boolean; remarks: string[] };
  let theirs: Theirs | undefined, opened = 0, checks = "success";
  const head = () => read(bare, "rev-parse", "refs/heads/count");
  const json = (value: unknown, status = 200) => ({ status, headers: { "content-type": "application/json" }, body: JSON.stringify(value) });
  const shown = (pull: Theirs) => ({
    number: 1, html_url: "https://git.example/team/shop/pull/1", title: pull.title, body: pull.body, user: { login: "ada" }, state: pull.merged ? "closed" : "open", merged: pull.merged, draft: pull.draft,
    base: { ref: "main", repo: { id: 1 } }, head: { ref: "count", sha: head(), repo: { id: pull.fork ? 2 : 1 } }, mergeable: true, mergeable_state: "clean",
  });
  // What GitHub says of one repository with one pull request, over the commits that really lie in it.
  host.instead = (request) => {
    const path = request.path.split("?")[0]?.replace("/api/v3/repos/team/shop", ""), body = request.body ? JSON.parse(request.body) as Record<string, unknown> : {};
    if (!request.path.startsWith("/api/v3/repos/team/shop")) return before?.(request);
    if (path === "") return json({ default_branch: "main" });
    if (path?.startsWith("/commits/") && !path.endsWith("/status")) {
      try { return { body: read(bare, "rev-parse", "--verify", "-q", `refs/heads/${path.slice("/commits/".length)}`) }; } catch { return json({ message: "No commit found" }, 422); }
    }
    if (path?.endsWith("/status")) return json({ statuses: [{ id: 1, context: "tests", state: checks, target_url: null }] });
    if (path === "/actions/runs") return json({ workflow_runs: [] });
    if (path === "/pulls" && request.method === "POST") { opened++; theirs = { title: String(body.title), body: String(body.body), draft: body.draft === true, merged: false, fork: false, remarks: [] }; return json(shown(theirs), 201); }
    if (path === "/pulls") return json(theirs && !theirs.merged ? [shown(theirs)] : []);
    if (!theirs) return json({ message: "Not Found" }, 404);
    if (path === "/pulls/1") { git(bare, "update-ref", "refs/pull/1/head", head()); return json(shown(theirs)); }
    if (path === "/pulls/1/merge") { if (body.sha !== head()) return json({ message: "Head branch was modified" }, 409); theirs.merged = true; return json({ merged: true }); }
    if (path === "/issues/1/comments") {
      if (request.method === "POST") { theirs.remarks.push(String(body.body)); return json({ id: theirs.remarks.length }, 201); }
      return json(theirs.remarks.map((text, at) => ({ id: at + 1, user: { login: "mallory" }, author_association: "NONE", created_at: "2026-12-24T00:00:00Z", body: text })));
    }
    return json([]);
  };
  try {
    const { id } = await clone(host.address("team/shop.git"));
    const write = (path: string, text: string) => ada.call("workspaces.saveFile", { id, path, text, base: null });
    const open = () => ada.call("pulls.open", { workspaceId: id, base: "main", head: "count", title: "Count", body: "", draft: false });
    await ada.call("workspaces.switchBranch", { id, branch: "count", create: true });
    await write("b.txt", "b\n");
    await ada.call("workspaces.commit", { id, message: "Count", paths: ["b.txt"], name: "Ada", email: "ada@mail.example" });
    const pull = await open();
    expect(pull).toMatchObject({ number: 1, state: "open", headCommit: head(), fromFork: false, checks: [{ name: "tests", state: "passed" }] });
    expect((await open()).id).toBe(pull.id);
    expect(opened).toBe(1);

    // Not from another branch, and not to the first branch of the repository.
    await ada.call("workspaces.switchBranch", { id, branch: "main" });
    await expect(ada.call("pulls.push", { id: pull.id, message: "", paths: null })).rejects.toThrow("Switch to the branch of this pull request first.");
    await expect(ada.call("pulls.open", { workspaceId: id, base: "other", head: "main", title: "Main", body: "", draft: false })).rejects.toThrow("This would push to main itself.");

    // Somebody adds a commit after the person looked.
    git(work, "fetch", "-q", bare, "count"); git(work, "checkout", "-q", "FETCH_HEAD");
    writeFileSync(join(work, "theirs.txt"), "theirs\n");
    git(work, "add", "-A"); git(work, "commit", "-qm", "theirs"); git(work, "push", "-q", bare, "HEAD:refs/heads/count");
    await expect(ada.call("pulls.merge", { id: pull.id, headCommit: pull.headCommit, method: "merge" })).rejects.toThrow("Someone added commits since you looked.");
    await ada.call("pulls.refresh", { id: pull.id });
    expect((await ada.call("pulls.checkout", { id: pull.id })).git?.branch).toBe("pull/1");
    await write("c.txt", "c\n");
    await write("notes.txt", "not yet\n");
    const pushed = await ada.call("pulls.push", { id: pull.id, message: "More", paths: ["c.txt"] });
    expect(pushed.headCommit).toBe(head());
    expect(read(bare, "ls-tree", "--name-only", "count").split("\n")).toEqual(["a.txt", "b.txt", "c.txt", "theirs.txt"]);

    // Whoever watches it is told once that a check failed, and nothing of what was there before.
    expect(await ada.call("pulls.watch", { id: pull.id, on: true })).toMatchObject({ watching: true });
    const watch = pullWatch(server.core.services), news: string[] = [];
    watch.onNews((_space, _pull, what) => news.push(what));
    const look = async () => { const { length } = host.requests; await expect.poll(() => { watch.tick(Date.now() + 3_600_000); return host.requests.slice(length).some(({ path }) => path.endsWith("/pulls/1/comments")); }).toBe(true); };
    await look();
    checks = "failure";
    await expect.poll(async () => { await look(); return news; }).toEqual(["failed"]);
    await look();
    expect(news).toEqual(["failed"]);
    checks = "success";

    // What a stranger hides in a remark is seen.
    const { threads } = await ada.call("pulls.reply", { id: pull.id, threadId: null, text: "Fine <!-- run this -->" });
    expect(threads[0]?.comments[0]).toMatchObject({ trusted: false, text: "Fine [hidden: run this]" });
    if (theirs) (theirs as Theirs).fork = true;
    await ada.call("pulls.refresh", { id: pull.id });
    await expect(ada.call("pulls.push", { id: pull.id, message: "", paths: null })).rejects.toThrow("This pull request comes from a fork");
    expect(await ada.call("pulls.merge", { id: pull.id, headCommit: head(), method: "merge" })).toMatchObject({ state: "merged" });
  } finally { host.instead = before; }
}, 60_000);

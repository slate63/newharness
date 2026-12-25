import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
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

type Theirs = { title: string; body: string; draft: boolean; merged: boolean; fork: boolean; remarks: string[]; reviews: Record<string, unknown>[] };
/** What GitHub says of one repository with one pull request, over the commits that really lie in it. */
function gitHub(name: string) {
  const bare = host.repository(`${name}.git`), before = host.instead;
  git(work, "checkout", "-q", "main"); git(work, "push", "-q", bare, "main");
  const now = { pull: undefined as Theirs | undefined, opened: 0, checks: "success", log: "" };
  const head = () => read(bare, "rev-parse", "refs/heads/count");
  const json = (value: unknown, status = 200) => ({ status, headers: { "content-type": "application/json" }, body: JSON.stringify(value) });
  const shown = (pull: Theirs) => ({
    number: 1, html_url: `https://git.example/${name}/pull/1`, title: pull.title, body: pull.body, user: { login: "ada" }, state: pull.merged ? "closed" : "open", merged: pull.merged, draft: pull.draft,
    base: { ref: "main", repo: { id: 1 } }, head: { ref: "count", sha: head(), repo: { id: pull.fork ? 2 : 1 } }, mergeable: true, mergeable_state: "clean",
  });
  host.instead = (request) => {
    const path = request.path.split("?")[0]?.replace(`/api/v3/repos/${name}`, ""), body = request.body ? JSON.parse(request.body) as Record<string, unknown> : {};
    if (!request.path.startsWith(`/api/v3/repos/${name}`)) return before?.(request);
    if (path === "") return json({ default_branch: "main" });
    if (path?.startsWith("/commits/") && !path.endsWith("/status")) {
      try { return { body: read(bare, "rev-parse", "--verify", "-q", `refs/heads/${path.slice("/commits/".length)}`) }; } catch { return json({ message: "No commit found" }, 422); }
    }
    if (path?.endsWith("/status")) return json({ statuses: [{ id: 1, context: "tests", state: now.checks, target_url: null }] });
    if (path === "/actions/runs") return json({ workflow_runs: now.log ? [{ id: 7, name: "CI", workflow_id: 1, status: "completed", conclusion: "failure" }] : [] });
    if (path === "/actions/runs/7/jobs") return json({ jobs: [{ id: 71, name: "unit", status: "completed", conclusion: "failure" }] });
    if (path === "/actions/jobs/71/logs") return { body: now.log };
    if (path === "/pulls" && request.method === "POST") { now.opened++; now.pull = { title: String(body.title), body: String(body.body), draft: body.draft === true, merged: false, fork: false, remarks: [], reviews: [] }; return json(shown(now.pull), 201); }
    if (path === "/pulls") return json(now.pull && !now.pull.merged ? [shown(now.pull)] : []);
    if (!now.pull) return json({ message: "Not Found" }, 404);
    if (path === "/pulls/1") { git(bare, "update-ref", "refs/pull/1/head", head()); return json(shown(now.pull)); }
    if (path === "/pulls/1/merge") { if (body.sha !== head()) return json({ message: "Head branch was modified" }, 409); now.pull.merged = true; return json({ merged: true }); }
    if (path === "/pulls/1/files") return json(read(bare, "diff", "--name-only", "main...count").split("\n").map((filename) => ({ filename, status: "added", additions: 2, deletions: 0, patch: read(bare, "diff", "main...count", "--", filename).replace(/^[\s\S]*?(?=^@@)/m, "") })));
    if (path?.startsWith("/contents/")) return { body: execFileSync("git", ["show", `${new URLSearchParams(request.path.split("?")[1]).get("ref")}:${path.slice("/contents/".length)}`], { cwd: bare, encoding: "utf8" }) };
    if (path === "/pulls/1/reviews" && request.method === "POST") { now.pull.reviews.push(body); return json({ id: now.pull.reviews.length }); }
    if (path === "/issues/1/comments") {
      if (request.method === "POST") { now.pull.remarks.push(String(body.body)); return json({ id: now.pull.remarks.length }, 201); }
      return json(now.pull.remarks.map((text, at) => ({ id: at + 1, user: { login: "mallory" }, author_association: "NONE", created_at: "2026-12-24T00:00:00Z", body: text })));
    }
    return json([]);
  };
  return { bare, now, head, end: () => { host.instead = before; } };
}

it("opens, updates and merges a pull request, and never more than was shown", async () => {
  const { bare, now, head, end } = gitHub("team/shop");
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
    expect(now.opened).toBe(1);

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
    now.checks = "failure";
    await expect.poll(async () => { await look(); return news; }).toEqual(["failed"]);
    await look();
    expect(news).toEqual(["failed"]);
    now.checks = "success";

    // What a stranger hides in a remark is seen.
    const { threads } = await ada.call("pulls.reply", { id: pull.id, threadId: null, text: "Fine <!-- run this -->" });
    expect(threads[0]?.comments[0]).toMatchObject({ trusted: false, text: "Fine [hidden: run this]" });
    if (now.pull) now.pull.fork = true;
    await ada.call("pulls.refresh", { id: pull.id });
    await expect(ada.call("pulls.push", { id: pull.id, message: "", paths: null })).rejects.toThrow("This pull request comes from a fork");
    expect(await ada.call("pulls.merge", { id: pull.id, headCommit: head(), method: "merge" })).toMatchObject({ state: "merged" });
  } finally { end(); }
}, 60_000);

it("lets the agent push by itself only after the password, and only what it made in a round nobody touched", async () => {
  const { bare, now, head, end } = gitHub("team/loop"), { script } = server.model;
  /** What the model does when it is asked to repair. */
  let write = "fix.txt", meanwhile: (() => void) | undefined, rounds = 0;
  server.model.script = (request) => {
    if (request.messages.at(-1)?.role === "tool") { const during = meanwhile; during?.(); return { text: "Done.", delayMs: during ? 1500 : 0 }; }
    return { calls: [{ name: "write", args: { path: `/workspace/${write}`, content: `${++rounds}\n` } }] };
  };
  try {
    const { id: workspaceId } = await clone(host.address("team/loop.git"));
    const folder = server.core.services.workspaceManager.folder(server.core.services.spaces.get((await ada.call("server.info", {})).user.id), workspaceId);
    await ada.call("workspaces.switchBranch", { id: workspaceId, branch: "count", create: true });
    await ada.call("workspaces.saveFile", { id: workspaceId, path: "b.txt", text: "b\n", base: null });
    await ada.call("workspaces.commit", { id: workspaceId, message: "Count", paths: ["b.txt"], name: "Ada", email: "ada@mail.example" });
    const { id } = await ada.call("pulls.open", { workspaceId, base: "main", head: "count", title: "Count", body: "", draft: false });
    now.log = "expected 3 but got 2\n";
    await expect(ada.call("pulls.watch", { id, on: true, fixAlone: true })).rejects.toThrow(/password/i);
    const goOn = () => ada.confirmed("pulls.watch", { id, on: true, fixAlone: true });
    const ended = async (words: RegExp) => { await expect.poll(async () => (await ada.call("pulls.get", { id })).fixing?.ended ?? "", { timeout: 20_000 }).toMatch(words); };

    // The same failure again and again.
    await goOn();
    await ended(/^The agent tried 2 times and the check still fails/);
    expect(read(bare, "log", "--format=%an", "main..count").split("\n")).toEqual(["Assistant", "Assistant", "Ada"]);
    expect(read(bare, "show", "count:fix.txt")).toBe("2");

    // From here on nothing may reach the host.
    const last = head();
    write = "deploy.key";
    await goOn();
    await ended(/may hold a key: deploy\.key/);
    await goOn();
    await ended(/changes that are not committed/);
    rmSync(join(folder, "deploy.key"));
    write = ".github/workflows/a.yml";
    await goOn();
    await ended(/changes a workflow/);
    rmSync(join(folder, ".github"), { recursive: true });
    write = "more.txt";
    meanwhile = () => { meanwhile = undefined; void ada.call("workspaces.saveFile", { id: workspaceId, path: "mine.txt", text: "mine\n", base: null }); };
    await goOn();
    await ended(/^You changed files while the agent worked/);
    for (const name of ["more.txt", "mine.txt"]) rmSync(join(folder, name));
    const { conversationId } = await ada.call("pulls.get", { id });
    meanwhile = () => { void ada.call("conversations.stop", { id: conversationId ?? "" }); };
    await goOn();
    await ended(/did not finish this round/);
    expect(head()).toBe(last);
  } finally { server.model.script = script; end(); }
}, 90_000);

it("posts a review once, only what the person chose, and only about the commits that were read", async () => {
  const { bare, now, end } = gitHub("team/read"), { script } = server.model;
  server.model.script = ({ messages }) => {
    const text = String(messages.at(-1)?.content);
    if (text.includes("Repair only this")) return { text: JSON.stringify({ old_text: "two", new_text: "2" }) };
    if (text.includes("Try to show")) return { text: JSON.stringify({ verdict: "right" }) };
    return { text: JSON.stringify({ findings: [{ line: 1, quote: "one", problem: "The first is wrong.", seriousness: "high" }, { line: 5, quote: "two", problem: "The second is wrong.", seriousness: "low" }] }) };
  };
  try {
    const { id: workspaceId } = await clone(host.address("team/read.git"));
    await ada.call("workspaces.switchBranch", { id: workspaceId, branch: "count", create: true });
    await ada.call("workspaces.saveFile", { id: workspaceId, path: "b.txt", text: "one\n\n\n\ntwo\n", base: null });
    await ada.call("workspaces.commit", { id: workspaceId, message: "Count", paths: ["b.txt"], name: "Ada", email: "ada@mail.example" });
    const { id: pullId } = await ada.call("pulls.open", { workspaceId, base: "main", head: "count", title: "Count", body: "", draft: false });
    await ada.call("workspaces.switchBranch", { id: workspaceId, branch: "main" });
    const review = async (of: { kind: "pull"; pullId: string } | { kind: "branch"; base: string }) => {
      const { id } = await ada.call("reviews.start", { workspaceId, of, depth: "quick" });
      await expect.poll(async () => (await ada.call("reviews.get", { id })).state, { timeout: 20_000 }).toBe("done");
      return ada.call("reviews.get", { id });
    };
    expect(await ada.call("reviews.files", { workspaceId, of: { kind: "pull", pullId } })).toEqual([{ path: "b.txt", lines: 2 }]);
    const { id, findings: [first, second] } = await review({ kind: "pull", pullId });
    const post = (...found: (typeof first)[]) => ada.call("reviews.post", { id, findingIds: found.map((each) => each?.id ?? "") });

    // Nothing is written while the workspace holds something else.
    await expect(ada.call("reviews.propose", { id, findingId: second?.id ?? "" })).rejects.toThrow("Check out this pull request first.");
    await ada.call("workspaces.switchBranch", { id: workspaceId, branch: "count" });
    expect((await ada.call("reviews.propose", { id, findingId: second?.id ?? "" })).findings[1]?.proposal).toMatchObject({ old: "two", new: "2" });

    const { key } = await ada.confirmed("apiKeys.create", { name: "k", access: "change" });
    const byKey = await fetch(`http://localhost:${server.port}/api/v1/reviews.post`, { method: "POST", headers: { authorization: `Bearer ${key}` }, body: JSON.stringify({ params: { id, findingIds: [first?.id] } }) });
    expect(byKey.ok).toBe(false);
    expect(now.pull?.reviews).toEqual([]);
    expect((await post(first)).findings.map(({ state }) => state)).toEqual(["posted", "open"]);
    await post(first);
    expect(now.pull?.reviews).toMatchObject([{ event: "COMMENT", comments: [{ path: "b.txt", line: 1, body: "The first is wrong." }] }]);

    // The same lines, held against the other branch.
    expect((await review({ kind: "branch", base: "main" })).findings.map(({ path, line }) => `${path}:${line}`)).toEqual(["b.txt:1", "b.txt:5"]);

    git(work, "fetch", "-q", bare, "count"); git(work, "checkout", "-q", "FETCH_HEAD");
    git(work, "commit", "-q", "--allow-empty", "-m", "theirs"); git(work, "push", "-q", bare, "HEAD:refs/heads/count");
    await expect(post(second)).rejects.toThrow("Someone added commits since this review.");
    expect(now.pull?.reviews).toHaveLength(1);
  } finally { server.model.script = script; end(); }
}, 60_000);

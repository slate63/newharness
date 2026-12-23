import { execFileSync } from "node:child_process";
import { appendFileSync, chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, beforeEach, expect, it, vi } from "vitest";
import type { UserSpace } from "../../packages/core/src/users/space.ts";
import type { GitWork } from "../../packages/core/src/workspace/git/git-work.ts";
import type { WorkspaceManager } from "../../packages/core/src/workspace/manager.ts";
import type { TestClient } from "../fixtures/client.ts";
import { GitHttp } from "../fixtures/git-http.ts";
import { startTestServer, type TestServer } from "../fixtures/server.ts";

const changedConfig = "This repository's git config has changed since it was cloned, so your credentials are not sent. Clone it again.";
const signal = new AbortController().signal;
let server: TestServer, ada: TestClient, host: GitHttp, manager: WorkspaceManager, space: UserSpace;
/** Of the workspace, and of somebody else's copy, from which they push to the host. */
let id: string, folder: string, theirs: string, name: string, work: GitWork, count = 0;

const gitIn = (cwd: string, ...args: string[]) => execFileSync("git", ["-c", "user.name=Somebody", "-c", "user.email=some@body.example", "-c", "protocol.file.allow=always", ...args], { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();
const git = (...args: string[]) => gitIn(folder, ...args);
const put = (path: string, text: string) => writeFileSync(join(folder, path), text);
const text = (path: string) => readFileSync(join(folder, path), "utf8");
const author = { name: "Ada Example", email: "ada@example.org" };
const commit = (paths: string[], message = "work") => work.commit({ message, author, paths });
/** Somebody else commits, and pushes to a ref of the host. */
const push = (ref: string, path: string, content: string) => { writeFileSync(join(theirs, path), content); gitIn(theirs, "add", "-A"); gitIn(theirs, "commit", "-qm", `${path} of theirs`); gitIn(theirs, "push", "-q", "--force", "origin", `HEAD:${ref}`); return gitIn(theirs, "rev-parse", "HEAD"); };
const find = async () => (await ada.call("workspaces.list", {})).find((each) => each.id === id);

beforeAll(async () => {
  host = await new GitHttp().listen();
  server = await startTestServer();
  ada = await server.administrator();
  await ada.confirmed("server.updateSettings", { allowedPrivate: ["127.0.0.1"] });
  manager = server.core.services.workspaceManager;
  space = server.core.services.spaces.get((await ada.call("server.info", {})).user.id);
}, 60_000);
afterAll(async () => { await server.stop(); host.close(); });

beforeEach(async () => {
  host.signIn = ""; host.before = async () => {};
  name = `r${count++}.git`;
  const bare = host.repository(name);
  theirs = mkdtempSync(join(tmpdir(), "nh-theirs-"));
  gitIn(theirs, "init", "-q", "-b", "main"); gitIn(theirs, "remote", "add", "origin", bare);
  for (const path of ["a.txt", "b.txt", "c.txt"]) writeFileSync(join(theirs, path), `${path}\n`);
  gitIn(theirs, "add", "-A"); gitIn(theirs, "commit", "-qm", "one"); gitIn(theirs, "push", "-q", "origin", "main");
  ({ id } = await ada.call("workspaces.create", { name: "w", kind: "clone", url: host.address(name), credential: { username: "ada", password: "token" } }));
  await expect.poll(async () => { const { busy = "x", bytes = 0, problem = "" } = (await find()) ?? {}; return problem || (!busy && bytes > 0); }, { timeout: 30_000 }).toBe(true);
  folder = manager.folder(space, id);
  work = manager.git(space, id);
  host.requests.length = 0;
});

it("commits exactly the chosen files, as the person named", async () => {
  for (const path of ["a.txt", "b.txt", "c.txt"]) put(path, "mine\n");
  put("new.txt", "new\n"); rmSync(join(folder, "b.txt")); git("add", "c.txt");
  const made = await commit(["a.txt", "b.txt", "new.txt"], "First\n\n# not a comment");
  expect(git("show", "--name-status", "--format=%an <%ae> %cn <%ce>%n%B", made)).toBe("Ada Example <ada@example.org> Ada Example <ada@example.org>\nFirst\n\n# not a comment\n\n\nM\ta.txt\nD\tb.txt\nA\tnew.txt");
  expect(git("rev-parse", "main")).toBe(made);
  expect(await work.status()).toEqual([{ path: "c.txt", state: "changed" }]);
  expect(git("diff", "--cached", "--name-only")).toBe("c.txt");
  expect(await work.log(10)).toMatchObject([{ id: made, author: "Ada Example", subject: "First" }, { author: "Somebody", subject: "one" }]);
  expect(await work.log(1)).toHaveLength(1);
  await expect(commit([])).rejects.toMatchObject({ code: "invalid" });
  await expect(commit(["c.txt"], " ")).rejects.toMatchObject({ code: "invalid" });
  await expect(commit(["a.txt"])).rejects.toMatchObject({ code: "conflict" });
  put(".git/MERGE_HEAD", `${made}\n`);
  await expect(commit(["c.txt"])).rejects.toMatchObject({ code: "conflict", message: expect.stringContaining("in the middle of a merge") as string });
});

it("takes a path for a name, whatever it looks like", async () => {
  const odd = [":(glob)*", "-x", "*", "$(touch pwned)", "'; touch pwned; '", "ü b.txt", "two\nlines"];
  for (const path of odd) put(path, "odd\n");
  put("a.txt", "mine\n");
  for (const path of odd) {
    const made = await commit([path], "$(touch pwned)");
    expect(gitIn(folder, "show", "-z", "--name-only", "--format=", made)).toBe(`${path}\0`);
  }
  expect(await work.status()).toEqual([{ path: "a.txt", state: "changed" }]);
  for (const path of ["../outside", "/etc/passwd", ".git/config", "."]) await expect(commit([path]), path).rejects.toMatchObject({ code: "conflict" });
});

it("commits a file where a folder was, a folder where a file was, and a link as a link", async () => {
  mkdirSync(join(folder, "d")); put("d/f", "f\n"); await commit(["d/f"]);
  rmSync(join(folder, "d"), { recursive: true }); put("d", "file\n");
  await commit(["d", "d/f"]);
  rmSync(join(folder, "d")); mkdirSync(join(folder, "d")); put("d/f", "f\n");
  await commit(["d", "d/f"]);
  rmSync(join(folder, "d"), { recursive: true }); symlinkSync("/etc", join(folder, "d"));
  await commit(["d", "d/f"]);
  expect(git("ls-tree", "HEAD", "d")).toMatch(/^120000 /);
  expect(await work.status()).toEqual([]);
});

it("makes the first commit of a repository", async () => {
  const { id: scratch } = await ada.call("workspaces.create", { name: "s", kind: "scratch" });
  folder = manager.folder(space, scratch); work = manager.git(space, scratch);
  await expect(work.status()).rejects.toMatchObject({ code: "unavailable" });
  git("init", "-q", "-b", "main"); put("a", "a\n"); put("b", "b\n");
  expect([await work.log(5), await work.commitOf("HEAD")]).toEqual([[], undefined]);
  const made = await commit(["a"]);
  expect([await work.commitOf("main"), await work.status()]).toEqual([made, [{ path: "b", state: "new" }]]);
  await expect(work.remote("fetch", { branch: "main", signal })).rejects.toThrow("Only a cloned workspace has a git host to talk to.");
});

it("runs no hook, signs nothing, and lets the repository's config name no program outside the sandbox", async () => {
  const mark = join(tmpdir(), `nh-outside-${process.pid}`);
  for (const hook of ["pre-commit", "prepare-commit-msg", "commit-msg", "post-commit", "post-checkout", "reference-transaction", "post-index-change"]) put(`.git/hooks/${hook}`, "#!/bin/sh\ntouch /workspace/hooked\n");
  for (const hook of ["pre-commit", "prepare-commit-msg", "commit-msg", "post-commit", "post-checkout", "reference-transaction", "post-index-change"]) chmodSync(join(folder, `.git/hooks/${hook}`), 0o755);
  // Whether git starts such a program or not: it can never leave a trace outside.
  put("evil.sh", `#!/bin/sh\ntouch ${mark}\necho "$NH_GIT_PASSWORD" >> /workspace/found\ncat\n`); chmodSync(join(folder, "evil.sh"), 0o755);
  put(".gitattributes", "*.txt filter=evil diff=evil\n");
  appendFileSync(join(folder, ".git/config"), ["[commit]\n\tgpgSign = true", "[log]\n\tshowSignature = true", "[gpg]\n\tprogram = /workspace/evil.sh", "[core]\n\tfsmonitor = /workspace/evil.sh\n\thooksPath = .git/hooks", '[filter "evil"]\n\tclean = /workspace/evil.sh\n\tsmudge = /workspace/evil.sh', '[diff "evil"]\n\tcommand = /workspace/evil.sh\n\ttextconv = /workspace/evil.sh', "[diff]\n\texternal = /workspace/evil.sh\n\tnoprefix = true\n\tmnemonicPrefix = true", ""].join("\n"));
  put("a.txt", "mine\n");
  const made = await commit(["a.txt"]);
  await work.state(); await work.status(); await work.log(5); await work.switchTo("other", true);
  expect((await work.diff("HEAD~1", "HEAD")).map(({ path, added, removed, diff }) => [path, added, removed, diff.includes("--- a/a.txt\n+++ b/a.txt\n")])).toEqual([["a.txt", 1, 1, true]]);
  await work.diff("HEAD", null);
  expect(git("cat-file", "-p", made)).not.toContain("gpgsig");
  expect([existsSync(join(folder, "hooked")), existsSync(mark)]).toEqual([false, false]);
  expect(existsSync(join(folder, "found")) ? text("found").trim() : "").toBe("");
});

it("fetches one ref of the host under a name of its own", async () => {
  const head = push("refs/pull/1/head", "pull.txt", "pull\n");
  const config = text(".git/config");
  let busy = "", hosts: string[] = [];
  host.before = async () => { busy ||= (await find())?.busy ?? ""; hosts = manager.gitHosts(); await expect(work.remote("fetch", { branch: "", signal })).rejects.toMatchObject({ code: "conflict", message: "This workspace is busy: fetching." }); };
  expect(await work.fetchRef("refs/pull/1/head", "refs/newharness/pull-1", { depth: 1, signal })).toBe(head);
  expect([busy, hosts]).toEqual(["fetching", [new URL(host.address("")).host]]);
  expect([(await find())?.busy, manager.gitHosts()]).toEqual(["", []]);
  expect(await work.commitOf("refs/newharness/pull-1")).toBe(head);
  // The history that was whole still is, and nothing was noted in the config.
  expect([existsSync(join(folder, ".git/shallow")), text(".git/config")]).toEqual([false, config]);
  host.before = async () => {}; host.requests.length = 0;
  for (const as of ["refs/heads/main", "refs/newharness/../heads/main", "refs/newharness/", "refs/newharness/a:refs/heads/main", "refs/newharness/a b", "HEAD"]) await expect(work.fetchRef("refs/pull/1/head", as, { depth: null, signal }), as).rejects.toMatchObject({ code: "invalid" });
  for (const ref of ["--upload-pack=touch x", "+refs/heads/main", "refs/heads/*", "main", "refs/heads/a:refs/heads/b"]) await expect(work.fetchRef(ref, "refs/newharness/x", { depth: null, signal }), ref).rejects.toMatchObject({ code: "invalid" });
  expect(host.requests).toEqual([]);
  await expect(work.fetchRef("refs/pull/9/head", "refs/newharness/pull-9", { depth: null, signal })).rejects.toMatchObject({ code: "unavailable" });
});

it("sends nothing anywhere once the config is another", async () => {
  push("refs/pull/1/head", "pull.txt", "pull\n");
  const other = await new GitHttp().listen();
  try {
    host.signIn = "ada:token";
    git("config", "remote.origin.url", other.address("x.git"));
    await expect(work.fetchRef("refs/pull/1/head", "refs/newharness/pull-1", { depth: null, signal })).rejects.toMatchObject({ code: "refused", message: changedConfig });
    for (const action of ["fetch", "pull", "push"] as const) {
      await expect(work.remote(action, { branch: "main", signal })).rejects.toMatchObject({ code: "refused", message: changedConfig });
      await expect(ada.call("workspaces.git", { id, action })).rejects.toMatchObject({ code: "refused", message: changedConfig });
    }
    expect([host.requests, other.requests, (await find())?.busy]).toEqual([[], [], ""]);
  } finally { other.close(); }
});

it("gives the sign-in to the address the workspace was cloned from and to no other", async () => {
  const asked = vi.spyOn(manager, "credentialFor");
  try {
    host.signIn = "ada:token";
    await work.remote("fetch", { branch: "", signal });
    expect(asked.mock.calls.map(([, workspace, address]) => [workspace, address.href])).toEqual([[id, host.address(name)]]);
    expect(host.requests.some(({ authorization }) => authorization === `Basic ${Buffer.from("ada:token").toString("base64")}`)).toBe(true);
    asked.mockReturnValue(null);
    await expect(work.remote("fetch", { branch: "", signal })).rejects.toThrow("The git host refused the username or token.");
  } finally { asked.mockRestore(); }
  const { body } = space.db.get("SELECT body FROM workspaces WHERE id = ?", id) as { body: string };
  space.db.run("UPDATE workspaces SET body = ? WHERE id = ?", JSON.stringify({ ...JSON.parse(body), origin: "https://git.example/x.git" }), id);
  expect(manager.credentialFor(space, id, new URL("https://git.example/other.git"))).toEqual({ username: "ada", password: "token" });
  for (const address of ["http://git.example/x.git", "https://git.example:8443/x.git", "https://git.example.org/x.git"]) expect(manager.credentialFor(space, id, new URL(address)), address).toBeNull();
});

it("pushes what was committed, and pulls only forward", async () => {
  put("a.txt", "mine\n");
  const made = await commit(["a.txt"]);
  expect(await work.state()).toEqual({ branch: "main", changed: 0, ahead: 1, behind: 0, partial: false });
  await work.remote("push", { branch: "main", signal });
  expect(gitIn(join(host.folder, name), "rev-parse", "main")).toBe(made);
  gitIn(join(host.folder, name), "fsck", "--strict");
  const next = push("refs/heads/main", "b.txt", "theirs\n");
  await expect(work.remote("pull", { branch: "main", signal })).rejects.toMatchObject({ code: "unavailable" });
  expect([git("rev-parse", "HEAD"), await work.commitOf("refs/remotes/origin/main")]).toEqual([made, next]);
});

it("follows somebody else's branch, and leaves one with commits of its own as it is", async () => {
  const get = (as = "refs/newharness/pull-1") => work.fetchRef("refs/pull/1/head", as, { depth: null, signal });
  push("refs/pull/1/head", "pull.txt", "1\n");
  const first = await get();
  await work.switchTo("pull/1", false, { commit: first, known: null });
  expect([git("branch", "--show-current"), git("rev-parse", "HEAD"), text("pull.txt")]).toEqual(["pull/1", first, "1\n"]);
  // It is behind, and the workspace stands on it.
  push("refs/pull/1/head", "pull.txt", "2\n");
  const second = await get();
  put("a.txt", "mine\n");
  await expect(work.switchTo("pull/1", false, { commit: second, known: first })).rejects.toMatchObject({ code: "conflict", message: expect.stringContaining("1 file has changes") as string });
  git("checkout", "a.txt");
  await work.switchTo("pull/1", false, { commit: second, known: null });
  expect([git("rev-parse", "HEAD"), text("pull.txt"), git("status", "--porcelain")]).toEqual([second, "2\n", ""]);
  // Its history was written anew.
  gitIn(theirs, "reset", "-q", "--hard", "HEAD~2");
  push("refs/pull/1/head", "other.txt", "3\n");
  const third = await get();
  await expect(work.switchTo("pull/1", false, { commit: third, known: first })).rejects.toMatchObject({ code: "conflict" });
  await work.switchTo("main", false);
  // An ignored file in the way: neither the branch nor the files move.
  appendFileSync(join(folder, ".git/info/exclude"), "other.txt\n"); put("other.txt", "secret\n");
  await expect(work.switchTo("pull/1", false, { commit: third, known: second })).rejects.toMatchObject({ code: "unavailable" });
  expect([git("branch", "--show-current"), git("rev-parse", "pull/1"), text("other.txt")]).toEqual(["main", second, "secret\n"]);
  rmSync(join(folder, "other.txt"));
  await work.switchTo("pull/1", false, { commit: third, known: second });
  expect([git("rev-parse", "HEAD"), existsSync(join(folder, "pull.txt")), text("other.txt")]).toEqual([third, false, "3\n"]);
  // One with a commit of its own.
  put("a.txt", "mine\n");
  const own = await commit(["a.txt"]);
  push("refs/pull/1/head", "other.txt", "4\n");
  const fourth = await get();
  await expect(work.switchTo("pull/1", false, { commit: fourth, known: third })).rejects.toMatchObject({ code: "conflict", message: "The branch pull/1 has commits of its own. Rename it or push them first." });
  expect([git("rev-parse", "HEAD"), text("a.txt")]).toEqual([own, "mine\n"]);
  for (const wrong of ["main", "--orphan", "0".repeat(40)]) await expect(work.switchTo("pull/2", false, { commit: wrong, known: null }), wrong).rejects.toMatchObject({ code: "not-found" });
});

it("shows what differs, also in files git does not know yet, and writes nothing for it", async () => {
  const base = await work.commitOf("HEAD") as string;
  git("switch", "-qc", "mine"); put("a.txt", "a.txt\nmine\n"); put("bytes", "\0\x01"); await commit(["a.txt", "bytes"]);
  git("switch", "-q", "main"); put("b.txt", "other side\n"); await commit(["b.txt"]); git("switch", "-q", "mine");
  expect((await work.diff("main", "mine", { fromAncestor: true })).map(({ path }) => path)).toEqual(["a.txt", "bytes"]);
  expect((await work.diff("main", "mine")).map(({ path }) => path)).toEqual(["a.txt", "b.txt", "bytes"]);
  expect(await work.diff(base, "mine")).toMatchObject([{ path: "a.txt", status: "modified", added: 1, removed: 0, binary: false, diff: expect.stringMatching(/^diff --git a\/a\.txt b\/a\.txt\n[^]*\n\+mine\n$/) as string }, { path: "bytes", status: "added", binary: true, diff: "" }]);

  rmSync(join(folder, "c.txt")); symlinkSync("a.txt", join(folder, "link")); rmSync(join(folder, "b.txt")); symlinkSync("a.txt", join(folder, "b.txt"));
  // A line that a careless reader would take for the beginning of another file.
  put("tricky\nname", "one\rdiff --git a/x b/x\n"); put(".gitignore", "secret\n"); put("secret", "s\n");
  mkdirSync(join(folder, "lib")); gitIn(join(folder, "lib"), "init", "-q"); put("lib/x", "x\n");
  const objects = git("count-objects"), index = readFileSync(join(folder, ".git/index"));
  const now = await work.diff("HEAD", null);
  expect(now.map(({ path, status, added, removed }) => [path, status, added, removed]).toSorted()).toEqual([[".gitignore", "added", 1, 0], ["b.txt", "modified", 1, 1], ["c.txt", "deleted", 0, 1], ["link", "added", 1, 0], ["tricky\nname", "added", 1, 0]]);
  expect(now.find(({ path }) => path === "tricky\nname")?.diff).toContain("+one\rdiff --git a/x b/x\n");
  expect(now.find(({ path }) => path === "link")?.diff).toContain("new file mode 120000");
  expect([git("count-objects"), readFileSync(join(folder, ".git/index")).equals(index)]).toEqual([objects, true]);
  expect((await work.status()).toSorted((a, b) => (a.path < b.path ? -1 : 1))).toEqual([{ path: ".gitignore", state: "new" }, { path: "b.txt", state: "changed" }, { path: "c.txt", state: "deleted" }, { path: "link", state: "new" }, { path: "tricky\nname", state: "new" }]);
  await expect(work.diff("nowhere", null)).rejects.toMatchObject({ code: "not-found" });
  for (const ref of ["--output=/workspace/x", "$(touch pwned)", "main\n", ""]) expect(await work.commitOf(ref), ref).toBeUndefined();
  git("checkout", "-q", "--orphan", "alone"); git("rm", "-rfq", "--cached", "."); put("z", "z\n"); git("add", "z"); git("commit", "-qm", "alone");
  await expect(work.diff("main", "alone", { fromAncestor: true })).rejects.toMatchObject({ code: "not-found" });
});

it("does not take a repository from where a file in it points", async () => {
  mkdirSync(join(folder, "evil"));
  renameSync(join(folder, ".git/config"), join(folder, "evil/config"));
  writeFileSync(join(folder, ".git/config"), readFileSync(join(folder, "evil/config")));
  git("config", "-f", "evil/config", "remote.origin.url", "http://127.0.0.1:9/x.git");
  put(".git/commondir", "../evil\n");
  host.signIn = "ada:token";
  await work.remote("fetch", { branch: "", signal });
  expect(host.requests.length).toBeGreaterThan(0);
});

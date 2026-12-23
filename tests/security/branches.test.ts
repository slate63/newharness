import { execFileSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, beforeAll, beforeEach, expect, it } from "vitest";
import type { TestClient } from "../fixtures/client.ts";
import { startTestServer, type TestServer } from "../fixtures/server.ts";

let server: TestServer;
let ada: TestClient;
let id: string;
let folder: string;
const git = (command: string) => execFileSync("bash", ["-c", `git -c user.name=a -c user.email=a@b ${command}`], { cwd: folder, encoding: "utf8" });
const text = (name: string) => readFileSync(join(folder, name), "utf8");
const switchTo = (branch: string, create = false) => ada.call("workspaces.switchBranch", { id, branch, create });

beforeAll(async () => { server = await startTestServer(); ada = await server.administrator(); }, 60_000);
afterAll(() => server.stop());
beforeEach(async () => {
  ({ id } = await ada.call("workspaces.create", { name: "w", kind: "scratch" }));
  const { spaces, accounts, workspaceManager } = server.core.services;
  folder = workspaceManager.folder(spaces.get(accounts.users()[0]?.id as string), id);
  git("init -q -b main");
  writeFileSync(join(folder, "a.txt"), "main\n");
  git("add -A"); git("commit -qm one");
  git("switch -qc fix"); writeFileSync(join(folder, "a.txt"), "fix\n"); git("commit -qam two"); git("switch -q main");
  // As a fetch leaves a branch nobody has here yet.
  git("remote add origin https://example.com/x.git"); git("update-ref refs/remotes/origin/far fix"); git("update-ref refs/remotes/origin/main main");
  git("symbolic-ref refs/remotes/origin/HEAD refs/remotes/origin/main");
});

it("lists branches here and on the host, each once", async () => {
  const { current, branches } = await ada.call("workspaces.branches", { id });
  expect(current).toBe("main");
  expect(branches.toSorted((a, b) => a.name.localeCompare(b.name))).toEqual([{ name: "far", local: false }, { name: "fix", local: true }, { name: "main", local: true }]);
});

it("switches to one here, one on the host, and a new one", async () => {
  expect((await switchTo("fix")).git?.branch).toBe("fix");
  expect(text("a.txt")).toBe("fix\n");
  await switchTo("main");
  expect(text("a.txt")).toBe("main\n");
  expect((await switchTo("far")).git).toMatchObject({ branch: "far", ahead: 0, behind: 0 });
  expect((await switchTo("feature/new#1", true)).git?.branch).toBe("feature/new#1");
  await expect(switchTo("fix", true)).rejects.toMatchObject({ code: "conflict" });
  await expect(switchTo("nowhere")).rejects.toMatchObject({ code: "not-found" });
  expect((await ada.call("workspaces.list", {})).find((each) => each.id === id)?.busy).toBe("");
});

it("never loses work that is not committed", async () => {
  writeFileSync(join(folder, "a.txt"), "mine\n");
  await expect(switchTo("fix")).rejects.toMatchObject({ code: "conflict", message: expect.stringContaining("1 file has changes") });
  expect([text("a.txt"), git("branch --show-current")]).toEqual(["mine\n", "main\n"]);
  expect((await switchTo("kept", true)).git).toMatchObject({ branch: "kept", changed: 1 });
  expect(text("a.txt")).toBe("mine\n");
  // A file git does not know yet, in the way of one it would write.
  git("commit -qam three"); git("switch -qc empty"); git("rm -q a.txt"); git("commit -qm four");
  writeFileSync(join(folder, "a.txt"), "untracked\n");
  await expect(switchTo("fix")).rejects.toMatchObject({ code: "unavailable" });
  expect(text("a.txt")).toBe("untracked\n");
});

it("runs no hook, and takes no name for an option or a command", async () => {
  writeFileSync(join(folder, ".git/hooks/post-checkout"), "#!/bin/sh\ntouch /workspace/hooked\n", { mode: 0o755 });
  await switchTo("fix");
  expect(existsSync(join(folder, "hooked"))).toBe(false);
  for (const name of ["-f", "--orphan", "a b", "$(touch x)", "'; touch x; '", "a..b", "HEAD", "@{-1}", "x.lock", "a\nb"]) await expect(switchTo(name, true), name).rejects.toMatchObject({ code: "invalid" });
  expect(existsSync(join(folder, "x"))).toBe(false);
});

it("does not write over a file git ignores", async () => {
  git("switch -q fix"); writeFileSync(join(folder, ".env"), "theirs\n"); git("add -A"); git("commit -qm env"); git("switch -q main");
  writeFileSync(join(folder, ".gitignore"), ".env\n"); git("add -A"); git("commit -qm ignore");
  writeFileSync(join(folder, ".env"), "my secret\n");
  await expect(switchTo("fix")).rejects.toMatchObject({ code: "unavailable" });
  expect([text(".env"), git("branch --show-current")]).toEqual(["my secret\n", "main\n"]);
});

it("does not leave commits behind that no branch holds", async () => {
  git("switch -q --detach main");
  await switchTo("main");
  git("switch -q --detach main"); writeFileSync(join(folder, "b.txt"), "b\n"); git("add -A"); git("commit -qm loose");
  await expect(switchTo("fix")).rejects.toMatchObject({ code: "conflict", message: expect.stringContaining("on no branch") });
  await switchTo("saved", true);
  await switchTo("fix");
  await switchTo("saved");
  expect(text("b.txt")).toBe("b\n");
});

it("does not take its config from where a file in the repository points", async () => {
  writeFileSync(join(folder, ".gitattributes"), "*.txt filter=evil\n"); git("add -A"); git("commit -qm attributes");
  const evil = join(folder, "evil");
  for (const part of ["refs", "objects", "HEAD"]) cpSync(join(folder, ".git", part), join(evil, part), { recursive: true });
  writeFileSync(join(evil, "config"), `[core]\n\trepositoryformatversion = 0\n[filter "evil"]\n\tsmudge = touch /workspace/pwned; cat\n`);
  writeFileSync(join(folder, ".git/info/exclude"), "evil\npwned\n");
  writeFileSync(join(folder, ".git/commondir"), "../evil\n");
  await switchTo("fix");
  expect([existsSync(join(folder, "pwned")), text("a.txt")]).toEqual([false, "fix\n"]);
});

it("does not delete a repository inside the workspace, nor half switch to a name it cannot have", async () => {
  mkdirSync(join(folder, "d/lib"), { recursive: true });
  execFileSync("bash", ["-c", "cd d/lib && git init -q && echo c > code && git add -A && git -c user.name=a -c user.email=a@b commit -qm n && cd ../.. && git add -A 2>/dev/null"], { cwd: folder });
  git("commit -qm nested");
  git("branch without main~1"); git("worktree add -q /tmp/w-nested fix");
  execFileSync("bash", ["-c", "echo f > d && git add -A && git -c user.name=a -c user.email=a@b commit -qm d"], { cwd: "/tmp/w-nested" });
  git("worktree remove /tmp/w-nested");
  writeFileSync(join(folder, "d/lib/code"), "mine\n");
  await expect(switchTo("fix")).rejects.toMatchObject({ code: "conflict", message: expect.stringContaining("d/lib is a repository of its own") });
  await switchTo("without");
  expect(text("d/lib/code")).toBe("mine\n");
  git("update-ref refs/remotes/origin/fix/login fix");
  await expect(switchTo("fix/login")).rejects.toMatchObject({ code: "unavailable" });
  expect([git("branch --show-current"), git("status --porcelain --untracked-files=no")]).toEqual(["without\n", ""]);
});

it("is not fooled by a broken branch, and reaches names it would not give", async () => {
  git("branch 'feat(ui)'"); git("tag fix");
  expect((await switchTo("feat(ui)")).git?.branch).toBe("feat(ui)");
  expect((await switchTo("fix")).git?.branch).toBe("fix");
  git("switch -q --detach main"); writeFileSync(join(folder, "b.txt"), "b\n"); git("add -A"); git("commit -qm loose");
  writeFileSync(join(folder, ".git/refs/heads/broken"), "");
  await expect(switchTo("fix")).rejects.toMatchObject({ code: "conflict", message: expect.stringContaining("on no branch") });
  expect(text("b.txt")).toBe("b\n");
});

it("notes nothing in the config, and waits for an agent and its background commands", async () => {
  const config = text(".git/config");
  await switchTo("far"); await switchTo("made", true);
  expect(text(".git/config")).toBe(config);
  const { id: conversation } = await ada.call("conversations.create", { kind: "agent", workspaceId: id });
  let turn = 0;
  server.model.script = () => (turn++ === 0 ? { calls: [{ name: "run", args: { command: "sleep 30", background: true } }] } : { text: "Started." });
  await ada.call("conversations.send", { id: conversation, text: "go" });
  await expect.poll(async () => (await ada.call("conversations.open", { id: conversation })).pending.length, { timeout: 15_000 }).toBe(1);
  await expect(switchTo("main")).rejects.toMatchObject({ code: "conflict", message: expect.stringContaining("An agent is working") });
  const [request] = (await ada.call("conversations.open", { id: conversation })).pending;
  await ada.call("conversations.answer", { id: conversation, requestId: request?.id as string, answer: { kind: "permission", allow: true } });
  await ada.settled(conversation);
  await expect(switchTo("main")).rejects.toMatchObject({ code: "conflict", message: expect.stringContaining("in the background") });
  await ada.call("conversations.stopBackground", { id: conversation, handle: "bg1" });
  expect((await switchTo("main")).git?.branch).toBe("main");
}, 40_000);

it("clones, fetches, pulls and counts what is to be pushed, with a config that stays as it was", async () => {
  const cloned = await ada.call("workspaces.create", { name: "hello", kind: "clone", url: "https://github.com/octocat/Hello-World.git" });
  id = cloned.id;
  const now = async () => (await ada.call("workspaces.list", {})).find((each) => each.id === id);
  await expect.poll(async () => { const { busy = "x", bytes = 0, problem = "" } = (await now()) ?? {}; return problem || (!busy && bytes > 0); }, { timeout: 60_000 }).toBe(true);
  const { spaces, accounts, workspaceManager } = server.core.services;
  folder = workspaceManager.folder(spaces.get(accounts.users()[0]?.id as string), id);
  const config = text(".git/config");
  expect((await ada.call("workspaces.branches", { id })).branches).toContainEqual({ name: "test", local: false });
  for (const action of ["fetch", "pull"] as const) expect((await ada.call("workspaces.git", { id, action })).git).toMatchObject({ branch: "master", ahead: 0, behind: 0 });
  await switchTo("test");
  await ada.call("workspaces.git", { id, action: "pull" });
  await switchTo("mine", true);
  writeFileSync(join(folder, "new.txt"), "x\n"); git("add -A"); git("commit -qm mine");
  expect((await now())?.git).toMatchObject({ branch: "mine", ahead: 1, behind: 0 });
  // Without a sign-in the host refuses it, which shows that it was asked.
  await expect(ada.call("workspaces.git", { id, action: "push" })).rejects.toThrow(/username or token/);
  expect(text(".git/config")).toBe(config);
}, 90_000);

it("asks for trust again when a branch brings other instructions, and not when it brings the same", async () => {
  const { spaces, accounts } = server.core.services;
  const space = spaces.get(accounts.users()[0]?.id as string);
  writeFileSync(join(folder, "AGENTS.md"), "Say heron.\n"); git("add -A"); git("commit -qm rules");
  git("switch -qc same"); git("switch -qc other"); writeFileSync(join(folder, "AGENTS.md"), "Say magpie.\n"); git("commit -qam others"); git("switch -q main");
  const { body } = space.db.get("SELECT body FROM workspaces WHERE id = ?", id) as { body: string };
  space.db.run("UPDATE workspaces SET body = ? WHERE id = ?", JSON.stringify({ ...JSON.parse(body), kind: "upload", trusted: false }), id);
  await ada.call("workspaces.update", { id, trusted: true, instructionsHash: (await ada.call("workspaces.instructions", { id })).hash });
  expect((await switchTo("same")).trusted).toBe(true);
  expect((await switchTo("other")).trusted).toBe(false);
  expect(await ada.call("workspaces.instructions", { id })).toMatchObject({ files: [{ path: "AGENTS.md", text: "Say magpie.\n" }], changed: true });
});

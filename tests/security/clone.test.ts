import { execFileSync } from "node:child_process";
import { cpSync, existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, expect, it, vi } from "vitest";
import { readConfig } from "../../apps/server/src/config.ts";
import type { TestClient } from "../fixtures/client.ts";
import { hostileBranches, Repository } from "../fixtures/git-cases.ts";
import { GitHttp } from "../fixtures/git-http.ts";
import { startTestServer, type TestServer } from "../fixtures/server.ts";

/** A server without a sandbox: its own git, in a process that can open no connection, talks to a git host through the server. */
const changedConfig = "This repository's git config has changed since it was cloned, so your credentials are not sent. Clone it again.";
const read = readConfig({});
const engine = (read.ok && read.config.core.engine) || undefined;
let server: TestServer, ada: TestClient, host: GitHttp, count = 0;
const gitIn = (cwd: string, ...args: string[]) => execFileSync("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], env: { PATH: process.env.PATH, HOME: "/nonexistent", GIT_CONFIG_NOSYSTEM: "1" } }).trim();
const find = async (id: string) => (await ada.call("workspaces.list", {})).find((each) => each.id === id);
const signIn = `Basic ${Buffer.from("ada:ab12-cd34").toString("base64")}`;

beforeAll(async () => {
  const programs = mkdtempSync(join(tmpdir(), "nh-programs-"));
  writeFileSync(join(programs, "bwrap"), "#!/bin/sh\nexit 1\n", { mode: 0o755 });
  vi.stubEnv("PATH", `${programs}:${process.env.PATH ?? ""}`);
  host = await new GitHttp().listen();
  host.signIn = "ada:ab12-cd34";
  server = await startTestServer({ engine });
  ada = await server.administrator();
  await ada.confirmed("server.updateSettings", { allowedPrivate: ["127.0.0.1"] });
  await vi.waitFor(async () => { if (!(await ada.call("server.info", {})).git) throw new Error(server.log.join("\n")); }, { timeout: 60_000, interval: 250 });
}, 90_000);
afterAll(async () => { await server.stop(); host.close(); vi.unstubAllEnvs(); });

/** A repository on the host, and somebody else's copy of it. */
function hosted(make: (theirs: Repository) => void): { theirs: Repository; bare: string; name: string } {
  const name = `r${count++}.git`, theirs = new Repository(mkdtempSync(join(tmpdir(), "nh-theirs-")));
  const bare = host.repository(name);
  make(theirs);
  rmSync(bare, { recursive: true }); cpSync(join(theirs.folder, ".git"), bare, { recursive: true });
  gitIn(bare, "config", "core.bare", "true");
  host.requests.length = 0;
  return { theirs, bare, name };
}
async function clone(name: string, branch?: string): Promise<{ id: string; folder: string; problem: string }> {
  const { id } = await ada.call("workspaces.create", { name, kind: "clone", url: host.address(name), credential: { username: "ada", password: "ab12-cd34" }, ...(branch ? { branch } : {}) });
  await expect.poll(async () => { const found = await find(id); return Boolean(found && !found.busy && (found.problem || found.bytes)); }, { timeout: 60_000 }).toBe(true);
  const { workspaceManager, spaces } = server.core.services;
  return { id, folder: workspaceManager.folder(spaces.get((await ada.call("server.info", {})).user.id), id), problem: (await find(id))?.problem ?? "" };
}

it("clones, fetches all history, pulls and pushes, and what it leaves is sound for git", async () => {
  const { theirs, bare, name } = hosted((r) => { for (let at = 0; at < 60; at++) r.put("a.txt", `${at}\n`).commit(String(at)); r.put(".gitattributes", "*.bin filter=lfs\n").commit(); });
  const { id, folder, problem } = await clone(name);
  expect(problem).toBe("");
  expect(gitIn(folder, "rev-list", "--count", "HEAD")).toBe("50");
  await expect.poll(async () => (await find(id))?.git, { timeout: 20_000 }).toMatchObject({ branch: "main", changed: 0, partial: true });
  expect((await find(id))?.notes).toEqual(["This repository keeps large files elsewhere (Git LFS). They were not fetched."]);
  expect(await ada.call("workspaces.git", { id, action: "fetch-all" })).toMatchObject({ git: { partial: false } });
  expect(gitIn(folder, "rev-list", "--count", "HEAD")).toBe("61");

  theirs.put("theirs.txt").commit(); theirs.git("push", "-q", bare, "main");
  expect(await ada.call("workspaces.git", { id, action: "fetch" })).toMatchObject({ git: { behind: 1 } });
  expect(await ada.call("workspaces.git", { id, action: "pull" })).toMatchObject({ git: { behind: 0 } });
  expect(readFileSync(join(folder, "theirs.txt"), "utf8")).toBe("theirs.txt\n");
  const { workspaceManager, spaces } = server.core.services;
  writeFileSync(join(folder, "mine.txt"), "mine\n");
  const made = await workspaceManager.git(spaces.get((await ada.call("server.info", {})).user.id), id).commit({ message: "mine", author: { name: "Ada", email: "ada@example.org" }, paths: ["mine.txt"] });
  expect(await ada.call("workspaces.git", { id, action: "push" })).toMatchObject({ git: { ahead: 0 } });
  expect(gitIn(bare, "rev-parse", "main")).toBe(made);
  for (const each of [folder, bare]) expect(gitIn(each, "fsck", "--strict", "--no-dangling")).toBe("");
  expect(gitIn(folder, "status", "--porcelain")).toBe("");
  expect(host.requests.every(({ authorization }) => authorization === signIn)).toBe(true);
  expect(readFileSync(join(folder, ".git/config"), "utf8")).not.toContain("ab12-cd34");

  // With another address in the config, nothing is sent anywhere.
  host.requests.length = 0;
  gitIn(folder, "config", "remote.origin.url", host.address("other.git"));
  for (const action of ["fetch", "pull", "push"] as const) await expect(ada.call("workspaces.git", { id, action })).rejects.toMatchObject({ message: changedConfig });
  expect(host.requests).toEqual([]);
}, 120_000);

it("leaves nothing of a commit that would write into what git keeps, or elsewhere", async () => {
  let names: string[] = [];
  const { name } = hosted((r) => {
    r.put("a.txt").commit();
    names = hostileBranches(r).slice(0, -1);
    const oid = r.git("rev-parse", "HEAD:a.txt");
    // Files with which a repository would tell git what to do.
    for (const path of ["config", "info/exclude", "commondir", "objects/info/alternates"]) {
      const [file = "", ...above] = path.split("/").reverse();
      const make = (kind: string, its: string, named: string) => execFileSync("git", ["hash-object", "-t", "tree", "-w", "--stdin", "--literally"], { cwd: r.folder, encoding: "utf8", input: Buffer.concat([Buffer.from(`${kind} ${named}\0`), Buffer.from(its, "hex")]) }).trim();
      let tree = make("100644", oid, file);
      for (const folder of [...above, ".git"]) tree = make("40000", tree, folder);
      const branch = `inside-${path.replaceAll("/", "-")}`;
      r.git("update-ref", `refs/heads/${branch}`, r.git("commit-tree", "-m", branch, tree));
      names.push(branch);
    }
  });
  await Promise.all([0, 1, 2].map(async (part) => {
    for (const branch of names.filter((_, at) => at % 3 === part)) {
      const { folder, problem } = await clone(name, branch);
      expect(problem, branch).toMatch(/invalid path|twice|cannot read/);
      expect(readdirSync(folder), branch).toEqual([]);
    }
  }));
  expect(existsSync("/tmp/hit")).toBe(false);
}, 180_000);

it("says what the host says, and keeps the sign-in to itself", async () => {
  const { name } = hosted((r) => { r.put("a.txt").commit(); });
  expect((await clone("none.git")).problem).toMatch(/^Git said: fatal: repository '.*none\.git' not found$/);
  host.signIn = "ada:other";
  try { expect((await clone(name)).problem).toBe("The git host refused the username or token."); } finally { host.signIn = "ada:ab12-cd34"; }
  expect(server.log.join("\n")).not.toContain("ab12-cd34");
}, 120_000);

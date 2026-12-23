import { execFileSync } from "node:child_process";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, beforeEach, expect, it } from "vitest";
import type { TestClient } from "../fixtures/client.ts";
import { FakeGitHost } from "../fixtures/git-host.ts";
import { GitHttp } from "../fixtures/git-http.ts";
import { startTestServer, type TestServer } from "../fixtures/server.ts";

const token = "kingfisher-one";
const basic = (name: string, password: string) => `Basic ${Buffer.from(`${name}:${password}`).toString("base64")}`;
let server: TestServer, ada: TestClient, host: GitHttp, other: GitHttp;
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
    const bare = each.repository("shop.git"), work = mkdtempSync(join(tmpdir(), "nh-theirs-"));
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

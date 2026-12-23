import { execFile, execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { expect, it } from "vitest";
import { GitHttp } from "../../../../../tests/fixtures/git-http.ts";
import { isBranchName, isPlainName } from "./git-work.ts";
import { answerer, changesIn, onlyThere, without } from "./native.ts";

const answer = (prompt: string, sign: Record<string, string> = { NH_GIT_SCHEME: "https://", NH_GIT_HOST: "git.example", NH_GIT_USERNAME: "ada", NH_GIT_PASSWORD: "token" }) => {
  const { status, stdout } = spawnSync("/bin/sh", ["-c", answerer, "ask.sh", prompt], { env: { PATH: process.env.PATH ?? "", ...sign }, encoding: "utf8" });
  return [status, stdout];
};

it("answers git's question for the sign-in only for the address it belongs to", () => {
  expect(answer("Username for 'https://git.example': ")).toEqual([0, "ada"]);
  expect(answer("Password for 'https://ada@git.example': ")).toEqual([0, "token"]);
  expect(answer("Password for 'https://git.example': ")).toEqual([0, "token"]);
  for (const other of ["http://git.example", "http://ada@git.example", "https://git.example:8443", "https://ada@git.example:8443", "https://evil.example", "https://ada@evil.example", "https://git.example.evil.example", "https://a@git.example'@evil.example", "https://a@git.example': @evil.example"]) {
    for (const asked of ["Username", "Password"]) expect(answer(`${asked} for '${other}': `), other).toEqual([1, ""]);
  }
  // Nobody signed in: git gets nothing, and the host's refusal is what is told.
  expect(answer("Username for 'https://git.example': ", {})).toEqual([0, ""]);
});

it("asks for a repository with .git, and follows a host with a saved token nowhere", async () => {
  const [host, other] = [await new GitHttp().listen(), await new GitHttp().listen()];
  try {
    for (const each of [host, other]) execFileSync("git", ["-c", "user.name=a", "-c", "user.email=a@b.example", "commit-tree", "-m", "one", execFileSync("git", ["mktree"], { cwd: each.repository("x.git"), input: "", encoding: "utf8" }).trim()], { cwd: join(each.folder, "x.git") });
    const list = (address: string) => promisify(execFile)("git", ["ls-remote", address], { cwd: mkdtempSync(join(tmpdir(), "nh-no-repository-")), env: { PATH: process.env.PATH ?? "", GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: "/dev/null", GIT_TERMINAL_PROMPT: "0", ...onlyThere(new URL(address)) } });
    for (const address of [host.address("x"), host.address("x/"), host.address("x.git")]) {
      host.requests.length = 0;
      await list(address);
      expect(host.requests.length).toBeGreaterThan(0);
      expect(host.requests.filter(({ path }) => !path.startsWith("/x.git/")), address).toEqual([]);
    }
    host.instead = ({ path }) => ({ status: 302, headers: { location: other.address(path.slice(1)) } });
    await expect(list(host.address("x"))).rejects.toThrow(/returned error: 302/);
    expect(other.requests).toEqual([]);
  } finally { host.close(); other.close(); }
});

it("shows nothing of a sign-in that a host repeats", () => {
  const credential = { username: "ada", password: "kingfisher-one" }, header = Buffer.from("ada:kingfisher-one").toString("base64");
  expect(without(credential, `remote: Basic ${header} kingfisher-one is unknown`)).toBe("remote: Basic ... ... is unknown");
  expect(without(null, "remote: unknown")).toBe("remote: unknown");
});

it("reads git's lists and diffs together, by their order", () => {
  const raw = (kind: string, path: string) => `:100644 100644 ${"a".repeat(40)} ${"b".repeat(40)} ${kind}\0${path}\0`;
  const patch = (name: string, line: string) => `diff --git a/${name} b/${name}\n--- a/${name}\n+++ b/${name}\n@@ -1 +1 @@\n${line}\n`;
  const lists = `${raw("M", "a\tb")}${raw("T", "link")}${raw("A", "pic")}${raw("D", "z")}1\t2\ta\tb\0${"1\t1\tlink\0"}-\t-\tpic\0${"0\t1\tz\0"}\0`;
  const patches = [patch("x", "+one\rdiff --git a/q b/q"), patch("link", "-file"), patch("link", "+target"), "diff --git a/pic b/pic\nBinary files differ\n", patch("z", "-gone")];
  expect(changesIn(lists + patches.join(""), false)).toEqual([
    { path: "a\tb", binary: false, added: 1, removed: 2, status: "modified", diff: patches[0] },
    { path: "link", binary: false, added: 1, removed: 1, status: "modified", diff: `${patches[1]}${patches[2]}` },
    { path: "pic", binary: true, added: 0, removed: 0, status: "added", diff: "" },
    { path: "z", binary: false, added: 0, removed: 1, status: "deleted", diff: patches[4] },
  ]);
  // What was cut off is left out rather than shown as if it were all.
  expect(changesIn(lists + patches.join("").slice(0, -3), true).at(-1)).toMatchObject({ path: "z", removed: 1, diff: "" });
  expect(changesIn("", false)).toEqual([]);
});

it("knows which names git takes for a branch", () => {
  for (const name of ["main", "pull/12", "feature/new#1", "feat(ui)", "ü"]) expect(isBranchName(name), name).toBe(true);
  for (const name of ["", "-f", "a b", "a..b", "a:b", "+a:b", "HEAD", "@", "@{-1}", "x.lock", "x.lock/y", "/a", "a/", "a//b", ".a", "a/.b", "a\nb", "a\\b", "a*"]) expect(isBranchName(name), name).toBe(false);
  for (const name of ["feat(ui)", "a'b", "a;b", "$(x)", "a`b"]) expect(isPlainName(name), name).toBe(false);
});

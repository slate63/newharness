import { spawnSync } from "node:child_process";
import { expect, it } from "vitest";
import { isBranchName, isPlainName } from "./git-work.ts";
import { answerer, changesIn } from "./native.ts";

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

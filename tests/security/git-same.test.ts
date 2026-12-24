import { execFileSync } from "node:child_process";
import { cpSync, mkdirSync, mkdtempSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { beforeAll, describe, expect, it } from "vitest";
import { readConfig } from "../../apps/server/src/config.ts";
import { builtInSource } from "../../packages/core/src/workspace/engines/built-in.ts";
import { BuiltInGit, type GitRunner } from "../../packages/core/src/workspace/git/built-in.ts";
import type { GitPlace } from "../../packages/core/src/workspace/git/git-work.ts";
import { NativeGit } from "../../packages/core/src/workspace/git/native.ts";
import { withoutHost } from "../fixtures/built-in-git.ts";
import { doneBy, gitCases, hostileBranches, lookOf, Repository } from "../fixtures/git-cases.ts";

/** Each step takes several processes, so only some cases are done here. All of them are in `tests/unit/agents/git-same.test.ts`, without the real processes. */
const chosen = ["files new, changed, gone and put forward", "names of every kind", "programs, links and binary files", "something in the way", "somebody else's work", "repositories inside"];
const read = readConfig({});
const config = (read.ok && read.config.core.engine) || { deno: "", folder: "", start: "" };
const said: string[] = [];
// Commands are switched off, which says nothing about git.
const source = builtInSource({ config, mayRun: () => false, whyNoSandbox: () => "A test.", log: (line) => said.push(line) });
let run: GitRunner, base: string;
const placeOf = (folder: string): GitPlace => ({ userId: "u", workspaceId: "w", folder, origin: new URL("https://git.example/a.git"), credential: () => null, guarded: (_doing, work) => work(), minding: (work) => work() });
const native = (folder: string) => new NativeGit(placeOf(folder), { mount: (writable) => ({ host: folder, inside: "/workspace", writable }), temporary: base, egressSocket: async () => undefined });
const builtIn = (folder: string) => new BuiltInGit(placeOf(folder), { run, ...withoutHost, root: (writable) => ({ host: folder, inside: "/workspace", writable }) });
const running = () => readdirSync("/proc").filter((name) => /^\d+$/.test(name)).filter((id) => { try { return readFileSync(`/proc/${id}/cmdline`, "utf8").includes("engine.js\0git"); } catch { return false; } });

beforeAll(async () => {
  base = mkdtempSync("/data/git-same-");
  await source.check();
  const git = source.git();
  if (!git) throw new Error(said.join("\n"));
  run = git;
}, 90_000);

describe("the server's own git in the image", { timeout: 120_000 }, () => {
  it.each(gitCases.filter(({ name }) => chosen.includes(name)))("does and says the same as the git program: $name", async (each) => {
    const repository = new Repository(mkdtempSync(join(base, "r-")));
    const made = each.make(repository) ?? [];
    const folders = ["native", "own"].map((name) => { const folder = `${repository.folder}-${name}`; cpSync(repository.folder, folder, { recursive: true, verbatimSymlinks: true, preserveTimestamps: true }); return folder; }) as [string, string];
    const [theirs, ours] = await Promise.all([doneBy(native(folders[0]), folders[0], each, made), doneBy(builtIn(folders[1]), folders[1], each, made)]);
    expect(ours).toHaveLength(theirs.length);
    for (const [at, step] of theirs.entries()) expect(ours[at], `after step ${at}`).toEqual(step);
    expect(running()).toEqual([]);
  });
  it("finds every case that was chosen", () => { expect(gitCases.filter(({ name }) => chosen.includes(name))).toHaveLength(chosen.length); });

  it("writes nothing outside the workspace or into what git keeps, whatever a commit says", async () => {
    const outside = mkdtempSync(join(base, "o-"));
    const repository = new Repository(join(outside, "in"));
    repository.put("a.txt").commit("one");
    const names = hostileBranches(repository);
    const before = await lookOf(repository.folder);
    const kept = () => ["config", "HEAD", "index"].map((name) => readFileSync(join(repository.folder, ".git", name)).toString("base64"));
    const was = kept();
    for (const name of names) await expect(builtIn(repository.folder).switchTo(name, false), name).rejects.toThrow(/invalid path|twice|cannot read/);
    expect(await lookOf(repository.folder)).toEqual(before);
    expect(kept()).toEqual(was);
    expect(readdirSync(outside)).toEqual(["in"]);
    expect(said.filter((line) => line.includes("ended early"))).toEqual([]);
  });
  it("starts no hook and no program that the repository names", async () => {
    const repository = new Repository(mkdtempSync(join(base, "r-")));
    repository.put(".gitattributes", "*.txt filter=mine diff=mine\n").put("a.txt").commit("one"); repository.git("branch", "other");
    mkdirSync(join(repository.folder, ".git/hooks"), { recursive: true });
    for (const hook of ["pre-commit", "commit-msg", "post-commit", "post-checkout", "reference-transaction"]) repository.put(`.git/hooks/${hook}`, `#!/bin/sh\ntouch ${base}/hit\n`, true);
    for (const [name, value] of [["filter.mine.clean", `touch ${base}/hit; cat`], ["filter.mine.smudge", `touch ${base}/hit; cat`], ["diff.mine.textconv", `touch ${base}/hit; cat`], ["core.fsmonitor", `touch ${base}/hit`]] as const) execFileSync("git", ["config", name, value], { cwd: repository.folder });
    repository.put("a.txt", "changed\n");
    const git = builtIn(repository.folder);
    await git.state(); await git.diff("HEAD", null);
    await git.commit({ message: "m", author: { name: "A", email: "a@b.example" }, paths: ["a.txt"] });
    await git.switchTo("other", false);
    expect(readdirSync(base)).not.toContain("hit");
  });
});

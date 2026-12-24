import { execFile } from "node:child_process";
import { cpSync, mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it, vi } from "vitest";
import { BuiltInGit } from "../../../packages/core/src/workspace/git/built-in.ts";
import type { GitPlace } from "../../../packages/core/src/workspace/git/git-work.ts";
import { NativeGit } from "../../../packages/core/src/workspace/git/native.ts";
import { runHere, withoutHost } from "../../fixtures/built-in-git.ts";
import { doneBy, gitCases, hostileBranches, lookOf, Repository } from "../../fixtures/git-cases.ts";

// The sandbox needs Linux. Here the git program of this computer runs without it, on folders that this test made.
vi.mock("../../../packages/core/src/workspace/programs.ts", () => ({
  runConfined: async ([mount]: { host: string }[], [, , script = "", ...args]: string[], { environment }: { environment: Record<string, string> }) => {
    const host = mount?.host ?? "";
    const own = mkdtempSync(join(tmpdir(), "nh-tmp-"));
    const here = (text: string) => text.replaceAll("/tmp/", `${own}/`).replaceAll("/workspace", host);
    const env = { PATH: process.env.PATH, HOME: "/nonexistent", GIT_CONFIG_NOSYSTEM: "1", TZ: "UTC", ...Object.fromEntries(Object.entries(environment).map(([name, value]) => [name, here(value)])) };
    return new Promise((done) => { execFile("bash", ["-c", here(script), ...args], { cwd: host, maxBuffer: 1e9, env }, (error, output, said) => { rmSync(own, { recursive: true }); done({ exitCode: error ? Number(error.code) || 1 : 0, output: output + said, truncated: false }); }); });
  },
}));

const base = mkdtempSync(join(tmpdir(), "nh-same-"));
afterAll(() => { rmSync(base, { recursive: true, maxRetries: 5 }); });

const placeOf = (folder: string): GitPlace => ({ userId: "u", workspaceId: "w", folder, origin: new URL("https://git.example/a.git"), credential: () => null, guarded: (_doing, work) => work(), minding: (work) => work() });
const native = (folder: string) => new NativeGit(placeOf(folder), { mount: (writable) => ({ host: folder, inside: "/workspace", writable }), temporary: base, egressSocket: async () => undefined });
const builtIn = (folder: string) => new BuiltInGit(placeOf(folder), { run: runHere(), ...withoutHost, root: (writable) => ({ host: folder, inside: "/workspace", writable }) });
const copyOf = (folder: string, name: string) => { cpSync(folder, `${folder}-${name}`, { recursive: true, verbatimSymlinks: true, preserveTimestamps: true }); return `${folder}-${name}`; };

describe("the git program and the server's own git do and say the same", { timeout: 60_000 }, () => {
  it.concurrent.each(gitCases)("$name", async (each) => {
    const repository = new Repository(mkdtempSync(join(base, "r-")));
    const made = each.make(repository) ?? [];
    const [one, two] = [copyOf(repository.folder, "native"), copyOf(repository.folder, "own")];
    const [theirs, ours] = await Promise.all([doneBy(native(one), one, each, made), doneBy(builtIn(two), two, each, made)]);
    expect(ours).toHaveLength(theirs.length);
    for (const [at, step] of theirs.entries()) expect(ours[at], `after step ${at}`).toEqual(step);
  });
});

describe("the server's own git", () => {
  it("puts nothing outside the folder or into what git keeps, whatever a commit says", async () => {
    const outside = mkdtempSync(join(base, "o-"));
    const repository = new Repository(join(outside, "in"));
    repository.put("a.txt").commit("one");
    const names = hostileBranches(repository);
    const before = await lookOf(repository.folder);
    for (const name of names) await expect(builtIn(repository.folder).switchTo(name, false), name).rejects.toThrow(/invalid path|twice|cannot read/);
    expect(await lookOf(repository.folder)).toEqual(before);
    expect(readdirSync(outside)).toEqual(["in"]);
  });
  it("leaves a repository alone that says it needs something it does not know", async () => {
    const repository = new Repository(mkdtempSync(join(base, "r-")));
    repository.put("a.txt").commit("one"); repository.git("branch", "other"); repository.git("config", "core.repositoryFormatVersion", "1"); repository.git("config", "extensions.somethingNew", "true");
    const git = builtIn(repository.folder);
    expect(await git.state()).toBeNull();
    await expect(git.switchTo("other", false)).rejects.toThrow("This repository is kept in a form that the built-in git does not know.");
  });
  it("reads a large repository's list in a moment", async () => {
    const repository = new Repository(mkdtempSync(join(base, "r-")));
    for (let at = 0; at < 3000; at++) repository.put(`folder-${at % 60}/${at}.txt`);
    repository.commit("many");
    const begun = performance.now();
    expect(await builtIn(repository.folder).status()).toEqual([]);
    expect(performance.now() - begun).toBeLessThan(3000);
  });
});

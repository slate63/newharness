import { execFileSync } from "node:child_process";
import { appendFileSync, cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { BuiltInGit, configFor, type GitRunner } from "../../../packages/core/src/workspace/git/built-in.ts";
import type { GitPlace } from "../../../packages/core/src/workspace/git/git-work.ts";
import { indexPack, makePack } from "../../../packages/engine/src/git-pack.ts";
import { hosting, runHere, withoutHost } from "../../fixtures/built-in-git.ts";
import { hostileBranches, Repository } from "../../fixtures/git-cases.ts";

const base = mkdtempSync(join(tmpdir(), "nh-online-"));
afterAll(() => { rmSync(base, { recursive: true, maxRetries: 5 }); });
const origin = new URL("https://git.example/a.git");
const signal = new AbortController().signal;
let theirs: Repository, bare: string, folder: string, count = 0;
const at = (where: string) => (...args: string[]) => execFileSync("git", args, { cwd: where, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], env: { PATH: process.env.PATH, HOME: "/nonexistent", GIT_CONFIG_NOSYSTEM: "1" } }).trim();
const git = (...args: string[]) => at(folder)(...args);
const placeOf = (where: string): GitPlace => ({ userId: "u", workspaceId: "w", folder: where, origin, credential: () => null, guarded: (_doing, work) => work(), minding: (work) => work() });
const workWith = (run: GitRunner, where = folder) => new BuiltInGit(placeOf(where), { run, ...withoutHost, root: (writable) => ({ host: where, inside: "/workspace", writable }) });
const work = () => workWith(runHere(hosting(bare)));
const clone = (depth: number | null = 50, branch?: string) => work().clone({ depth, ...(branch ? { branch } : {}), progress: () => {}, signal });
const remote = (action: "fetch" | "pull" | "push", all = false, branch = "main") => work().remote(action, { branch, all, signal });
const push = (...refs: string[]) => theirs.git("push", "-q", "--force", bare, ...(refs.length ? refs : ["main"]));
/** Many commits at once, as fast as git can take them. */
const more = (commits: number, path = "a.txt") => {
  const branch = theirs.git("symbolic-ref", "HEAD");
  const stream = Array.from({ length: commits }, (_, i) => {
    const text = `${path} ${count++}\n`;
    return `commit ${branch}\ncommitter Some Body <some@body.example> ${1_750_000_000 + count * 60} +0000\ndata <<END\n${path} ${i}\nEND\n${i ? "" : `from ${branch}^0\n`}M 100644 inline ${path}\ndata ${text.length}\n${text}\n`;
  }).join("");
  execFileSync("git", ["fast-import", "--quiet"], { cwd: theirs.folder, input: stream });
  theirs.git("reset", "-q", "--hard");
};
/** Git itself finds nothing wrong, and no change. */
const isSound = () => { expect(git("fsck", "--strict", "--no-dangling")).toBe(""); expect(git("status", "--porcelain")).toBe(""); };

beforeEach(() => {
  const own = mkdtempSync(join(base, "r-"));
  bare = join(own, "host.git"); folder = join(own, "work");
  mkdirSync(folder);
  execFileSync("git", ["init", "-q", "--bare", "-b", "main", bare]);
  theirs = new Repository(join(own, "theirs"));
  theirs.put("a.txt").put("folder/run.sh", "#!/bin/sh\n", true).put("ü b.txt").link("link", "a.txt").commit("one");
});

describe("the built-in git and a git host", { timeout: 60_000 }, () => {
  it("clones the newest commits of one branch, and all of them when asked", async () => {
    more(60); theirs.git("branch", "other"); theirs.git("tag", "v1"); push("main", "other", "v1");
    expect(await clone()).toEqual({ partial: true, lfs: false, submodules: false });
    isSound();
    expect(readFileSync(join(folder, ".git/config"), "utf8")).toBe(configFor(origin, "main"));
    expect(git("config", "--get", "remote.origin.url")).toBe(origin.href);
    expect(git("rev-parse", "--abbrev-ref", "main@{upstream}")).toBe("origin/main");
    expect(git("rev-list", "--count", "HEAD")).toBe("50");
    expect(git("for-each-ref", "--format=%(refname)")).toBe("refs/heads/main\nrefs/remotes/origin/HEAD\nrefs/remotes/origin/main");
    expect(await work().state()).toEqual({ branch: "main", changed: 0, ahead: 0, behind: 0, partial: true });
    await remote("fetch", true);
    isSound();
    expect(git("rev-list", "--count", "HEAD")).toBe("61");
    expect(await work().state()).toMatchObject({ partial: false });
    expect((await work().branches()).map(({ name }) => name).sort()).toEqual(["main", "other"]);
  });
  it("clones a branch by its name, all of a short history, and a repository without a commit", async () => {
    theirs.git("switch", "-qc", "topic/one"); more(2); push("main", "topic/one");
    expect(await clone(50, "topic/one")).toMatchObject({ partial: false });
    expect(git("branch", "--show-current")).toBe("topic/one");
    isSound();
    folder += "-2"; mkdirSync(folder);
    await expect(clone(50, "none")).rejects.toMatchObject({ message: "Git said: fatal: Remote branch none not found in upstream origin" });
    expect(readdirSync(folder)).toEqual([]);
    at(bare)("update-ref", "-d", "refs/heads/main"); at(bare)("update-ref", "-d", "refs/heads/topic/one");
    await clone();
    expect(git("status", "--porcelain", "--branch")).toBe("## No commits yet on main...origin/main [gone]");
  });
  it("takes in what is new, and drops what is gone", async () => {
    more(60); theirs.git("branch", "gone"); theirs.git("branch", "place"); push("main", "gone", "place");
    await clone(); await remote("fetch");
    expect(git("branch", "-r", "--format=%(refname:short)").split("\n")).toEqual(["origin", "origin/gone", "origin/main", "origin/place"]);
    // Names that are packed together have to go there too.
    git("pack-refs", "--all");
    more(70); theirs.git("branch", "-D", "place"); theirs.git("switch", "-qc", "place/below"); more(3, "b.txt"); theirs.git("switch", "-q", "main");
    push("main", ":gone", ":place"); push("place/below");
    await remote("fetch");
    isSound();
    expect(git("branch", "-r", "--format=%(refname:short)").split("\n")).toEqual(["origin", "origin/main", "origin/place/below"]);
    // The new commits join up with those that were here, however many there are.
    expect(await work().state()).toEqual({ branch: "main", changed: 0, ahead: 0, behind: 70, partial: true });
    await remote("pull");
    expect(await work().state()).toMatchObject({ behind: 0 });
    expect(git("rev-parse", "HEAD")).toBe(theirs.git("rev-parse", "main"));
    isSound();
    await remote("fetch", true);
    expect(git("rev-list", "--count", "--all")).toBe(theirs.git("rev-list", "--count", "main", "place/below"));
    isSound();
  });
  it("pulls beside changes that are in nobody's way, and never over them", async () => {
    push(); await clone();
    theirs.put("a.txt", "theirs\n").put("new.txt", "theirs\n").remove("ü b.txt").commit("two"); push();
    const mine = new Repository(folder);
    mine.put("a.txt", "mine\n");
    await expect(remote("pull")).rejects.toMatchObject({ message: "Git said: error: Your local changes to the following files would be overwritten by merge:\n\ta.txt\nPlease commit your changes or stash them before you merge.\nAborting" });
    mine.git("checkout", "a.txt"); mine.put("new.txt", "mine\n");
    await expect(remote("pull")).rejects.toMatchObject({ message: expect.stringContaining("untracked working tree files would be overwritten") as string });
    expect(readFileSync(join(folder, "new.txt"), "utf8")).toBe("mine\n");
    mine.remove("new.txt").put("folder/run.sh", "mine\n").put("own.txt"); mine.git("add", "own.txt");
    await remote("pull");
    expect(git("status", "--porcelain").split("\n")).toEqual(["M folder/run.sh", "A  own.txt"]);
    expect(readFileSync(join(folder, "new.txt"), "utf8")).toBe("theirs\n");
    expect(existsSync(join(folder, "ü b.txt"))).toBe(false);
    expect(git("rev-parse", "HEAD")).toBe(theirs.git("rev-parse", "main"));
    await expect(remote("pull", false, "none")).rejects.toMatchObject({ message: "Git said: fatal: couldn't find remote ref refs/heads/none" });
  });
  it("pushes what is new and nothing by force", async () => {
    more(60); push(); await clone();
    const author = { name: "Ada", email: "ada@example.org" }, mine = new Repository(folder);
    const commit = (path: string) => { mine.put(path, `mine ${count++}\n`); return work().commit({ message: path, author, paths: [path] }); };
    await commit("folder/deep/new.txt"); const last = await commit("a.txt");
    expect(await work().state()).toMatchObject({ ahead: 2 });
    await remote("push");
    expect(at(bare)("rev-parse", "main")).toBe(last);
    expect(at(bare)("fsck", "--strict", "--no-dangling")).toBe("");
    expect(await work().state()).toMatchObject({ ahead: 0 });
    await remote("push");
    // A new branch, without a commit of its own and with one.
    await work().switchTo("topic/new", true); await remote("push", false, "topic/new");
    await commit("b.txt"); await remote("push", false, "topic/new");
    expect(at(bare)("rev-list", "--count", "main..topic/new")).toBe("1");
    expect(at(bare)("fsck", "--strict", "--no-dangling")).toBe("");

    await work().switchTo("main", false);
    theirs.git("pull", "-q", bare, "main"); theirs.put("theirs.txt").commit(); push();
    await commit("mine.txt");
    await expect(remote("push")).rejects.toMatchObject({ message: "The git host has commits on main that are not here. Pull them first." });
    await expect(remote("pull")).rejects.toMatchObject({ code: "conflict", message: "The two histories have parted. Pull requests and merges are made on the git host." });
    await expect(remote("push")).rejects.toMatchObject({ message: "The two histories have parted. Pull requests and merges are made on the git host." });
    expect(at(bare)("rev-parse", "main")).toBe(theirs.git("rev-parse", "HEAD"));
  });
  it("tells why the host took nothing", async () => {
    push(); await clone();
    new Repository(join(bare, "../other")).put("x").commit();
    appendFileSync(join(bare, "config"), "[receive]\n\tdenyCurrentBranch = refuse\n");
    new Repository(join(bare, "../hook")).put("pre-receive", "#!/bin/sh\necho 'main is protected' >&2\nexit 1\n", true);
    execFileSync("cp", [join(bare, "../hook/pre-receive"), join(bare, "hooks/pre-receive")]);
    new Repository(folder).put("a.txt", "mine\n");
    await work().commit({ message: "m", author: { name: "A", email: "a@b.example" }, paths: ["a.txt"] });
    await expect(remote("push")).rejects.toMatchObject({ message: "Git said: main is protected ! [remote rejected] main (pre-receive hook declined)" });
    expect(await work().state()).toMatchObject({ ahead: 1 });
  });
  it("fetches one ref under a name of its own", async () => {
    more(60); push(); await clone();
    theirs.git("switch", "-qc", "pull"); more(3, "p.txt"); push("pull:refs/pull/7/head");
    const commit = await work().fetchRef("refs/pull/7/head", "refs/newharness/7", { depth: 50, signal });
    expect(commit).toBe(theirs.git("rev-parse", "HEAD"));
    isSound();
    expect(git("rev-list", "--count", "main..refs/newharness/7")).toBe("3");
    await work().switchTo("pull/7", false, { commit, known: null });
    isSound();
    await expect(work().fetchRef("refs/pull/8/head", "refs/newharness/8", { depth: 50, signal })).rejects.toMatchObject({ code: "not-found" });
    await expect(work().fetchRef("refs/pull/7/head", "refs/heads/main", { depth: 50, signal })).rejects.toMatchObject({ code: "invalid" });
  });
  it("tells of large files that are kept elsewhere and of repositories inside", async () => {
    theirs.put(".gitattributes", "*.bin filter=lfs diff=lfs merge=lfs -text\n").put("x.bin", "version https://git-lfs.github.com/spec/v1\n").put(".gitmodules", "[submodule \"s\"]\n\tpath = s\n\turl = https://git.example/s.git\n");
    theirs.git("add", "."); theirs.git("update-index", "--add", "--cacheinfo", `160000,${theirs.git("rev-parse", "HEAD")},s`); theirs.git("commit", "-qm", "two"); push();
    expect(await clone()).toEqual({ partial: false, lfs: true, submodules: true });
    expect(readdirSync(join(folder, "s"))).toEqual([]);
    expect(readFileSync(join(folder, "x.bin"), "utf8")).toContain("git-lfs");
  });
  it("leaves nothing of a commit that would write elsewhere", async () => {
    // Git itself would not push them, and the last one, a file without a name, it does not even send.
    const names = hostileBranches(theirs).slice(0, -1);
    rmSync(bare, { recursive: true }); cpSync(join(theirs.folder, ".git"), bare, { recursive: true });
    for (const name of names) {
      await expect(clone(50, name), name).rejects.toThrow(/invalid path|twice|cannot read/);
      expect(readdirSync(folder)).toEqual([]);
    }
    expect(readdirSync(join(folder, "..")).sort()).toEqual(["host.git", "theirs", "work"]);
  });
  it("believes nothing that is damaged, and no name that leads out of the folder for names", async () => {
    more(3); push();
    const real = hosting(bare);
    for (const change of [(bytes: Buffer) => bytes.subarray(0, -30), (bytes: Buffer) => { bytes[bytes.length - 40] = (bytes[bytes.length - 40] as number) ^ 1; return bytes; }, () => Buffer.from("hello"), () => Buffer.alloc(0)]) {
      const run = runHere((ask, body) => { const answer = Buffer.from(real(ask, body)); return ask.step === "pack" ? change(answer) : answer; });
      await expect(workWith(run).clone({ depth: 50, progress: () => {}, signal })).rejects.toMatchObject({ code: "unavailable", message: expect.stringMatching(/damaged|does not know/) as string });
      expect(readdirSync(folder)).toEqual([]);
    }
    await clone();
    const oid = theirs.git("rev-parse", "HEAD");
    const lines = ["# service=git-upload-pack\n", undefined, `${oid} HEAD\0side-band-64k shallow symref=HEAD:refs/heads/main\n`, ...["heads/../../config", "heads/../../../../out", "heads/a.lock", "heads/.x", "heads/main"].map((name) => `${oid} refs/${name}\n`), undefined];
    const forged = Buffer.from(lines.map((line) => (line === undefined ? "0000" : (line.length + 4).toString(16).padStart(4, "0") + line)).join(""));
    await workWith(runHere(() => forged)).remote("fetch", { branch: "", signal });
    expect(git("for-each-ref", "--format=%(refname)")).toBe("refs/heads/main\nrefs/remotes/origin/HEAD\nrefs/remotes/origin/main");
    expect(readFileSync(join(folder, ".git/config"), "utf8")).toBe(configFor(origin, "main"));
  });
});

describe("a pack", () => {
  it("is read and listed as git does it, also where one object is made from another", () => {
    const lines = Array.from({ length: 3000 }, (_, line) => `This is line ${line} of a long file.`);
    for (let i = 0; i < 30; i++) { lines[i * 90] = `changed ${i}`; theirs.put("long.txt", lines.join("\n")).commit(String(i)); }
    theirs.git("repack", "-adfq", "--depth=50");
    const packs = join(theirs.folder, ".git/objects/pack"), [name = ""] = readdirSync(packs).filter((each) => each.endsWith(".pack"));
    expect(theirs.git("verify-pack", "-v", `.git/objects/pack/${name}`)).toContain("chain length = 10");
    const { index, name: sum } = indexPack(readFileSync(join(packs, name)));
    expect(`pack-${sum}.pack`).toBe(name);
    expect(Buffer.compare(index, readFileSync(join(packs, name.replace(".pack", ".idx"))))).toBe(0);
  });
  it("that this git makes can be read by the other", () => {
    const objects = [0, 1, 15, 16, 2047, 2048, 300_000].map((size) => ({ type: "blob", bytes: new Uint8Array(size).fill(65) }));
    const pack = makePack(objects);
    expect(indexPack(pack).count).toBe(7);
    execFileSync("git", ["index-pack", "--stdin", "--strict"], { cwd: bare, input: pack, stdio: ["pipe", "ignore", "pipe"] });
    expect(at(bare)("cat-file", "-s", at(bare)("rev-parse", "--verify", execFileSync("git", ["hash-object", "--stdin"], { input: objects[6]?.bytes, encoding: "utf8" }).trim()))).toBe("300000");
  });
});

import { existsSync, mkdtempSync, readFileSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { wordsHere } from "../../../tests/fixtures/built-in-git.ts";
import { Repository } from "../../../tests/fixtures/git-cases.ts";
import { AskError, type Asks } from "./wire.ts";
import { runShell } from "./shell.ts";

const base = mkdtempSync(join(tmpdir(), "nh-words-"));
afterAll(() => { rmSync(base, { recursive: true, maxRetries: 5 }); });

/** Two commits and a branch, then something of everything that can be different. */
function made() {
  const its = new Repository(mkdtempSync(join(base, "r-")));
  its.put("src/a.ts", "one\ntwo\nthree\n").put("src/b.ts").put("gone.txt").put("with space.txt").put(".gitignore", "*.log\nout/\n").put("ä.txt").commit("First\n\nWith more\n  to say.");
  its.git("branch", "other");
  its.put("src/a.ts", "one\n2\nthree\n").put("bin.dat", new Uint8Array([0, 1, 2, 255])).commit("Second");
  const say = async (...args: string[]) => { const { exitCode, output, errors } = await wordsHere(its.folder, args); expect(errors).toBe(""); expect(exitCode).toBe(0); return output; };
  const refused = async (...args: string[]) => { const { exitCode, output, errors } = await wordsHere(its.folder, args); expect(exitCode).toBe(1); return errors || output; };
  /** What the git program prints, with its last line's end. */
  const git = (...args: string[]) => { const text = its.git("-c", "core.quotePath=false", "-c", "core.abbrev=7", ...args); return text && `${text}\n`; };
  return { its, say, refused, git };
}
function changed() {
  const all = made();
  all.its.put("src/a.ts", "one\n2\nthree\nfour\n").put("src/b.ts", "other\n").remove("gone.txt").put("with space.txt", "x\n").put("new/x.txt").put("new/y.txt").put("src/new.ts").put("a.log");
  all.its.git("add", "src/b.ts", "src/new.ts");
  return all;
}

describe("git in the built-in shell shows", () => {
  it("in short what the git program does", async () => {
    const { its, say, git } = changed();
    // The first letter of the git program's first line can be a space, which the helper cuts off.
    expect((await say("status", "-s")).trim()).toBe(git("status", "-s").trim());
    expect((await wordsHere(its.folder, ["status", "--short"], { folder: "/workspace/src" })).output).toMatch(/ D \.\.\/gone\.txt\n M a\.ts\nM {2}b\.ts\n[^]*\?\? \.\.\/new\/\n/);
  });
  it("in words what is where, and what can be done with it", async () => {
    const { its, say } = changed();
    expect(await say("status")).toBe(`On branch main
Changes to be committed:
  (use "git restore --staged <file>..." to unstage)
\tmodified:   src/b.ts
\tnew file:   src/new.ts

Changes not staged for commit:
  (use "git add <file>..." to update what will be committed)
  (use "git restore <file>..." to discard changes in working directory)
\tdeleted:    gone.txt
\tmodified:   src/a.ts
\tmodified:   with space.txt

Untracked files:
  (use "git add <file>..." to include in what will be committed)
\tnew/
`);
    its.commit();
    expect(await say("status")).toBe("On branch main\nnothing to commit, working tree clean\n");
  });
  it.each([["diff"], ["diff", "--staged"], ["diff", "--stat"], ["diff", "--staged", "--stat"], ["diff", "HEAD~1"], ["diff", "--staged", "HEAD~1"], ["diff", "other", "--", "src"], ["diff", "--", "src/a.ts"], ["diff", "src/a.ts"], ["diff", "--", "nothing-here"],
    ["log"], ["log", "--oneline"], ["log", "-n", "1"], ["log", "-1", "--oneline"], ["show", "HEAD"], ["show"], ["show", "--stat", "HEAD~1"], ["show", "HEAD~1:src/a.ts"], ["branch"]])("the same as the git program: %s %s %s %s", async (...args) => {
    const { say, git } = changed();
    const given = args.filter((each) => each !== undefined);
    // The helper of the tests cuts off a space at the beginning.
    expect((await say(...given)).trim()).toBe(git(...given).trim());
  });
  it("programs, links, empty files, binary files and merges as the git program does", async () => {
    const { its, say, git } = made();
    its.put("run.sh", "x\n").put("empty").put("bin.dat", new Uint8Array([0, 9])).link("to-a", "src/a.ts").commit("More");
    its.git("update-index", "--chmod=+x", "run.sh"); its.git("commit", "-q", "-m", "Mode"); its.git("reset", "-q", "--hard"); its.remove("bin.dat").put("empty", "").commit("Less");
    its.git("switch", "-q", "other"); its.put("side.txt").commit("Side"); its.git("merge", "-q", "--no-edit", "main");
    for (const args of [["show", "HEAD^2"], ["show", "HEAD^2~1"], ["show", "HEAD^2~2"], ["show"], ["log"], ["log", "--oneline"], ["diff", "HEAD^2~2"]]) expect(await say(...args), args.join(" ")).toBe(git(...args));
  });
  it("a file of a commit as it was", async () => {
    const { its } = made();
    const { output } = await wordsHere(its.folder, ["show", "HEAD:ä.txt"]);
    expect(output).toBe("ä.txt\n");
  });
  it("where the command stands, also below the folder of the repository", async () => {
    const { its } = changed();
    const from = (args: string[], folder: string) => wordsHere(its.folder, args, { folder });
    expect((await from(["diff", "--stat", "a.ts"], "/workspace/src")).output).toContain(" src/a.ts | 1 +\n");
    expect((await from(["show", "HEAD:./a.ts"], "/workspace/src")).output).toBe("one\n2\nthree\n");
    expect(await from(["diff", "--", "../../x"], "/workspace/src")).toMatchObject({ exitCode: 1, errors: "fatal: '../../x' is outside the repository." });
    const empty = mkdtempSync(join(base, "e-"));
    expect(await wordsHere(empty, ["status"])).toMatchObject({ exitCode: 1, errors: "fatal: not a git repository (or any of the parent directories): .git" });
  });
});

describe("git in the built-in shell changes", () => {
  it("what is put forward, by name, by folder and as a whole", async () => {
    const { its, say, refused, git } = changed();
    const short = () => git("status", "-s").trimEnd().split("\n").map((line) => line.trim());
    expect(await say("add", "src/a.ts", "gone.txt")).toBe("");
    expect(short()).toEqual(expect.arrayContaining(["D  gone.txt", "M  src/a.ts"]));
    await say("add", "new");
    expect(short()).toContain("A  new/x.txt");
    expect(await refused("add", "nowhere")).toBe("fatal: pathspec 'nowhere' did not match any files");
    expect(await refused("add", "a.log")).toBe("The following paths are ignored by one of your .gitignore files:\na.log");
    await say("add", "-A");
    expect(git("diff")).toBe("");
    expect(await say("restore", "--staged", ".")).toBe("");
    expect(git("diff", "--staged")).toBe("");
    its.remove("src").put("src", "a file now\n");
    await say("add", ".");
    expect(short()).toEqual(expect.arrayContaining(["A  src", "D  src/a.ts"]));
    expect(git("fsck", "--strict", "--no-dangling")).toBe("");
  });
  it("commits, which are the assistant's", async () => {
    const { its, say, refused, git } = changed();
    expect(await say("commit", "-m", "Third", "-m", "More")).toMatch(/^\[main [0-9a-f]{7}\] Third\n 2 files changed, 2 insertions\(\+\), 1 deletion\(-\)\n create mode 100644 src\/new\.ts\n$/);
    expect(git("log", "-1", "--format=%an <%ae>|%cn|%B")).toBe("Assistant <assistant@localhost>|Assistant|Third\n\nMore\n");
    expect(git("status", "-s")).toContain("src/a.ts");
    expect(await say("commit", "-am", "All that is known")).toContain(" delete mode 100644 gone.txt\n");
    expect(git("status", "-s")).toBe("?? new/\n");
    expect(await refused("commit", "-m", "Nothing")).toContain('nothing added to commit but untracked files present (use "git add" to track)\n');
    expect(await refused("commit", "-m", " ")).toBe("Aborting commit due to empty commit message.");
    its.put(".git/MERGE_HEAD", `${its.git("rev-parse", "other")}\n`);
    expect(await refused("commit", "-m", "x")).toBe("Git is in the middle of a merge or a rebase here. Finish that first.");
    its.remove(".git/MERGE_HEAD");
    expect(git("fsck", "--strict", "--no-dangling")).toBe("");
  });
  it("the very first commit", async () => {
    const its = new Repository(mkdtempSync(join(base, "r-"))).put("a.txt");
    expect((await wordsHere(its.folder, ["status"])).output).toBe('On branch main\n\nNo commits yet\n\nUntracked files:\n  (use "git add <file>..." to include in what will be committed)\n\ta.txt\n\nnothing added to commit but untracked files present (use "git add" to track)\n');
    expect((await wordsHere(its.folder, ["log"])).errors).toBe("fatal: there are no commits yet");
    await wordsHere(its.folder, ["add", "."]);
    expect((await wordsHere(its.folder, ["commit", "-m", "First"])).output).toMatch(/^\[main \(root-commit\) [0-9a-f]{7}\] First\n 1 file changed, 1 insertion\(\+\)\n create mode 100644 a\.txt\n$/);
    expect(its.git("status", "-s")).toBe("");
  });
  it("files back to what is put forward, and leaves the others alone", async () => {
    const { its, say, refused, git } = changed();
    const time = statSync(join(its.folder, "ä.txt")).mtimeMs;
    expect(await say("restore", "src/a.ts", "gone.txt", "ä.txt")).toBe("");
    expect(git("status", "-s")).not.toMatch(/gone|src\/a/);
    expect(readFileSync(join(its.folder, "src/a.ts"), "utf8")).toBe("one\n2\nthree\n");
    expect(statSync(join(its.folder, "ä.txt")).mtimeMs).toBe(time);
    expect(await refused("restore", "nowhere")).toBe("error: pathspec 'nowhere' did not match any file(s) known to git");
  });
  it("branches, with the refusals that the button has", async () => {
    const { its, say, refused, git } = made();
    await say("branch", "mine");
    expect(await say("branch")).toBe("* main\n  mine\n  other\n");
    expect(await refused("branch", "mine")).toBe("There is a branch named mine already.");
    for (const name of ["../../config", "a b", "-x..", "HEAD"]) expect((await wordsHere(its.folder, ["branch", name])).exitCode, name).toBe(1);
    expect(await say("switch", "other")).toBe("Switched to branch 'other'\n");
    expect(git("branch", "--show-current")).toBe("other\n");
    expect(git("status", "-s")).toBe("");
    expect(existsSync(join(its.folder, "bin.dat"))).toBe(false);
    its.put("src/b.ts", "mine\n");
    expect(await say("switch", "other")).toBe("Already on 'other'\n");
    expect(await refused("switch", "main")).toContain("1 file has changes that are not committed.");
    expect(await say("switch", "-c", "next/one")).toBe("Switched to a new branch 'next/one'\n");
    expect(await refused("switch", "nowhere")).toContain("There is no branch named nowhere here.");
  });
});

describe("git in the built-in shell refuses", () => {
  const only = "The built-in git knows only: status, diff, log, show, add, commit, branch, switch, restore. Fetch, pull and push are buttons for the user.";
  it.each([["push"], ["fetch", "origin"], ["checkout", "main"], ["-c", "core.pager=x", "log"], ["-C", "/tmp", "status"], ["constructor"], []])("what it does not know, and says what it does: %s", async (...args) => {
    expect(await wordsHere(base, args.filter((each) => each !== undefined))).toEqual({ exitCode: 1, output: "", errors: only });
  });
  it.each([
    [["status", "--porcelain=v2"], "status [-s]"], [["diff", "--output=x"], "diff [--staged] [--stat] [<commit>] [-- <paths>]"], [["log", "main"], "log [-n <n>] [--oneline]"], [["log", "-n"], "log [-n <n>] [--oneline]"], [["log", "-n", "x"], "log [-n <n>] [--oneline]"],
    [["add"], "add <paths>|-A"], [["commit"], "commit -m <text> [-a]"], [["commit", "-m", "x", "--amend"], "commit -m <text> [-a]"], [["branch", "-D", "x"], "branch [<name>]"], [["switch"], "switch [-c] <name>"], [["restore", "--source=x", "a"], "restore [--staged] <paths>"],
  ] as const)("an option it does not know, and says how it is written: %j", async (args, form) => {
    expect((await wordsHere(base, [...args])).errors).toBe(`The built-in git understands only: git ${form}`);
  });
  it("a helper that may change one file: that file can be restored, nothing can be put forward or committed, and nothing is left half done", async () => {
    const { its, git } = changed();
    const before = git("status", "-s");
    const helper = (...args: string[]) => wordsHere(its.folder, args, { mayWrite: (path) => path === "/workspace/src/a.ts" });
    its.git("branch", "third", "other");
    for (const args of [["add", "src/b.ts"], ["add", "src/a.ts"], ["commit", "-m", "x"], ["commit", "-am", "x"], ["branch", "x"], ["switch", "-c", "x"], ["restore", "--staged", "src/b.ts"], ["restore", "gone.txt"]]) expect(await helper(...args), args.join(" ")).toMatchObject({ exitCode: 1, errors: expect.stringContaining("is not yours to change.") });
    expect(git("status", "-s")).toBe(before);
    expect((await helper("diff", "--stat")).exitCode).toBe(0);
    expect((await helper("restore", "src/a.ts")).exitCode).toBe(0);
    its.commit();
    const at = readFileSync(join(its.folder, "src/a.ts"), "utf8");
    expect((await helper("switch", "third")).errors).toBe("/workspace/.git/HEAD is not yours to change.");
    expect(readFileSync(join(its.folder, "src/a.ts"), "utf8")).toBe(at);
  });
  it("to change a name that is protected, before anything else changes", async () => {
    const { its, git } = made();
    its.git("switch", "-q", "-c", "tools"); its.put(".vscode/tasks.json", "{}\n").put("a-first.txt").commit("tools"); its.git("switch", "-q", "main");
    const closed = { closed: ["/workspace/.vscode"] };
    expect(await wordsHere(its.folder, ["switch", "tools"], closed)).toMatchObject({ exitCode: 1, errors: "This would change .vscode/tasks.json, which is protected. Ask the user to do it." });
    expect(git("status", "-s") + git("branch", "--show-current")).toBe("main\n");
    expect((await wordsHere(its.folder, ["switch", "other"], closed)).exitCode).toBe(0);
  });
});

describe("git in a command", () => {
  it("works in a pipe, and its errors do not", async () => {
    const { its } = changed();
    // The shell waits for each answer, so what git says is made ready before.
    const ready = new Map<string, Awaited<ReturnType<typeof wordsHere>>>();
    for (const args of [["log"], ["push"], ["show", "HEAD:ä.txt"]]) ready.set(args.join(" "), await wordsHere(its.folder, args));
    const bytes = (text: string) => Buffer.from(text).toString("latin1");
    const asks = ((ask: { what: string; name: string; args: string[]; path: string }) => {
      if (ask.what === "program") { expect(ask.name).toBe("git"); const { exitCode, output, errors } = ready.get(ask.args.join(" ")) as { exitCode: number; output: string; errors: string }; return { value: { exitCode, output: bytes(output), errors: bytes(errors && `${errors}\n`) }, bytes: new Uint8Array() }; }
      if (ask.what === "stat") return { value: ask.path === "/workspace" ? { kind: "folder", bytes: 0, modifiedMs: 0, changedMs: 0, inode: 1, executable: false } : null, bytes: new Uint8Array() };
      throw new AskError("ENOENT");
    }) as unknown as Asks;
    const run = async (command: string) => (await runShell({ command, folder: "/workspace", environment: {}, limits: { timeMs: 30_000, outputBytes: 1e6, fileBytes: 1e6, steps: 1000 } }, asks)).output;
    expect((await run("git log | head -3")).split("\n")).toEqual([expect.stringMatching(/^commit [0-9a-f]{40}$/), "Author: Some Body <some@body.example>", expect.stringMatching(/^Date: {3}\w{3} \w{3} \d+ [\d:]{8} 2023 \+0200$/), ""]);
    expect(await run("git show HEAD:ä.txt")).toBe("ä.txt\n");
    expect(await run("git push | wc -l; git push || echo no")).toMatch(/^\s*0\nno\n(The built-in git knows only:.*\n){2}$/);
  });
});

import { execFile, execFileSync } from "node:child_process";
import { chmodSync, lstatSync, mkdirSync, readdirSync, readFileSync, readlinkSync, renameSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { GitWork } from "../../packages/core/src/workspace/git/git-work.ts";

/** A repository that a test makes with the git program. */
export class Repository {
  readonly folder: string;
  #at = 1_700_000_000;
  constructor(folder: string) { this.folder = folder; mkdirSync(folder, { recursive: true }); this.git("init", "-q", "-b", "main"); }
  git(...args: string[]): string {
    const when = `${this.#at += 60} +0200`;
    return execFileSync("git", ["-c", "user.name=Some Body", "-c", "user.email=some@body.example", "-c", "commit.gpgsign=false", "-c", "gc.auto=0", "-c", "maintenance.auto=false", "-c", "advice.detachedHead=false", ...args], { cwd: this.folder, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], env: { PATH: process.env.PATH, HOME: "/nonexistent", GIT_CONFIG_NOSYSTEM: "1", GIT_AUTHOR_DATE: when, GIT_COMMITTER_DATE: when }, maxBuffer: 1e9 }).trim();
  }
  put(path: string, content: string | Uint8Array = `${path}\n`, executable = false): this { const at = join(this.folder, path); mkdirSync(dirname(at), { recursive: true }); writeFileSync(at, content); if (executable) chmodSync(at, 0o755); return this; }
  link(path: string, to: string): this { mkdirSync(dirname(join(this.folder, path)), { recursive: true }); symlinkSync(to, join(this.folder, path)); return this; }
  remove(...paths: string[]): this { for (const path of paths) rmSync(join(this.folder, path), { recursive: true }); return this; }
  move(from: string, to: string): this { mkdirSync(dirname(join(this.folder, to)), { recursive: true }); renameSync(join(this.folder, from), join(this.folder, to)); return this; }
  commit(message = "work"): string { this.git("add", "-A"); this.git("commit", "-q", "--allow-empty", "-m", message); return this.git("rev-parse", "HEAD"); }
  /** As after a fetch. */
  onHost(branch: string, commit = "HEAD"): this { this.git("update-ref", `refs/remotes/origin/${branch}`, commit); return this; }
}

const lines = (count: number, change: (line: number) => string | undefined = () => undefined) => Array.from({ length: count }, (_, at) => change(at + 1) ?? `line ${at + 1}`).join("\n") + "\n";
const code = (names: string[]) => names.map((name) => `function ${name}() {\n  const a = 1;\n  if (a) {\n    return "${name}";\n  }\n}\n`).join("\n");
const author = { name: "Ada Example", email: "ada@example.org" };
const everything = (paths: string[], message = "Work\n\nWith more to say.") => (work: GitWork) => work.commit({ message, author, paths });
const go = (branch: string, make = false, from?: { commit: string; known: string | null }) => (work: GitWork) => work.switchTo(branch, make, from);
const against = (from: string, to: string | null = null, fromAncestor = false) => (work: GitWork) => work.diff(from, to, { fromAncestor });

export type GitCase = {
  name: string;
  /** What it gives is handed to `steps`. */
  make: (repository: Repository) => string[] | void;
  /** After each one the two folders are compared as well. */
  steps?: (made: string[]) => ((work: GitWork) => Promise<unknown>)[];
};

/** Repositories on which the git program and the server's own git must do and say the same. */
export const gitCases: GitCase[] = [
  { name: "nothing in it yet", make: (r) => { r.put("a.txt").put("folder/b.txt"); }, steps: () => [everything(["a.txt"], "First"), everything(["folder/b.txt"])] },
  { name: "nothing in it, and a new branch", make: () => {}, steps: () => [go("other", true), go("main")] },
  {
    name: "files new, changed, gone and put forward",
    make: (r) => {
      for (const path of ["a.txt", "b.txt", "c.txt", "d.txt", "e.txt", "deep/er/f.txt", "deep/g.txt"]) r.put(path);
      r.commit("one"); r.put("a.txt", "other\n").remove("b.txt", "deep/er").put("new.txt").put("new folder/one.txt").put("new folder/two.txt").put("staged.txt").put("gone again.txt");
      r.git("add", "staged.txt", "gone again.txt"); r.remove("gone again.txt"); r.put("c.txt", "put forward\n"); r.git("add", "c.txt"); r.put("c.txt", "and changed\n"); r.git("rm", "-q", "d.txt"); r.git("rm", "-q", "--cached", "e.txt");
      r.put("announced.txt"); r.git("add", "-N", "announced.txt");
    },
    steps: () => [go("other"), against("HEAD"), everything(["not there"]), everything(["a.txt", "b.txt", "new folder/two.txt"]), everything(["c.txt", "d.txt", "e.txt", "announced.txt", "deep/er/f.txt"]), go("other", true), against("HEAD~1"), against("HEAD~2", "HEAD")],
  },
  {
    name: "left out by rules",
    make: (r) => {
      r.put(".gitignore", "*.log\n!keep.log\n/build/\nnode_modules\ntmp/*\n!tmp/keep\n# no rule\n\\#odd\n**/deep/skip\nfoo/**/bar\n").put("sub/.gitignore", "!sub.log\nown\n").put("a.txt").commit("one");
      for (const path of ["x.log", "keep.log", "build/x", "sub/build/x", "sub/sub.log", "sub/own", "sub/x/own/y", "own", "node_modules/a/b", "sub/node_modules/c", "tmp/a", "tmp/keep", "#odd", "q/deep/skip", "foo/1/2/bar", "foo/bar", "foo/baz"]) r.put(path);
      r.put(".git/info/exclude", "excluded*\n").put("excluded.txt").put("sub/excluded");
      r.put("kept/in.log"); r.git("add", "-f", "kept/in.log");
    },
    steps: () => [against("HEAD"), everything(["foo/baz", "kept/in.log"])],
  },
  {
    name: "names of every kind",
    make: (r) => {
      for (const path of ["with space.txt", "ümläut.txt", "日本語/文.txt", "quote\"d", "tab\there", "line\nbreak", "back\\slash", "-dash", "*.star", "[a]", "$(x)", "a", "a.b", "a-b", "a0", "😀.txt", "\uff5e.txt"]) r.put(path);
      r.commit("one\n"); for (const path of ["with space.txt", "ümläut.txt", "quote\"d", "tab\there", "line\nbreak", "back\\slash", "-dash", "*.star", "[a]", "$(x)", "😀.txt"]) r.put(path, "changed\n");
      r.put("new\tone").put("new two");
    },
    steps: () => [against("HEAD"), everything(["with space.txt", "-dash", "*.star", "[a]", "line\nbreak", "new\tone", "😀.txt"]), against("HEAD~1", "HEAD")],
  },
  {
    name: "programs, links and binary files",
    make: (r) => {
      r.put("run.sh", "#!/bin/sh\n", true).put("plain.sh", "#!/bin/sh\n").link("to", "run.sh").link("changed", "a").put("was-file", "text\n").link("was-link", "run.sh").put("bytes.bin", Buffer.from([0, 1, 2, 3])).put("big.bin", Buffer.alloc(9000, 65)).commit("one");
      chmodSync(join(r.folder, "plain.sh"), 0o755); chmodSync(join(r.folder, "run.sh"), 0o644); r.put("run.sh", "#!/bin/bash\n"); r.remove("changed", "was-file", "was-link").link("changed", "b").link("was-file", "to").put("was-link", "now text\n").put("bytes.bin", Buffer.from([0, 1])).put("new.bin", Buffer.from([1, 0])).link("new-link", "/etc/passwd");
      r.put("late.bin", Buffer.concat([Buffer.alloc(8000, 66), Buffer.from([0])]));
    },
    steps: () => [against("HEAD"), everything(["plain.sh", "run.sh", "changed", "was-file", "was-link", "bytes.bin", "new-link"]), against("HEAD~1", "HEAD")],
  },
  {
    name: "diffs of text",
    make: (r) => {
      r.put("many.txt", lines(200)).put("code.js", code(["one", "two", "three", "four"])).put("no-end.txt", "a\nb").put("gets-end.txt", "a\nb").put("empty.txt", "").put("filled.txt", "").put("emptied.txt", "x\n").put("returns.txt", "a\r\nb\r\n").put("latin.txt", Buffer.from([0xe4, 10, 0xf6, 10])).put("indent.py", "class A:\n    def one(self):\n        return 1\n\n    def three(self):\n        return 3\n").put("section.md", `# Title\n${lines(20)}`).commit("one");
      r.put("many.txt", lines(200, (at) => (at === 5 ? "five" : at === 12 ? "twelve" : at === 13 ? "" : at === 100 ? "hundred\nand more" : at === 200 ? "last" : undefined)));
      r.put("code.js", code(["zero", "one", "four", "five"])).put("no-end.txt", "a\nc").put("gets-end.txt", "a\nb\n").put("filled.txt", "x").put("emptied.txt", "").put("returns.txt", "a\r\nc\r\n").put("latin.txt", Buffer.from([0xe4, 10, 0xfc, 10])).put("indent.py", "class A:\n    def one(self):\n        return 1\n\n    def two(self):\n        return 2\n\n    def three(self):\n        return 3\n").put("section.md", `# Title\n${lines(20, (at) => (at === 15 ? "changed" : undefined))}`).put("new-empty.txt", "");
    },
    steps: () => [against("HEAD")],
  },
  {
    name: "ends of lines by rule",
    make: (r) => {
      r.put(".gitattributes", "* text=auto\n*.bat text eol=crlf\n*.sh eol=lf\n*.raw -text\n*.svg -diff\n*.dat binary\n").put("a.txt", "a\nb\n").put("run.bat", "a\r\nb\r\n").put("x.sh", "a\n").put("x.raw", "a\r\n").put("x.svg", "<svg/>\n").put("x.dat", "text\n").commit("one");
      r.git("branch", "before"); r.put("run.bat", "a\r\nb\r\nc\r\n").put("a.txt", "a\r\nb\r\n").put("x.raw", "b\r\n").put("x.svg", "<svg></svg>\n").put("x.dat", "other\n").put("new.txt", "x\r\ny\r\n").put("new.bat", "x\r\ny\r\n");
    },
    steps: () => [against("HEAD"), everything(["run.bat", "x.raw", "x.svg", "x.dat", "new.txt", "new.bat"]), go("before"), go("main")],
  },
  { name: "ends of lines by the config", make: (r) => { r.put("a.txt", "a\nb\n").put("old.txt", "a\r\nb\r\n").commit("one"); r.git("branch", "before"); r.git("config", "core.autocrlf", "true"); r.put("a.txt", "a\r\nc\r\n").put("old.txt", "a\r\nc\r\n").put("new.txt", "x\r\n"); }, steps: () => [against("HEAD"), everything(["a.txt", "old.txt", "new.txt"]), go("before"), go("main")] },
  { name: "modes that do not count", make: (r) => { r.put("a.sh", "x\n", true).put("b.sh", "x\n").commit("one"); r.git("config", "core.fileMode", "false"); chmodSync(join(r.folder, "a.sh"), 0o644); chmodSync(join(r.folder, "b.sh"), 0o755); r.put("b.sh", "y\n"); }, steps: () => [against("HEAD"), everything(["b.sh"])] },
  {
    name: "going to other branches",
    make: (r) => {
      r.put("a.txt").put("folder/b.txt").put("folder/deeper/c.txt").put("same.txt").put("becomes/file.txt").commit("one"); r.git("switch", "-qc", "other");
      r.put("a.txt", "of other\n").remove("folder", "becomes").put("becomes", "a file\n").put("later/d.sh", "x\n", true).link("later/link", "../a.txt").commit("two"); r.git("switch", "-q", "main"); r.put("a.txt", "of main\n").commit("three"); r.onHost("theirs", "other"); r.git("pack-refs", "--all"); r.git("gc", "-q");
      r.put("untracked.txt").put(".git/info/exclude", "cache\n").put("folder/cache/x");
    },
    steps: () => [go("other"), go("main"), go("theirs"), go("nowhere"), go("theirs", true), go("new", true), go("main/below", true), go("main"), against("main", "other"), against("main", "other", true), against("other", null, true), against("nowhere", null)],
  },
  {
    name: "something in the way",
    make: (r) => { r.put("a.txt").commit("one"); r.git("switch", "-qc", "other"); r.put("b.txt", "theirs\n").put("ignored.log", "theirs\n").put("place/x.txt").put("z/deep/file").commit("two"); r.git("switch", "-q", "main"); r.put(".git/info/exclude", "*.log\n").put("b.txt", "mine\n").put("ignored.log", "mine\n").put("place", "a file\n"); },
    steps: () => [go("other")],
  },
  { name: "a folder in the way of a file", make: (r) => { r.put("a.txt").commit("one"); r.git("switch", "-qc", "other"); r.put("b", "theirs\n").commit("two"); r.git("switch", "-q", "main"); r.put("b/mine.txt"); }, steps: () => [go("other")] },
  { name: "an empty folder in the way", make: (r) => { r.put("a.txt").commit("one"); r.git("switch", "-qc", "other"); r.put("b", "theirs\n").commit("two"); r.git("switch", "-q", "main"); mkdirSync(join(r.folder, "b/empty"), { recursive: true }); }, steps: () => [go("other")] },
  { name: "changes that are not committed", make: (r) => { r.put("a.txt").put("b.txt").commit("one"); r.git("branch", "other"); r.put("a.txt", "x\n").remove("b.txt"); }, steps: () => [go("other"), go("taken along", true), go("taken/along", true), go("other", true)] },
  { name: "a branch beside one of its name", make: (r) => { r.put("a.txt").commit("one"); r.git("branch", "a"); r.git("branch", "b/c"); r.onHost("a/b"); r.onHost("b"); }, steps: () => [go("a/b"), go("b"), go("a/x", true)] },
  {
    name: "on no branch", make: (r) => { r.put("a.txt").commit("one"); r.put("a.txt", "2\n").commit("two"); r.git("checkout", "-q", "HEAD~1"); },
    steps: () => [go("main"), async (work) => work.commitOf("HEAD~1")],
  },
  { name: "commits on no branch", make: (r) => { r.put("a.txt").commit("one"); r.git("checkout", "-q", "--detach"); r.put("a.txt", "2\n").commit("two"); }, steps: () => [go("main"), go("kept", true), go("main")] },
  {
    name: "somebody else's work", make: (r) => {
      const one = r.put("a.txt").commit("one"); r.git("switch", "-qc", "theirs"); const two = r.put("a.txt", "2\n").commit("two"), three = r.put("a.txt", "3\n").commit("three"); r.git("switch", "-q", "main"); r.git("branch", "-D", "theirs"); r.git("update-ref", "refs/newharness/x", three);
      const four = r.put("a.txt", "4\n").commit("four"); return [one, two, three, four];
    },
    steps: ([one = "", two = "", three = "", four = ""]) => [go("pull", false, { commit: "0".repeat(40), known: null }), go("pull", false, { commit: two, known: null }), go("pull", false, { commit: three, known: null }), go("pull", false, { commit: four, known: two }), go("main"), go("pull", false, { commit: four, known: three }), go("pull", false, { commit: one, known: null })],
  },
  {
    name: "ahead and behind", make: (r) => {
      r.put("a.txt").commit("one"); r.git("switch", "-qc", "side"); r.put("s.txt").commit("side"); r.git("switch", "-q", "main"); r.put("b.txt").commit("two"); r.git("merge", "-q", "--no-ff", "-m", "together", "side"); r.onHost("main", "HEAD~1"); r.put("c.txt").commit("three");
      r.git("switch", "-qc", "theirs", "refs/remotes/origin/main"); r.put("d.txt").commit("four"); r.onHost("main", "theirs"); r.git("switch", "-q", "main"); r.git("branch", "-qD", "theirs");
    },
    steps: () => [against("refs/remotes/origin/main", null, true), go("fresh", true), async (work) => work.commitOf("origin/main"), async (work) => work.commitOf("HEAD^2"), async (work) => work.commitOf("HEAD^2~1"), async (work) => work.commitOf("-x"), async (work) => work.commitOf("main..other")],
  },
  { name: "nothing in common", make: (r) => { r.put("a.txt").commit("one"); r.git("switch", "-q", "--orphan", "alone"); r.put("b.txt").commit("two"); }, steps: () => [against("main", "alone", true), against("main", "alone")] },
  {
    name: "repositories inside", make: (r) => {
      r.put("a.txt").commit("one"); const inner = new Repository(join(r.folder, "inner")); inner.put("x").commit("in"); new Repository(join(r.folder, "new/folder/repo")).put("y"); r.git("add", "inner"); r.git("commit", "-qm", "with inner"); inner.put("x", "changed\n");
      r.git("switch", "-qc", "other"); r.git("rm", "-q", "--cached", "inner"); r.move("inner", ".git/away"); r.put("inner", "a file\n").git("add", "inner"); r.git("commit", "-qm", "file"); r.remove("inner"); r.git("checkout", "-q", "main"); r.remove("inner"); r.move(".git/away", "inner");
    },
    steps: () => [go("other"), against("HEAD~1", "HEAD"), against("HEAD"), go("beside", true)],
  },
  { name: "messages and names", make: (r) => { r.put("a.txt").commit("  one  \nstill the subject\n\nbody"); r.put("a.txt", "2\n").git("-c", "i18n.commitEncoding=ISO-8859-1", "commit", "-qam", "gr\u00fcn"); r.put("a.txt", "3\n"); }, steps: () => [(work) => work.commit({ message: "\n\n  Ein ähnlicher Fall  \n\n\n\n# kept  \nend\n\n", author: { name: "Zoë <x> Ö", email: "zoe@example.org" }, paths: ["a.txt"] })] },
  { name: "a list in a later form", make: (r) => { for (let at = 0; at < 30; at++) r.put(`folder/with/a/long/name/${at}.txt`); r.commit("one"); r.git("branch", "other"); r.git("update-index", "--index-version", "4"); r.put("folder/with/a/long/name/7.txt", "x\n").put("n.txt"); r.git("update-index", "--assume-unchanged", "folder/with/a/long/name/9.txt"); r.put("folder/with/a/long/name/9.txt", "hidden\n"); }, steps: () => [everything(["folder/with/a/long/name/7.txt", "n.txt"]), go("other")] },
  { name: "a file where a folder was", make: (r) => { r.put("x/a.txt").put("x/b.txt").put("y").commit("one"); r.remove("x", "y").put("x", "file\n").put("y/z.txt"); }, steps: () => [everything(["x/a.txt", "x/b.txt", "x", "y", "y/z.txt"]), against("HEAD~1", "HEAD")] },
  { name: "tags and short names", make: (r) => { r.put("a.txt").commit("one"); r.git("tag", "-a", "v1", "-m", "first"); r.put("a.txt", "2\n").commit("two"); r.git("tag", "light"); }, steps: () => [against("v1"), against("v1", "light"), async (work) => work.commitOf("v1"), async (work) => work.commitOf(((await work.commitOf("HEAD")) ?? "").slice(0, 8)), async (work) => work.commitOf("HEAD~5")] },
];

/** Versions of git differ in whether they say which name they could not take. */
const plainly = (message: string) => message.replace(/fatal: (cannot lock ref '[^']+': )?/, "");
const outcome = async (act: () => Promise<unknown>) => { try { return { value: await act() }; } catch (error) { return { code: (error as { code?: string }).code, message: plainly((error as Error).message) }; } };
/** The files of a folder and what git says about them. The times of commits differ, so hashes are left out. */
export async function lookOf(folder: string): Promise<unknown> {
  const files: Record<string, string> = {};
  const visit = (path: string) => { for (const name of readdirSync(join(folder, path))) { const at = join(path, name), stat = lstatSync(join(folder, at)); if (at === ".git") continue; if (stat.isDirectory()) { files[`${at}/`] = ""; visit(at); } else files[at] = stat.isSymbolicLink() ? `-> ${readlinkSync(join(folder, at))}` : `${stat.mode & 0o100 ? "x " : ""}${readFileSync(join(folder, at), "latin1")}`; } };
  visit(".");
  const git = (...args: string[]) => new Promise<string>((done) => {
    execFile("git", args, { cwd: folder, encoding: "utf8", env: { PATH: process.env.PATH, HOME: "/nonexistent", GIT_CONFIG_NOSYSTEM: "1", GIT_OPTIONAL_LOCKS: "0" }, maxBuffer: 1e9 }, (error, output, said) => done(error ? `failed: ${said}` : output));
  });
  const [head, status, list, refs, log, checked, moves] = await Promise.all([
    git("symbolic-ref", "-q", "HEAD"), git("status", "--porcelain=v1", "-uall", "--ignore-submodules=all", "--no-renames"), git("ls-files", "-s"), git("for-each-ref", "--format=%(refname) %(objecttype) %(tree)"),
    git("log", "--all", "--format=%T %an <%ae> %cn <%ce>%n%B"), git("fsck", "--strict", "--no-dangling", "--no-reflogs"), git("reflog", "--format=%gs"),
  ]);
  const sorted = (text: string) => text.split("\n").sort();
  return { files, head, status: sorted(status), list, refs, log: sorted(log), checked, moves: moves.replace(/[0-9a-f]{40}/g, "commit") };
}
/** Everything the case asks of one git, with how the folder looks after each step. */
export async function doneBy(work: GitWork, folder: string, { steps = () => [] }: GitCase, made: string[]): Promise<unknown[]> {
  const plain = (value: unknown) => (typeof value === "string" ? "a commit" : value);
  const reads = async () => {
    const [state, branches, status, log] = await Promise.all([
      outcome(() => work.state()), outcome(() => work.branches()), outcome(async () => (await work.status()).toSorted((a, b) => (a.path < b.path ? -1 : 1))),
      outcome(async () => (await work.log(20)).map(({ id, at, ...rest }) => ({ ...rest, ...(rest.author === "Some Body" ? { at, id } : {}) }))),
    ]);
    return { state, branches, status, log };
  };
  const found: unknown[] = [{ ...(await reads()), look: await lookOf(folder) }];
  for (const step of steps(made)) {
    const its = await outcome(() => step(work));
    found.push({ its: "value" in its ? { value: plain(its.value) } : its, ...(await reads()), look: await lookOf(folder) });
  }
  return found;
}

/** Commits whose files would lie outside the folder, or in what git keeps, on one disk or another. Each is on a branch of its own. */
export function hostileBranches(repository: Repository): string[] {
  const git = (input: string | Uint8Array, ...args: string[]) => execFileSync("git", args, { cwd: repository.folder, input, encoding: "utf8" }).trim();
  const entry = (mode: string, name: string, oid: string) => Buffer.concat([Buffer.from(`${mode} ${name}\0`), Buffer.from(oid, "hex")]);
  const tree = (...entries: Buffer[]) => git(Buffer.concat(entries), "hash-object", "-t", "tree", "-w", "--stdin", "--literally");
  const text = git("[core]\n\tfsmonitor = touch /tmp/hit\n", "hash-object", "-w", "--stdin");
  const away = git("/tmp", "hash-object", "-w", "--stdin");
  const inner = (name: string) => tree(entry("100644", name, text));
  const trees = [
    tree(entry("100644", "../x", text)), tree(entry("40000", "..", inner("x"))), ...[".git", ".GIT", "git~1", ".g\u200cit", ".git ", ".git.", ".git::$INDEX_ALLOCATION"].map((name) => tree(entry("40000", name, inner("config")))),
    tree(entry("40000", "sub", tree(entry("40000", ".git", inner("config"))))), tree(entry("120000", "a", away), entry("40000", "a", inner("b"))), tree(entry("100644", "a\\..\\b", text)), tree(entry("100644", ".", text)), tree(entry("100644", "", text)),
  ];
  return trees.map((each, at) => { const name = `hostile-${at}`; repository.git("update-ref", `refs/heads/${name}`, repository.git("commit-tree", "-m", name, each)); return name; });
}

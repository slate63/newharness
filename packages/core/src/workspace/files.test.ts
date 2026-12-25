/**
 * Works on real files throughout.
 * @module-tag slow
 */
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { chmodSync, closeSync, existsSync, fstatSync, lstatSync, mkdirSync, mkdtempSync, openSync, readdirSync, readFileSync, readlinkSync, realpathSync, rmSync, statSync, symlinkSync, truncateSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { UserError } from "../errors.ts";
import type { UserSpace } from "../users/space.ts";
import { FileError, type FilesCaller, type FilesOptions, isTemporary, type MadeFolder, openFiles, refusalFor, type WorkspaceFiles } from "./files.ts";
import { sandboxSource } from "./engines/sandbox.ts";
import { LocalWorkspace } from "./local.ts";
import { searchInWorker } from "./search.ts";
import { WorkspaceManager, type WorkspaceServices } from "./manager.ts";

/** What the disk refuses while a test says so. */
const disk = vi.hoisted(() => ({ rename: "", flush: "", meanwhile: () => {} }));
vi.mock("node:fs", async (original) => {
  const fs = await original<typeof import("node:fs")>();
  const refuse = (code: string) => Object.assign(new Error(code), { code });
  return {
    ...fs,
    renameSync: (from: string, to: string) => { disk.meanwhile(); if (disk.rename) throw refuse(disk.rename); fs.renameSync(from, to); },
    fsync: (descriptor: number, done: (error: Error | null) => void) => { if (disk.flush) done(refuse(disk.flush)); else fs.fsync(descriptor, done); },
  };
});

let base: string;
let root: string;
const at = (path: string) => join(root, path);
const put = (path: string, text = path) => { mkdirSync(join(at(path), ".."), { recursive: true }); writeFileSync(at(path), text); };
const text = (path: string) => readFileSync(at(path), "utf8");
const bytes = (value: string) => Buffer.from(value);
const sha = (value: string) => createHash("sha256").update(value).digest("hex");
const open = (caller: FilesCaller = "model", options: Partial<FilesOptions> = {}) => openFiles(root, { caller, ...options });
const codeOf = async (work: Promise<unknown>) => work.then(() => "done", (error: unknown) => { expect(error).toBeInstanceOf(FileError); expect(error).toBeInstanceOf(UserError); return (error as FileError).fileCode as string; });
/** Everything below the root, with kinds, rights and contents. */
const fileAsIs = (path: string) => {
  const descriptor = openSync(path, "r");
  try { return `${(fstatSync(descriptor).mode & 0o777).toString(8)} ${readFileSync(descriptor, "utf8")}`; } finally { closeSync(descriptor); }
};
const picture = (folder = root): string[] => readdirSync(folder, { withFileTypes: true }).sort((a, b) => (a.name < b.name ? -1 : 1)).flatMap((entry) => {
  const path = join(folder, entry.name);
  if (entry.isDirectory()) return [`${path} ${(lstatSync(path).mode & 0o777).toString(8)}`, ...picture(path)];
  return [`${path} ${entry.isSymbolicLink() ? readlinkSync(path) : entry.isFile() ? fileAsIs(path) : "other"}`];
});
/** Every function, each on the path it is given. */
const everyFunction = (files: WorkspaceFiles, path: string): [string, () => Promise<unknown>][] => [
  ["stat", () => files.stat(path)], ["list", () => files.list(path)], ["below", () => files.below(path, () => undefined)], ["readBytes", () => files.readBytes(path, 100)], ["readPart", () => files.readPart(path, 0, 1)], ["hash", () => files.hash(path)],
  ["writeBytes", () => files.writeBytes(path, bytes("x"))], ["makeFolder", () => files.makeFolder(path)], ["remove", () => files.remove(path, { everything: true })],
  ["move from", () => files.move(path, "free")], ["move to", () => files.move("a.txt", path)], ["link", () => files.link(path, "a.txt")], ["readLink", () => files.readLink(path)], ["setExecutable", () => files.setExecutable(path, true)],
];

beforeEach(() => {
  base = realpathSync(mkdtempSync(join(tmpdir(), "nh-files-")));
  root = join(base, "ws");
  mkdirSync(root);
});
afterEach(() => { disk.rename = disk.flush = ""; disk.meanwhile = () => {}; rmSync(base, { recursive: true, force: true }); });

describe("writing a file", () => {
  it("makes the folders above it and says whether the file is new, and its hash", async () => {
    expect(await open().writeBytes("a/b/c.txt", bytes("one"))).toEqual({ created: true, hash: sha("one") });
    expect(await open().writeBytes("a/b/c.txt", bytes("two"))).toEqual({ created: false, hash: sha("two") });
    expect(text("a/b/c.txt")).toBe("two");
    expect(readdirSync(at("a/b"))).toEqual(["c.txt"]);
  });
  it.each(["rename", "flush"] as const)("that fails at the %s leaves the old file and nothing else", async (step) => {
    put("a.txt", "old");
    const before = picture();
    disk[step] = "ENOSPC";
    await expect(open().writeBytes("a.txt", bytes("new"))).rejects.toMatchObject({ fileCode: "ENOSPC", message: "There is no room left. Nothing was changed." });
    expect(await codeOf(open().writeBytes("new/folder/b.txt", bytes("new")))).toBe("ENOSPC");
    expect(picture()).toEqual(before);
  });
  it.each([["EROFS", "EROFS"], ["EACCES", "EACCES"], ["EPERM", "EACCES"]])("names the folder's rights when the disk answers %s", async (answer, fileCode) => {
    put("a.txt", "old");
    disk.rename = answer;
    await expect(open().writeBytes("a.txt", bytes("new"))).rejects.toMatchObject({ fileCode, message: "The server may not write here. Check the folder's rights." });
    expect([text("a.txt"), readdirSync(root)]).toEqual(["old", ["a.txt"]]);
  });
  it("says why it failed, also when its new folder is gone by then", async () => {
    disk.rename = "ENOSPC";
    disk.meanwhile = () => rmSync(at("new"), { recursive: true });
    expect(await codeOf(open().writeBytes("new/folder/b.txt", bytes("x")))).toBe("ENOSPC");
  });
  it("replaces only the content that was named", async () => {
    put("a.txt", "one");
    const files = open();
    expect(await files.writeBytes("a.txt", bytes("two"), { base: sha("one") })).toMatchObject({ created: false });
    const before = picture();
    expect(await codeOf(files.writeBytes("a.txt", bytes("three"), { base: sha("one") }))).toBe("ECHANGED");
    expect(await codeOf(files.writeBytes("a.txt", bytes("three"), { base: null }))).toBe("ECHANGED");
    expect(await codeOf(files.writeBytes("gone/b.txt", bytes("three"), { base: sha("one") }))).toBe("ECHANGED");
    expect(picture()).toEqual(before);
    expect(await files.writeBytes("new.txt", bytes("x"), { base: null })).toMatchObject({ created: true });
  });
  it("lets one of two writes on the same content win", async () => {
    put("a.txt", "one");
    const results = await Promise.all(["two", "three"].map((value) => codeOf(open().writeBytes("a.txt", bytes(value), { base: sha("one") }))));
    expect(results.sort()).toEqual(["ECHANGED", "done"]);
  });
  it("goes one after the other through two objects of the same folder", async () => {
    put("a.txt", "start");
    const both = [open(), openFiles(`${root}/`, { caller: "person" })];
    // Each builds on what was asked for before it, and every third on something that never was.
    let last = "start";
    const asked = Array.from({ length: 100 }, (_, index) => {
      const right = index % 3 !== 2;
      const work = codeOf((both[index % 2] as WorkspaceFiles).writeBytes("a.txt", bytes(`v${index}`), { base: sha(right ? last : "never") }));
      if (right) last = `v${index}`;
      return { right, work };
    });
    for (const { right, work } of asked) expect(await work).toBe(right ? "done" : "ECHANGED");
    expect(text("a.txt")).toBe(last);
  });
  it("keeps the rights of a file, and gives a new one 0644", async () => {
    for (const [name, mode] of [["run.sh", 0o755], ["private", 0o640]] as const) { put(name); chmodSync(at(name), mode); await open().writeBytes(name, bytes("x")); expect(statSync(at(name)).mode & 0o777).toBe(mode); }
    await open().writeBytes("new", bytes("x"));
    expect(statSync(at("new")).mode & 0o777).toBe(0o644);
    await open().writeBytes("new", bytes("y"), { executable: true });
    expect(statSync(at("new")).mode & 0o777).toBe(0o755);
    await open().writeBytes("run.sh", bytes("y"), { executable: false });
    expect(statSync(at("run.sh")).mode & 0o777).toBe(0o644);
    // One that is put back gets the rights it had, whatever stands there now.
    for (const name of ["run.sh", "back"]) { await open().writeBytes(name, bytes("z"), { mode: 0o100600 }); expect((await open().stat(name))?.mode).toBe(0o600); }
  });
  it("does not replace a link, a folder or a pipe", async () => {
    put("a.txt");
    symlinkSync("a.txt", at("link"));
    mkdirSync(at("folder"));
    execFileSync("mkfifo", [at("pipe")]);
    const before = picture();
    for (const [path, code] of [["link", "EINVAL"], ["folder", "EISDIR"], ["pipe", "EINVAL"], ["", "EISDIR"]] as const) {
      expect(await codeOf(open().writeBytes(path, bytes("x"))), path).toBe(code);
      expect(await codeOf(open().readBytes(path, 100)), path).toBe(code);
      expect(await open().hash(path)).toBe(null);
    }
    expect(picture()).toEqual(before);
  });
  it("writes a file in place when it is mounted by name, and puts it back when that fails", async () => {
    put("a.txt", "a longer text");
    const { ino } = statSync(at("a.txt"));
    const files = open("model", { inPlace: (path) => path === "a.txt" });
    expect(await files.writeBytes("a.txt", bytes("short"), { base: sha("a longer text") })).toEqual({ created: false, hash: sha("short") });
    expect([text("a.txt"), statSync(at("a.txt")).ino]).toEqual(["short", ino]);
    expect(await codeOf(files.writeBytes("a.txt", bytes("x"), { base: sha("other") }))).toBe("ECHANGED");
    disk.flush = "ENOSPC";
    expect(await codeOf(files.writeBytes("a.txt", bytes("longer than before")))).toBe("ENOSPC");
    expect(text("a.txt")).toBe("short");
    disk.flush = "";
    const breaks = (async function* () { yield bytes("half of it"); throw new FileError("EFBIG", "Too much."); })();
    expect(await codeOf(files.writeBytes("a.txt", breaks))).toBe("EFBIG");
    expect(text("a.txt")).toBe("short");
    const parts = (async function* () { yield bytes("in "); yield bytes(""); yield bytes("parts"); })();
    expect(await files.writeBytes("a.txt", parts)).toEqual({ created: false, hash: sha("in parts") });
    expect(text("a.txt")).toBe("in parts");
    disk.flush = "";
    truncateSync(at("a.txt"), 101 * 1024 * 1024);
    expect(await codeOf(files.writeBytes("a.txt", bytes("x")))).toBe("EFBIG");
    expect(statSync(at("a.txt")).size).toBe(101 * 1024 * 1024);
    // One that is not there yet cannot be mounted.
    rmSync(at("a.txt"));
    expect(await files.writeBytes("a.txt", bytes("new"))).toMatchObject({ created: true });
  });
});

describe("reading", () => {
  it("gives a file whole, in parts, and by its hash", async () => {
    put("a.txt", "0123456789");
    const files = open();
    expect((await files.readBytes("a.txt", 10)).toString()).toBe("0123456789");
    expect(await codeOf(files.readBytes("a.txt", 9))).toBe("EFBIG");
    expect((await files.readPart("a.txt", 3, 4)).toString()).toBe("3456");
    expect((await files.readPart("a.txt", 8, 100)).toString()).toBe("89");
    expect((await files.readPart("a.txt", 50, 1)).length).toBe(0);
    expect(await codeOf(files.readPart("a.txt", -1, 1))).toBe("EINVAL");
    expect([await files.hash("a.txt"), await files.hash("none"), await files.hash("no/ne")]).toEqual([sha("0123456789"), null, null]);
  });
  it("says what is there, and what a link is but not what it leads to", async () => {
    put("folder/a.txt", "abc");
    chmodSync(at("folder/a.txt"), 0o755);
    symlinkSync("/etc", at("link"));
    const files = open();
    expect(await files.stat("folder/a.txt")).toMatchObject({ kind: "file", bytes: 3, executable: true, inode: statSync(at("folder/a.txt")).ino });
    expect(await files.stat("link")).toMatchObject({ kind: "link" });
    expect(await files.stat("")).toMatchObject({ kind: "folder" });
    expect([await files.stat("none"), await files.stat("no/ne")]).toEqual([undefined, undefined]);
    expect((await files.list("")).map(({ name, kind }) => [name, kind])).toEqual([["folder", "folder"], ["link", "link"]]);
    expect(await files.readLink("link")).toBe("/etc");
    expect(await codeOf(files.list("none"))).toBe("ENOENT");
    expect(await codeOf(files.list("folder/a.txt"))).toBe("ENOTDIR");
    expect(await codeOf(files.readLink("folder"))).toBe("EINVAL");
  });
  it("gives a path as the disk has it", async () => {
    put("Folder/a.txt");
    // Where a disk takes another case for the same name, it gives the one it has.
    const same = existsSync(at("folder"));
    for (const [path, written] of [["Folder/a.txt", "Folder/a.txt"], ["Folder/new/b", "Folder/new/b"], ["", ""], ["folder/A.txt", same ? "Folder/a.txt" : "folder/A.txt"]] as const) expect(await open().written(path)).toBe(written);
  });
  it("passes over files by their names in a search, and counts them", async () => {
    for (const path of ["a.txt", ".env", "deep/.ENV"]) put(path, "needle");
    const search = (more: object) => searchInWorker({ mode: "content", pattern: "needle", limit: 50, root, folder: "", ...more }, new AbortController().signal);
    expect(await search({ leftOut: "^\\.env$" })).toEqual({ hits: ["a.txt:1:needle"], more: false, cut: "", leftOut: 2 });
    expect((await search({ folder: ".env", file: true, leftOut: "^\\.env$" })).hits).toEqual([".env:1:needle"]);
  });
});

describe("folders, moving and removing", () => {
  it("never replaces anything by a move", async () => {
    for (const path of ["a.txt", "b.txt", "one/x", "two/y"]) put(path);
    mkdirSync(at("empty"));
    symlinkSync("nowhere", at("link"));
    const before = picture();
    for (const [from, to] of [["a.txt", "b.txt"], ["a.txt", "a.txt"], ["one", "two"], ["one", "empty"], ["a.txt", "link"], ["one", "a.txt"]] as const) expect(await codeOf(open().move(from, to)), `${from} ${to}`).toBe("EEXIST");
    expect(await codeOf(open().move("one", "one/below"))).toBe("EINVAL");
    expect(await codeOf(open().move("none", "c.txt"))).toBe("ENOENT");
    expect(await codeOf(open().move("a.txt", "no/folder.txt"))).toBe("ENOENT");
    expect(picture()).toEqual(before);
    await open().move("one", "two/one");
    await open().move("link", "two/link");
    expect([text("two/one/x"), readlinkSync(at("two/link")), existsSync(at("one"))]).toEqual(["one/x", "nowhere", false]);
  });
  it("removes a full folder only with everything in it, and a link without what it leads to", async () => {
    for (const path of ["full/deep/a.txt", "kept/b.txt"]) put(path);
    mkdirSync(at("empty"));
    symlinkSync("../kept", at("full/link"));
    expect(await codeOf(open().remove("full"))).toBe("ENOTEMPTY");
    expect(text("full/deep/a.txt")).toBe("full/deep/a.txt");
    await open().remove("empty");
    await open().remove("full", { everything: true });
    expect(readdirSync(root)).toEqual(["kept"]);
    symlinkSync("kept", at("link"));
    await open().remove("link", { everything: true });
    expect([existsSync(at("link")), text("kept/b.txt")]).toEqual([false, "kept/b.txt"]);
    expect(await codeOf(open().remove("none"))).toBe("ENOENT");
    expect(await codeOf(open().remove("", { everything: true }))).toBe("EINVAL");
  });
  it("removes and moves no folder with a repository in it", async () => {
    for (const path of ["app/a.txt", "app/lib/.git/HEAD"]) put(path);
    const before = picture();
    for (const caller of ["model", "person", "undo", "copy"] as const) {
      await expect(open(caller).remove("app", { everything: true })).rejects.toMatchObject({ fileCode: "EACCES", message: "app/lib/.git is protected and cannot be changed." });
      expect(await codeOf(open(caller).move("app", "other"))).toBe("EACCES");
    }
    expect(picture()).toEqual(before);
    await open("unpack").remove("app", { everything: true });
    expect(existsSync(at("app"))).toBe(false);
  });
  it("tells of everything below a folder, and which names lead nowhere", async () => {
    for (const path of ["f/a.txt", "f/deep/b.txt", "f/.nh-0123456789ab.tmp", "f/.nh-ba9876543210.tmp/c.txt"]) put(path);
    mkdirSync(at("outside"));
    put("outside/x");
    symlinkSync("../outside", at("f/link"));
    const found: string[] = [];
    await open().below("f", ({ path, kind, named }) => { found.push(`${kind} ${path}${named ? "" : " unnamed"}`); });
    expect(found.sort()).toEqual(["file f/.nh-ba9876543210.tmp/c.txt unnamed", "file f/a.txt", "file f/deep/b.txt", "folder f/.nh-ba9876543210.tmp unnamed", "folder f/deep", "link f/link"]);
    expect(await codeOf(open().below("f/a.txt", () => undefined))).toBe("ENOTDIR");
  });
  it("removes only what is expected, and nothing at all when something else is there", async () => {
    for (const path of ["f/a.txt", "f/deep/b.txt", "f/.nh-0123456789ab.tmp"]) put(path);
    const before = picture();
    for (const other of ["f/deep/b.txt", "f/deep", "f"]) await expect(open().remove("f", { everything: true, expected: (path) => path !== other })).rejects.toMatchObject({ fileCode: "ECHANGED", message: `${other} has changed since. Nothing was changed.` });
    expect(await codeOf(open().remove("f/a.txt", { expected: () => false }))).toBe("ECHANGED");
    expect(picture()).toEqual(before);
    const asked = new Map<string, number>();
    // A file that turns into another one while the folder is being removed stays.
    expect(await codeOf(open().remove("f", { everything: true, expected: (path) => { asked.set(path, (asked.get(path) ?? 0) + 1); return path !== "f/deep/b.txt" || asked.get(path) === 1; } }))).toBe("ECHANGED");
    expect(text("f/deep/b.txt")).toBe("f/deep/b.txt");
    await open().remove("f", { everything: true, expected: () => true });
    expect(existsSync(at("f"))).toBe(false);
  });
  it("moves no folder to a place where a name in it would act later", async () => {
    put("new/hooks/post-commit");
    expect(await codeOf(open("git").move("new", ".git"))).toBe("EACCES");
    expect(await codeOf(open("clone").move("new", ".git"))).toBe("EACCES");
    expect(existsSync(at(".git"))).toBe(false);
  });
  it("makes folders, links and the right to run", async () => {
    const files = open();
    const made: MadeFolder[] = []; await files.makeFolder("a/b", made); const stats = [await files.stat("a"), await files.stat("a/b")];
    expect(made).toEqual([{ path: "a", inode: stats[0]?.inode, bornMs: stats[0]?.bornMs }, { path: "a/b", inode: stats[1]?.inode, bornMs: stats[1]?.bornMs }]);
    await files.makeFolder("a/b", made); expect(made).toHaveLength(2);
    await files.makeFolder("");
    await files.link("a/link", "../x");
    expect(readlinkSync(at("a/link"))).toBe("../x");
    expect(await codeOf(files.link("a/link", "y"))).toBe("EEXIST");
    for (const target of ["", "a\0b", "a".repeat(1001)]) expect(await codeOf(files.link("other", target))).toBe("EINVAL");
    put("run.sh");
    await files.setExecutable("run.sh", true);
    expect(statSync(at("run.sh")).mode & 0o777).toBe(0o755);
    await files.setExecutable("run.sh", false);
    expect(statSync(at("run.sh")).mode & 0o777).toBe(0o644);
    expect(await codeOf(files.makeFolder("run.sh"))).toBe("ENOTDIR");
  });
});

describe("a path", () => {
  it("with a link in the middle is refused by every function", async () => {
    writeFileSync(join(base, "secret"), "secret");
    mkdirSync(join(base, "folder"));
    put("a.txt");
    put("file");
    symlinkSync("..", at("up"));
    const before = [picture(), readdirSync(base)];
    for (const path of ["up/secret", "up/folder", "up/new", "up/folder/new", "file/x"]) for (const [name, work] of everyFunction(open("unpack"), path)) expect(await codeOf(work()), `${name} ${path}`).toBe("ENOTDIR");
    expect([picture(), readdirSync(base)]).toEqual(before);
  });
  it("is looked at as text first, by every function and every caller", async () => {
    put("a.txt");
    put(".git/config");
    const before = picture();
    for (const path of ["a/../.git/config", "./.git/config", "a//b", "a/", "/a", "..", ".", "a\0b", "a".repeat(1001), ".nh-0123456789ab.tmp", ".nh-0123456789ab.tmp/x", "a/.nh-0123456789ab.tmp"]) {
      for (const [name, work] of everyFunction(open("unpack"), path)) expect(await codeOf(work()), `${name} ${path}`).toBe("EINVAL");
      for (const caller of ["model", "person", "clone", "git", "unpack", "undo", "runner", "copy"] as const) expect(refusalFor(path, caller), path).toMatch(/cannot be used as a path here\.$/);
    }
    expect(refusalFor("a//b", "person")).toBe("a//b cannot be used as a path here.");
    expect(refusalFor("", "model")).toBe(undefined);
    expect(picture()).toEqual(before);
  });
  it("of a temporary file is shown nowhere, and does not keep its folder", async () => {
    put("a/.nh-0123456789ab.tmp");
    put("a/.nh-notes.tmp");
    expect((await open().list("a")).map((entry) => entry.name)).toEqual([".nh-notes.tmp"]);
    expect([isTemporary(".nh-0123456789ab.tmp"), isTemporary(".nh-0123456789AB.tmp"), isTemporary("x.nh-0123456789ab.tmp")]).toEqual([true, false, false]);
    await open().remove("a/.nh-notes.tmp");
    await open().remove("a");
    expect(readdirSync(root)).toEqual([]);
  });
});

describe("what may be changed depends on who asks", () => {
  const paths = [".git/config", ".git/hooks/x", "x/.git/y", ".GIT/config", ".git./config", "git~1/config", ".g\u200cit/config", ".git/commondir", ".envrc", ".agents/a"];
  const git = paths.slice(0, 8);
  const lasting = git.filter((path) => path !== "x/.git/y");
  const refused: Record<FilesCaller, string[]> = {
    model: paths, copy: paths, person: git, undo: git, unpack: [],
    runner: [...lasting, ".envrc", ".agents/a"], git: lasting, clone: [".git/hooks/x", ".git/commondir"],
  };
  it.each(Object.keys(refused) as FilesCaller[])("%s", async (caller) => {
    for (const path of paths) {
      const no = refused[caller].includes(path);
      expect(refusalFor(path, caller), path).toBe(no ? `${path} is protected and cannot be changed.` : undefined);
      for (const make of [(files: WorkspaceFiles) => files.writeBytes(path, bytes("x")), (files: WorkspaceFiles) => files.remove(path)]) expect(await codeOf(make(open(caller))), path).toBe(no ? "EACCES" : "done");
    }
  });
  it.each(["config.worktree", "info/exclude", "gitdir", "modules/a/config", "worktrees/a", "objects/info/alternates", "CONFIG", "Hooks/x"])("a repository's %s is closed to git, clone and runner, at any depth", (name) => {
    for (const caller of ["git", "clone", "runner"] as const) for (const folder of [".git", "sub/.git"]) expect(refusalFor(`${folder}/${name}`, caller) === undefined, `${caller} ${folder}`).toBe(caller === "clone" && name === "CONFIG");
    expect(refusalFor(".git/objects/info/packs", "git")).toBe(undefined);
  });
  it("a file or link in place of a repository's folder, which would lead git elsewhere, is refused", async () => {
    put("elsewhere", "gitdir: ../other");
    for (const caller of ["git", "clone", "runner"] as const) {
      expect(await codeOf(open(caller).writeBytes(".git", bytes("gitdir: x")))).toBe("EACCES");
      expect(await codeOf(open(caller).link("sub/.git", "x"))).toBe("EACCES");
      expect(await codeOf(open(caller).move("elsewhere", ".git"))).toBe("EACCES");
    }
    await open("git").makeFolder(".git/refs");
    // The same for the folders on the way to a lasting name, also when they come with a folder that is moved.
    mkdirSync(at("new"));
    symlinkSync("../../elsewhere", at("new/info"));
    for (const caller of ["git", "clone", "runner"] as const) {
      for (const path of [".git/objects", ".git/objects/info", "sub/.GIT/Objects/info"]) expect(await codeOf(open(caller).link(path, "x")), path).toBe("EACCES");
      expect(await codeOf(open(caller).move("new", ".git/objects"))).toBe("EACCES");
    }
  });
  it("a repository inside a protected folder does not open that folder to a runner", () => {
    for (const path of [".agents/.git/HEAD", ".vscode/x/.git/HEAD"]) expect(refusalFor(path, "runner")).toBe(`${path} is protected and cannot be changed.`);
    expect(refusalFor("x/.git/HEAD", "runner")).toBe(undefined);
  });
  it("a root that is read only, and a file outside a helper's limits, stay as they are", async () => {
    for (const path of ["a.txt", "mine/b.txt", "mine/c.txt"]) put(path);
    const before = picture();
    expect(await codeOf(open("unpack", { writable: false }).writeBytes("a.txt", bytes("x")))).toBe("EROFS");
    const helper = open("model", { mayWrite: (path) => path === "mine" || path === "mine/b.txt" });
    expect(await codeOf(helper.writeBytes("a.txt", bytes("x")))).toBe("EACCES");
    expect(await codeOf(helper.move("mine/b.txt", "b.txt"))).toBe("EACCES");
    expect(await codeOf(helper.remove("mine", { everything: true }))).toBe("EACCES");
    expect(picture()).toEqual(before);
    await helper.writeBytes("mine/b.txt", bytes("x"));
  });
  it("while a command runs, a person and an undo leave the protected files alone", async () => {
    for (const path of [".envrc", "a.txt", ".vscode/tasks.json"]) put(path);
    let running = true;
    for (const caller of ["person", "undo"] as const) {
      const files = open(caller, { commandRuns: () => running });
      running = true;
      for (const work of [() => files.writeBytes(".envrc", bytes("x")), () => files.remove(".envrc"), () => files.move(".envrc", "b"), () => files.move("a.txt", ".npmrc"), () => files.remove(".vscode", { everything: true })]) {
        await expect(work()).rejects.toMatchObject({ fileCode: "EBUSY", message: "A command is still running here. Stop it first." });
      }
      await files.writeBytes("a.txt", bytes("x"));
      running = false;
      await files.writeBytes(".envrc", bytes(caller));
      expect(text(".envrc")).toBe(caller);
    }
  });
});

describe("the files of a workspace", () => {
  const space = { id: "ada", db: { get: () => ({ body: JSON.stringify({ kind: "scratch" }) }) } } as unknown as UserSpace;
  const manager = () => new WorkspaceManager({ root: base } as WorkspaceServices);
  beforeEach(() => { root = join(base, "ada", "w1"); mkdirSync(root, { recursive: true }); });
  it("while they are put back, refuse a person and let the model wait", async () => {
    const workspaces = manager();
    const gate = Promise.withResolvers<void>();
    const restoring = workspaces.alone("w1", "putting files back", () => undefined, () => gate.promise);
    await expect(workspaces.filesFor(space, "w1", "person").writeBytes("a.txt", bytes("person"))).rejects.toMatchObject({ fileCode: "EBUSY", message: "This workspace is busy: putting files back." });
    let written = false;
    const waiting = workspaces.filesFor(space, "w1", "model").writeBytes("a.txt", bytes("model")).then(() => { written = true; });
    // The one that puts them back does not wait for itself.
    await workspaces.filesFor(space, "w1", "undo").writeBytes("b.txt", bytes("undo"));
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect([written, existsSync(at("a.txt")), text("b.txt")]).toEqual([false, false, "undo"]);
    gate.resolve();
    await Promise.all([restoring, waiting]);
    expect(text("a.txt")).toBe("model");
  });
  it("are replaced as a whole only when a change that has begun is done", async () => {
    const workspaces = manager();
    const files = workspaces.filesFor(space, "w1", "person");
    const writes = Array.from({ length: 20 }, (_, index) => files.writeBytes(`f${index}`, bytes("x")));
    await new Promise((resolve) => setImmediate(resolve));
    expect(await workspaces.alone("w1", "putting files back", () => undefined, async () => readdirSync(root).length)).toBe(20);
    await Promise.all(writes);
  });
  it("ask whether a command runs in that workspace", async () => {
    const workspaces = manager();
    const files = workspaces.filesFor(space, "w1", "person");
    expect(workspaces.commandRuns("w1")).toBe(false);
    await files.writeBytes(".envrc", bytes("x"));
    workspaces.commandRuns = (id) => id === "w1";
    expect(await codeOf(files.writeBytes(".envrc", bytes("y")))).toBe("EBUSY");
  });
});

describe("the file tools", () => {
  const workspace = () => new LocalWorkspace({ spillFolder: base, commands: sandboxSource(() => ({ available: false, reason: "test" })), roots: () => [{ inside: "/workspace", host: root, writable: true }] });
  it("leave the old file when a write fails, and say so in the paths the model knows", async () => {
    put("a.txt", "old");
    disk.rename = "ENOSPC";
    await expect(workspace().writeText("a.txt", "new")).rejects.toThrow("There is no room left. Nothing was changed.");
    disk.rename = "";
    expect([text("a.txt"), readdirSync(root)]).toEqual(["old", ["a.txt"]]);
    symlinkSync("a.txt", at("link"));
    await expect(workspace().writeText("link", "x")).rejects.toThrow("/workspace/link does not exist, or is a link, which is not followed.");
    await expect(workspace().writeText("a.txt/b", "x")).rejects.toThrow("/workspace/a.txt/b goes through something that is not a folder.");
  });
  it("refuse the disguises of a repository's name, and hide temporary files", async () => {
    for (const path of ["git~1/config", ".git./config", ".g\u200cit/config"]) expect(workspace().resolve(path)).toEqual({ path: `/workspace/${path}`, writable: false, refusal: `/workspace/${path} is protected and cannot be changed.` });
    put("a.txt", "needle");
    put(".nh-0123456789ab.tmp", "needle");
    put(".nh-ba9876543210.tmp/b.txt", "needle");
    expect(workspace().resolve(".nh-0123456789ab.tmp").writable).toBe(false);
    expect((await workspace().list("/workspace")).map((entry) => entry.name)).toEqual(["a.txt"]);
    expect((await workspace().search("names", "*", undefined, 50, new AbortController().signal)).hits).toEqual(["a.txt"]);
    expect((await workspace().search("content", "needle", undefined, 50, new AbortController().signal)).hits).toEqual(["a.txt:1:needle"]);
  });
});

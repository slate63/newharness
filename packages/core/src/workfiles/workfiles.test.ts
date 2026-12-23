import { execFileSync } from "node:child_process";
import { chmodSync, existsSync, globSync, lstatSync, mkdirSync, readdirSync, readFileSync, readlinkSync, rmSync, statSync, symlinkSync, truncateSync, utimesSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { createHarness } from "../../../../tests/fixtures/harness.ts";
import { UserError } from "../errors.ts";
import type { Feature } from "../feature.ts";
import type { Services } from "../server/services.ts";
import { snapshotsOf } from "../snapshots/service.ts";
import { FileError } from "../workspace/files.ts";
import { WorkspaceManager, type WorkspaceServices } from "../workspace/manager.ts";
import { workfilesFeature } from "./feature.ts";
import { type By, NotRemoved, workFiles } from "./workfiles.ts";

const by: By = { who: "person", conversationId: null };
const day = 86_400_000;
const changed = "This file has changed since. Undo would lose that.";
const stillRuns = "A command is still running here. Stop it first.";

async function setUp() {
  const harness = await createHarness();
  const { ada, spaces, dir, log } = harness;
  const root = join(dir, "workspaces");
  const workspaceManager = new WorkspaceManager({ root, changed: () => undefined, log: (line: string) => log.push(line), limitBytes: () => 1e12, sandbox: () => ({ available: false, reason: "test" }), commands: () => ({ engine: "none" }), secrets: { delete: () => undefined } } as unknown as WorkspaceServices);
  const disk = { full: false, asked: [] as number[], ensureRoom: async (_: string, bytes = 0) => { disk.asked.push(bytes); if (disk.full) throw new UserError("refused", "Your data takes too much."); return () => {}; } };
  const services = { spaces, workspaces: {}, workspaceManager, disk, accounts: { users: () => [{ id: "ada" }] }, config: { log: (line: string) => log.push(line) } } as unknown as Services;
  const feature: Feature = workfilesFeature.create(services);
  const work = workFiles(services);
  const { id } = await workspaceManager.createScratch(ada, "w");
  const folder = workspaceManager.folder(ada, id);
  const at = (path: string) => join(folder, path);
  const put = (path: string, text = path) => { mkdirSync(join(at(path), ".."), { recursive: true }); writeFileSync(at(path), text); };
  const text = (path: string) => readFileSync(at(path), "utf8");
  const rows = () => ada.db.all("SELECT * FROM kept_files ORDER BY at, path");
  const save = (path: string, content: string, base?: string | null) => work.save(ada, id, path, Buffer.from(content), { by, ...(base === undefined ? {} : { base }) });
  const remove = (path: string, everything = false, forGood = false) => work.remove(ada, id, path, { by, everything, forGood });
  const undo = (act: string | null) => work.undo(ada, id, act as string);
  /** Everything in the workspace, with kinds, the right to run and contents. */
  const picture = (inner = ""): string[] => readdirSync(at(inner), { withFileTypes: true }).sort((a, b) => (a.name < b.name ? -1 : 1)).flatMap((entry) => {
    const path = join(inner, entry.name);
    if (entry.isDirectory()) return [`${path}/`, ...picture(path)];
    return [entry.isSymbolicLink() ? `${path} -> ${readlinkSync(at(path))}` : entry.isFile() ? `${path}${lstatSync(at(path)).mode & 0o100 ? "*" : ""} ${lstatSync(at(path)).size < 1000 ? text(path) : "large"}` : `${path} other`];
  });
  const contents = () => globSync("snapshots/objects/*/*", { cwd: ada.folder }).map((path) => path.split("/").slice(-2).join("")).sort();
  const older = () => { for (const path of globSync("snapshots/objects/*/*", { cwd: ada.folder })) { const then = new Date(Date.now() - 7_200_000); utimesSync(join(ada.folder, path), then, then); } };
  return { ...harness, workspaceManager, disk, feature, work, id, at, put, text, rows, save, remove, undo, picture, contents, older, folder };
}

describe("a saved file", () => {
  it("comes back as it was, with the right to run, and the undo can be undone", async () => {
    const { save, put, at, text, undo, work, ada, id } = await setUp();
    put("run.sh", "first");
    chmodSync(at("run.sh"), 0o755);
    const { act, hash, bytes } = await save("/workspace/run.sh", "second");
    expect([text("run.sh"), bytes, await work.save(ada, id, "copy", Buffer.from("second"), { by }).then((saved) => saved.hash)]).toEqual(["second", 6, hash]);
    chmodSync(at("run.sh"), 0o644);
    await undo(act);
    expect([text("run.sh"), statSync(at("run.sh")).mode & 0o777]).toEqual(["first", 0o755]);
    const [last, first] = work.history(ada, id, "run.sh");
    expect(first).toMatchObject({ act, by: "person", what: "changed", undoable: true });
    await undo((last as { act: string }).act);
    expect(text("run.sh")).toBe("second");
  });
  it("that was new goes again, and its content is kept too", async () => {
    const { save, undo, at, text, work, ada, id } = await setUp();
    const { act } = await save("a/new.txt", "new", null);
    await undo(act);
    expect(existsSync(at("a/new.txt"))).toBe(false);
    await undo((work.history(ada, id, "/workspace/a/new.txt")[0] as { act: string }).act);
    expect(text("a/new.txt")).toBe("new");
  });
  it("is not put back over a later change", async () => {
    const { save, undo, put, text, rows } = await setUp();
    const { act } = await save("a.txt", "one");
    await save("a.txt", "two");
    await expect(undo(act)).rejects.toMatchObject({ fileCode: "ECHANGED", message: changed });
    const second = await save("b.txt", "one");
    put("b.txt", "by a command");
    await expect(undo(second.act)).rejects.toThrow(changed);
    expect([text("a.txt"), text("b.txt"), rows().length]).toEqual(["two", "by a command", 3]);
  });
  it("replaces only what was named, and stays when there is no room", async () => {
    const { save, text, disk, rows } = await setUp();
    const { hash } = await save("a.txt", "one");
    await save("a.txt", "two", hash);
    for (const base of [hash, null]) await expect(save("a.txt", "three", base)).rejects.toMatchObject({ fileCode: "ECHANGED" });
    disk.full = true;
    for (const path of ["a.txt", "new.txt"]) await expect(save(path, "three")).rejects.toMatchObject({ fileCode: "ENOSPC", message: "There is no room left. Nothing was changed." });
    expect([text("a.txt"), rows().length]).toEqual(["two", 2]);
  });
  it("keeps what it replaces also when the file changes in the middle", async () => {
    const { save, put, text, disk, undo } = await setUp();
    put("a.txt", "one");
    const real = disk.ensureRoom;
    // The second time room is asked for, the old content is kept and the new one is not written yet.
    let asked = 0;
    disk.ensureRoom = async (...given) => { if (++asked === 2) put("a.txt", "by a command"); return real(...given); };
    const { act } = await save("a.txt", "mine");
    expect(text("a.txt")).toBe("mine");
    await undo(act);
    expect(text("a.txt")).toBe("by a command");
  });
  it("does not replace what is too large to be kept, a folder or a link", async () => {
    const { save, put, at, picture } = await setUp();
    put("large");
    truncateSync(at("large"), 50 * 1024 * 1024 + 1);
    put("folder/a.txt");
    symlinkSync("folder/a.txt", at("link"));
    const before = picture();
    await expect(save("large", "x")).rejects.toThrow("Delete it first to replace it.");
    await expect(save("folder", "x")).rejects.toMatchObject({ fileCode: "EISDIR" });
    await expect(save("link", "x")).rejects.toMatchObject({ fileCode: "EINVAL" });
    expect(picture()).toEqual(before);
  });
  it("can come in parts", async () => {
    const { work, ada, id, text } = await setUp();
    await work.save(ada, id, "a.txt", (async function* () { yield Buffer.from("one "); yield Buffer.from("two"); })(), { by });
    expect(text("a.txt")).toBe("one two");
  });
  it("in parts is whole also when it has to be written a second time", async () => {
    const { work, ada, id, text, put, disk } = await setUp();
    put("a.txt", "one");
    const real = disk.ensureRoom;
    let asked = 0;
    disk.ensureRoom = async (...given) => { if (++asked === 2) put("a.txt", "by a command"); return real(...given); };
    await work.save(ada, id, "a.txt", (async function* () { yield Buffer.from("mi"); yield Buffer.from("ne"); })(), { by });
    expect([text("a.txt"), asked > 2]).toEqual(["mine", true]);
  });
});

describe("what a person may never change", () => {
  it("is the data of git, and everything outside the workspace", async () => {
    const { save, remove, work, ada, id, put, at, picture, rows } = await setUp();
    for (const path of [".git/config", "x/.git/y", "a.txt"]) put(path);
    symlinkSync("/etc", at("etc"));
    const before = picture();
    for (const path of [".git/config", "x/.git/y", ".GIT/config", "x/.git", "../a", "/etc/passwd", "etc/passwd", "/workspace/../a", ""]) {
      const words = /\.git/i.test(path) ? "Git keeps its own data here. It cannot be changed by hand." : /./;
      for (const change of [() => save(path, "x"), () => remove(path, true), () => work.move(ada, id, path, "free", by), () => work.move(ada, id, "a.txt", path, by)]) {
        const error = await change().then(() => undefined, (failed: unknown) => failed as FileError);
        expect(error, path).toBeInstanceOf(FileError);
        expect(error?.message, path).toMatch(words);
      }
    }
    for (const path of [".git/new", "../new", "etc/new"]) await expect(work.makeFolder(ada, id, path)).rejects.toBeInstanceOf(FileError);
    expect([picture(), rows()]).toEqual([before, []]);
  });
  it("is a folder with a repository in it, which is said by its name before anything is asked", async () => {
    const { remove, work, ada, id, put, picture, rows } = await setUp();
    for (const path of ["app/a.txt", "app/vendor/lib/.git/HEAD", "app/vendor/lib/b.txt"]) put(path);
    const before = picture();
    const words = "There is a Git repository in app/vendor/lib. Git keeps its own data there, so this folder cannot be deleted or moved here.";
    for (const change of [() => remove("app"), () => remove("app", true), () => work.move(ada, id, "app", "other", by), () => work.check(ada, id, "app"), () => work.keepBefore(ada, id, "app", by)]) await expect(change()).rejects.toMatchObject({ fileCode: "EACCES", message: words });
    expect([picture(), rows()]).toEqual([before, []]);
  });
  it("are files that act later while a command runs", async () => {
    const { save, remove, work, ada, id, put, undo, workspaceManager, picture, rows } = await setUp();
    const { act } = await save(".envrc", "one");
    put(".vscode/tasks.json");
    const folder = await remove(".vscode", true);
    put("a.txt");
    put(".vscode/tasks.json");
    const before = [picture(), rows()];
    workspaceManager.commandRuns = (workspaceId) => workspaceId === id;
    for (const change of [() => save(".envrc", "x"), () => work.move(ada, id, ".envrc", "b", by), () => work.move(ada, id, "a.txt", ".npmrc", by), () => remove(".envrc"), () => remove(".vscode"), () => undo(act), () => undo(folder.act), () => work.check(ada, id, ".envrc")]) {
      await expect(change()).rejects.toMatchObject({ fileCode: "EBUSY", message: stillRuns });
    }
    expect([picture(), rows()]).toEqual(before);
    await save("a.txt", "x");
  });
  it("is anything while the files are replaced as a whole", async () => {
    const { save, remove, undo, work, ada, id, workspaceManager, put, picture, rows } = await setUp();
    const { act } = await save("a.txt", "one");
    put("b.txt");
    const before = [picture(), rows()];
    await workspaceManager.alone(id, "switching branch", () => undefined, async () => {
      for (const change of [() => save("a.txt", "x"), () => remove("b.txt"), () => work.move(ada, id, "b.txt", "c.txt", by), () => undo(act), () => work.makeFolder(ada, id, "new")]) await expect(change()).rejects.toMatchObject({ fileCode: "EBUSY", message: "This workspace is busy: switching branch." });
    });
    expect([picture(), rows()]).toEqual(before);
  });
  it("is another person's, of whom they learn nothing", async () => {
    const { work, spaces, id, save, text } = await setUp();
    const { act } = await save("a.txt", "Ada's");
    const bob = spaces.get("bob");
    for (const attack of [
      async () => work.save(bob, id, "a.txt", Buffer.from("x"), { by }), async () => work.move(bob, id, "a.txt", "b", by), async () => work.remove(bob, id, "a.txt", { by }), async () => work.makeFolder(bob, id, "x"),
      async () => work.undo(bob, id, act), async () => work.history(bob, id, "a.txt"), async () => work.byPerson(bob, id, ""), async () => work.keepBefore(bob, id, "a.txt", by), async () => work.check(bob, id, "a.txt"),
    ]) await expect(attack()).rejects.toMatchObject({ code: "not-found", message: "That workspace no longer exists." });
    expect(text("a.txt")).toBe("Ada's");
  });
});

describe("a removed folder", () => {
  it("comes back whole with one undo, with its empty folders, links and rights", async () => {
    const { remove, undo, put, at, picture, work, ada, id } = await setUp();
    for (const path of ["f/a.txt", "f/deep/b.txt", "f/deep/run.sh", "other"]) put(path);
    chmodSync(at("f/deep/run.sh"), 0o755);
    mkdirSync(at("f/empty/inner"), { recursive: true });
    symlinkSync("../other", at("f/link"));
    const before = picture();
    await expect(remove("f")).rejects.toMatchObject({ reason: "holds-files", files: 4 });
    expect(picture()).toEqual(before);
    const { act } = await remove("f", true);
    expect(picture()).toEqual(["other other"]);
    await undo(act);
    expect(picture()).toEqual(before);
    await expect(undo(act)).rejects.toThrow(changed);
    await undo((work.history(ada, id, "f/a.txt")[0] as { act: string }).act);
    expect([existsSync(at("f/a.txt")), existsSync(at("f/link")), existsSync(at("f/empty/inner"))]).toEqual([false, false, false]);
  });
  it("that is empty needs no question", async () => {
    const { remove, undo, work, ada, id, at } = await setUp();
    await work.makeFolder(ada, id, "/workspace/a/b");
    const { act } = await remove("a");
    expect(existsSync(at("a"))).toBe(false);
    await undo(act);
    expect(existsSync(at("a/b"))).toBe(true);
  });
  it("is not put back over a file that took a name since, and puts nothing back then", async () => {
    const { remove, undo, put, picture } = await setUp();
    for (const path of ["f/a.txt", "f/b.txt"]) put(path);
    const { act } = await remove("f", true);
    put("f/b.txt", "newer");
    await expect(undo(act)).rejects.toThrow(changed);
    expect(picture()).toEqual(["f/", "f/b.txt newer"]);
  });
  it("stays whole when something is written into it after it was kept", async () => {
    const { remove, put, picture, disk, rows } = await setUp();
    for (const path of ["f/a.txt", "f/b.txt"]) put(path);
    const real = disk.ensureRoom;
    disk.ensureRoom = async (...given) => { put("f/late.txt"); return real(...given); };
    await expect(remove("f", true)).rejects.toMatchObject({ fileCode: "ECHANGED" });
    expect([picture(), rows()]).toEqual([["f/", "f/a.txt f/a.txt", "f/b.txt f/b.txt", "f/late.txt f/late.txt"], []]);
  });
  it("of which only a part could go has rows for that part", async () => {
    // Whoever may do everything cannot be kept from removing.
    if (process.getuid?.() === 0) return;
    const { remove, put, at, text, rows, undo } = await setUp();
    for (const path of ["f/a/one", "f/b/two"]) put(path);
    chmodSync(at("f/b"), 0o555);
    const error = await remove("f", true).then(() => undefined, (failed: unknown) => failed as Error);
    chmodSync(at("f/b"), 0o755);
    expect(text("f/b/two")).toBe("f/b/two");
    expect(existsSync(at("f/a/one"))).toBe(false);
    expect(error?.message).toBe("Not everything in f could be deleted. Each file that is gone can be brought back from its history.");
    expect(rows().map((row) => row.path)).toEqual(["f/a/one"]);
    await undo(String(rows()[0]?.act));
    expect(text("f/a/one")).toBe("f/a/one");
  });
});

describe("what cannot be kept", () => {
  it("goes only when the person says so, and then for good", async () => {
    const { remove, put, at, rows, contents, undo, work, ada, id } = await setUp();
    put("large");
    truncateSync(at("large"), 50 * 1024 * 1024 + 1);
    put("f/small");
    execFileSync("mkfifo", [at("f/pipe")]);
    for (const [path, files] of [["large", 1], ["f", 2]] as const) await expect(remove(path)).rejects.toMatchObject({ reason: "too-large", files });
    expect([existsSync(at("large")), existsSync(at("f/small")), rows()]).toEqual([true, true, []]);
    // Neither answer stands for the other.
    for (const [path, everything, forGood, reason] of [["large", true, false, "too-large"], ["f", true, false, "too-large"], ["f", false, true, "holds-files"]] as const) await expect(remove(path, everything, forGood)).rejects.toMatchObject({ reason });
    expect(rows()).toEqual([]);
    expect(await remove("large", false, true)).toEqual({ act: null });
    expect(await remove("f", true, true)).toEqual({ act: null });
    expect([existsSync(at("large")), existsSync(at("f")), contents()]).toEqual([false, false, []]);
    const [entry] = work.history(ada, id, "large");
    expect(entry).toMatchObject({ what: "removed", undoable: false });
    await expect(undo((entry as { act: string }).act)).rejects.toThrow("This was not kept, so it cannot be undone.");
    expect(work.byPerson(ada, id, "")).toEqual(["large", "f/"]);
  });
  it("for want of room can be deleted too, so that a full server can be emptied", async () => {
    const { remove, put, at, disk } = await setUp();
    for (const path of ["a.txt", "f/a", "f/b"]) put(path);
    disk.full = true;
    await expect(remove("a.txt")).rejects.toBeInstanceOf(NotRemoved);
    await expect(remove("a.txt")).rejects.toMatchObject({ reason: "no-room", files: 1 });
    await expect(remove("f")).rejects.toMatchObject({ reason: "no-room", files: 2 });
    expect(existsSync(at("a.txt"))).toBe(true);
    await expect(remove("a.txt", true)).rejects.toMatchObject({ reason: "no-room" });
    expect(await remove("a.txt", false, true)).toEqual({ act: null });
    expect(existsSync(at("a.txt"))).toBe(false);
  });
  it("is not lost to an undo either, unless the person says so", async () => {
    const { save, undo, work, ada, id, at, text, disk, rows } = await setUp();
    const { act } = await save("a.txt", "new");
    disk.full = true;
    await expect(undo(act)).rejects.toMatchObject({ reason: "no-room", files: 1 });
    expect([text("a.txt"), rows().length]).toEqual(["new", 1]);
    await work.undo(ada, id, act as string, { forGood: true });
    expect(existsSync(at("a.txt"))).toBe(false);
  });
  it("is still kept when it can be, whatever the person allowed", async () => {
    const { remove, undo, put, text } = await setUp();
    put("a.txt");
    const { act } = await remove("a.txt", true, true);
    await undo(act);
    expect(text("a.txt")).toBe("a.txt");
  });
});

describe("what was moved", () => {
  it("goes back with one undo, a folder with everything in it", async () => {
    const { work, ada, id, put, at, picture, undo, contents, rows } = await setUp();
    for (const path of ["f/a.txt", "f/deep/b.txt", "f/c.txt"]) put(path);
    mkdirSync(at("f/empty"));
    symlinkSync("a.txt", at("f/link"));
    mkdirSync(at("to"));
    const before = picture();
    const { act } = await work.move(ada, id, "/workspace/f", "/workspace/to/g", by);
    expect(existsSync(at("to/g/deep/b.txt"))).toBe(true);
    // Nothing was replaced, so nothing had to be stored.
    expect([contents(), rows().filter((row) => row.path === "f/a.txt").length]).toEqual([[], 1]);
    await undo(act);
    expect(picture()).toEqual(before);
    const single = await work.move(ada, id, "f/a.txt", "to/a.txt", by);
    expect(work.history(ada, id, "to/a.txt")[0]).toMatchObject({ act: single.act, what: "moved", undoable: true });
    await undo(single.act);
    expect(picture()).toEqual(before);
  });
  it("stays when a file in it was changed, added or removed since, or its old name is taken", async () => {
    const { work, ada, id, put, at, undo, picture } = await setUp();
    for (const path of ["f/a.txt", "f/b.txt"]) put(path);
    const { act } = await work.move(ada, id, "f", "g", by);
    for (const [change, back] of [
      [() => put("g/a.txt", "changed"), () => put("g/a.txt", "f/a.txt")], [() => put("g/new"), () => rmSync(at("g/new"))], [() => rmSync(at("g/b.txt")), () => put("g/b.txt", "f/b.txt")], [() => put("f/other"), () => rmSync(at("f"), { recursive: true })],
    ] as const) {
      change();
      const before = picture();
      await expect(undo(act)).rejects.toMatchObject({ fileCode: "ECHANGED", message: changed });
      expect(picture()).toEqual(before);
      back();
    }
    await undo(act);
    expect(picture()).toEqual(["f/", "f/a.txt f/a.txt", "f/b.txt f/b.txt"]);
  });
  it("never takes the place of anything", async () => {
    const { work, ada, id, put, at, picture, rows } = await setUp();
    for (const path of ["a.txt", "b.txt"]) put(path);
    symlinkSync("nowhere", at("link"));
    const before = picture();
    for (const to of ["b.txt", "link"]) await expect(work.move(ada, id, "a.txt", to, by)).rejects.toMatchObject({ fileCode: "EEXIST" });
    await expect(work.move(ada, id, "none", "c", by)).rejects.toMatchObject({ fileCode: "ENOENT" });
    expect([picture(), rows()]).toEqual([before, []]);
  });
});

describe("the history", () => {
  it("shows at most 100 changes, newest first, and who made them for which conversation", async () => {
    const { work, ada, id, save, create, rows } = await setUp();
    const main = create();
    const helper = ada.createConversation({ ...main, parentId: main.id });
    const secret = create({ incognito: true });
    for (const conversationId of [main.id, helper.id, secret.id]) await work.save(ada, id, "a.txt", Buffer.from(conversationId), { by: { who: "assistant", conversationId } });
    expect(rows().map((row) => row.conversation_id)).toEqual([main.id, main.id, null]);
    expect(work.byPerson(ada, id, "")).toEqual([]);
    const { act } = await save("a.txt", "last");
    ada.db.run(`INSERT INTO kept_files (id, act, workspace_id, path, what, made_by, at) SELECT 'x' || n, 'x' || n, ?, 'a.txt', 'changed', 'person', '2020' FROM generate_series(1, 120) n`, id);
    const history = work.history(ada, id, "a.txt");
    expect([history.length, history[0]?.act, history.slice(0, 5).map((entry) => entry.by)]).toEqual([100, act, ["person", "assistant", "assistant", "assistant", "person"]]);
    ada.deleteConversation(main.id);
    expect(rows().filter((row) => row.conversation_id !== null)).toEqual([]);
  });
  it("names what the person changed after a time, the newest last", async () => {
    const { work, ada, id, save, remove } = await setUp();
    await save("a.txt", "1");
    await save("b.txt", "1");
    const since = String(ada.db.get("SELECT MAX(at) AS last FROM kept_files")?.last);
    await save("c.txt", "1");
    await save("a.txt", "2");
    await remove("c.txt");
    expect(work.byPerson(ada, id, since)).toEqual(["a.txt", "c.txt"]);
  });
  it("ends after 30 days, with the contents that no newer change names", async () => {
    const { feature, save, ada, contents, older, rows } = await setUp();
    const start = Date.now();
    await save("a.txt", "old");
    await save("a.txt", "shared");
    await save("a.txt", "third");
    ada.db.run("UPDATE kept_files SET at = ?", new Date(start - 31 * day).toISOString());
    await save("b.txt", "shared");
    await save("b.txt", "x");
    expect(contents()).toHaveLength(2);
    older();
    await feature.upkeep?.();
    expect(rows().map((row) => row.path)).toEqual(["b.txt", "b.txt"]);
    expect(contents()).toEqual([String(rows()[1]?.before_hash)]);
  });
  it("keeps the contents of a change that is still being made", async () => {
    const { put, disk, save, ada, older, spaces, undo, text } = await setUp();
    const snapshots = snapshotsOf({ spaces });
    put("a.txt", "one");
    const real = disk.ensureRoom;
    let asked = 0;
    disk.ensureRoom = async (...given) => { if (++asked === 2) { older(); await snapshots.clean(ada); } return real(...given); };
    const { act } = await save("a.txt", "two");
    await undo(act);
    expect(text("a.txt")).toBe("one");
  });
  it("says so when a content is damaged, and changes nothing", async () => {
    const { save, undo, ada, text, rows } = await setUp();
    await save("a.txt", "one");
    const { act } = await save("a.txt", "two");
    for (const path of globSync("snapshots/objects/*/*", { cwd: ada.folder })) writeFileSync(join(ada.folder, path), "0broken");
    await expect(undo(act)).rejects.toThrow("This version is damaged and cannot be restored.");
    expect([text("a.txt"), rows().length]).toEqual(["two", 2]);
  });
});

describe("what somebody else is about to remove", () => {
  it("is kept before, and refused when it cannot be", async () => {
    const { workspaceManager, ada, id, put, at, undo, rows, text } = await setUp();
    put("f/a.txt");
    await workspaceManager.keepBefore(ada, id, "/workspace/f", { who: "assistant", conversationId: null });
    expect(text("f/a.txt")).toBe("f/a.txt");
    rmSync(at("f"), { recursive: true });
    await undo(String(rows()[0]?.act));
    expect(text("f/a.txt")).toBe("f/a.txt");
    truncateSync(at("f/a.txt"), 50 * 1024 * 1024 + 1);
    await expect(workspaceManager.keepBefore(ada, id, "f/a.txt", by)).rejects.toMatchObject({ reason: "too-large" });
    await workspaceManager.keepBefore(ada, id, "none", by);
  });
  it("is kept by nobody without the feature, so it is refused", async () => {
    const { ada, id } = await setUp();
    await expect(new WorkspaceManager({} as WorkspaceServices).keepBefore(ada, id, "a", by)).rejects.toThrow("Nothing keeps files here.");
  });
});

describe("a deleted workspace", () => {
  it("takes its history and contents with it, once every listener has run", async () => {
    const { workspaceManager, ada, id, save, folder, rows, older, contents, log } = await setUp();
    await save("a.txt", "one");
    await save("a.txt", "two");
    older();
    const seen: unknown[] = [];
    workspaceManager.onDelete(async () => { seen.push(existsSync(folder)); throw new Error("no"); });
    workspaceManager.onDelete(async (space, workspaceId) => {
      await new Promise((done) => { setImmediate(done); });
      seen.push(existsSync(folder), workspaceManager.has(space, workspaceId));
      await expect(save("new.txt", "x")).rejects.toThrow("This workspace is busy: deleting.");
      await expect(workspaceManager.delete(space, workspaceId)).rejects.toThrow("busy");
    });
    await workspaceManager.delete(ada, id);
    expect(seen).toEqual([true, true, true]);
    expect([existsSync(folder), rows()]).toEqual([false, []]);
    expect(log).toEqual([`Deleting workspace ${id}: Error: no`]);
    await expect.poll(contents).toEqual([]);
  });
  it("and a person who deletes everything leave nothing", async () => {
    const { spaces, ada, save } = await setUp();
    await save("a.txt", "one");
    await save("a.txt", "two");
    const { folder } = ada;
    spaces.remove("ada");
    expect(existsSync(folder)).toBe(false);
    expect(spaces.get("bob").db.all("SELECT * FROM kept_files")).toEqual([]);
  });
});

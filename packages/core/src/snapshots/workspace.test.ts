import { spawn } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { chmodSync, cpSync, existsSync, globSync, linkSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, readlinkSync, renameSync, rmSync, statSync, symlinkSync, truncateSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { describe, expect, it } from "vitest";
import { type FolderEntry, readFolder, writeFolder } from "./objects.ts";
import { Snapshots } from "./snapshots.ts";

const sha256 = (bytes: Uint8Array | string) => createHash("sha256").update(bytes).digest("hex");
function open() {
  const base = mkdtempSync(join(tmpdir(), "nh-states-"));
  const [root, folder] = [join(base, "snapshots"), join(base, "ws")];
  mkdirSync(folder);
  const store = new Snapshots(root);
  const states = store.of("w", folder);
  const at = (path: string) => join(folder, path);
  const put = (path: string, text: string | Buffer = path) => { mkdirSync(dirname(at(path)), { recursive: true }); writeFileSync(at(path), text); };
  const index = join(root, "index", "w");
  const placeOf = (hash: string) => join(root, "objects", hash.slice(0, 2), hash.slice(2));
  return {
    base, root, folder, store, states, at, put, index,
    written: () => JSON.parse(readFileSync(index, "utf8").slice(65)) as { at: number; files: [string, string, string][]; folders: string[] },
    save(value: unknown, hash?: string) { const body = JSON.stringify(value); writeFileSync(index, `${hash ?? sha256(body)}\n${body}`); },
    text: (path: string) => readFileSync(at(path), "utf8"),
    async take(options?: Parameters<typeof states.take>[0]) { const taken = await states.take(options); if (!("snapshot" in taken)) throw new Error(taken.reason); return taken; },
    lose: (hash: string) => rmSync(placeOf(hash)),
    damage: (hash: string) => writeFileSync(placeOf(hash), "0other"),
  };
}
/** Everything in a folder, as one text for each path. */
function all(folder: string): Record<string, string> {
  const found: Record<string, string> = {};
  const look = (path: string) => {
    for (const name of readdirSync(join(folder, path))) {
      const inner = path ? `${path}/${name}` : name;
      const stat = lstatSync(join(folder, inner));
      if (stat.isDirectory()) { found[inner] = "folder"; look(inner); }
      else found[inner] = stat.isSymbolicLink() ? `link ${readlinkSync(join(folder, inner))}` : `${stat.mode & 0o100 ? "run" : "file"} ${sha256(readFileSync(join(folder, inner)))}`;
    }
  };
  look("");
  return found;
}
/** The same numbers every time. */
function numbers(seed: number) {
  let state = seed;
  return (below: number) => { state = (Math.imul(state, 1664525) + 1013904223) >>> 0; return Math.floor((state / 2 ** 32) * below); };
}
/** Changes files, folders and links at random, also one into another. */
function change(folder: string, times: number, next: (below: number) => number) {
  const names = ["a", "b", "c", "d é", "e\nf"];
  const pick = () => Array.from({ length: 1 + next(3) }, () => names[next(names.length)]).join("/");
  for (let done = 0; done < times;) {
    const path = join(folder, pick());
    try {
      switch (next(7)) {
        case 0: case 1: mkdirSync(dirname(path), { recursive: true }); writeFileSync(path, `text ${next(30)}\n`.repeat(next(50))); break;
        case 2: mkdirSync(path, { recursive: true }); break;
        case 3: symlinkSync(["a", "../b", "/etc", "nowhere"][next(4)] as string, path); break;
        case 4: { const mode = next(2) ? 0o755 : 0o644; if (lstatSync(path).isFile()) chmodSync(path, mode); break; }
        case 5: rmSync(path, { recursive: true }); break;
        case 6: renameSync(path, join(folder, pick())); break;
      }
      done++;
    } catch { /* That is not possible now. */ }
  }
}

describe("a state of the files", () => {
  it("is the hash of its top folder, whose list names what is in it", async () => {
    const { states, put, at, store, take } = open();
    put("b.txt", "b");
    put("sub/run.sh", "echo");
    chmodSync(at("sub/run.sh"), 0o755);
    symlinkSync("../b.txt", at("sub/link"));
    mkdirSync(at("empty"));
    const { snapshot, ...counts } = await take();
    expect(counts).toEqual({ files: 3, bytes: 1 + 4 + 8, leftOut: 0 });
    const sub: FolderEntry[] = [{ kind: "link", hash: sha256("../b.txt"), size: 8, name: "link" }, { kind: "run", hash: sha256("echo"), size: 4, name: "run.sh" }];
    const top = writeFolder([
      { kind: "file", hash: sha256("b"), size: 1, name: "b.txt" }, { kind: "folder", hash: sha256(""), size: 0, name: "empty" }, { kind: "folder", hash: sha256(writeFolder(sub)), size: 0, name: "sub" },
    ]);
    expect(snapshot).toBe(sha256(top));
    expect(readFolder((await store.read(sha256(writeFolder(sub))))!)).toEqual(sub);
    expect((await states.read(snapshot, "sub/run.sh"))?.toString()).toBe("echo");
    expect(await states.hashOf(snapshot, "b.txt")).toBe(sha256("b"));
    for (const path of ["sub", "sub/link", "sub/link/x", "b.txt/x", "away", "../ws/b.txt", ""]) expect([await states.read(snapshot, path), await states.hashOf(snapshot, path)], path).toEqual([undefined, undefined]);
    expect((await take()).snapshot).toBe(snapshot);
  });
  it("is put back after 500 random changes", async () => {
    const { folder, states, take } = open();
    const next = numbers(20261223);
    change(folder, 300, next);
    for (let turn = 0; turn < 5; turn++) {
      const before = all(folder);
      const { snapshot } = await take();
      change(folder, 500, next);
      const after = all(folder);
      expect(after).not.toEqual(before);
      const later = await take();
      expect((await states.restore(snapshot)).failed).toEqual([]);
      expect(all(folder)).toEqual(before);
      expect((await states.restore(later.snapshot)).failed).toEqual([]);
      expect(all(folder)).toEqual(after);
      expect(await states.restore(later.snapshot)).toEqual({ restored: 0, removed: 0, failed: [] });
      expect(await states.changes(later.snapshot)).toEqual([]);
    }
  });
  it("sees a file that was changed to the same size within the same second", async () => {
    const { states, put, at, take, text } = open();
    put("a.txt", "one");
    const { atime, mtime } = statSync(at("a.txt"));
    const first = await take();
    put("a.txt", "two");
    utimesSync(at("a.txt"), atime, mtime);
    expect((await take()).snapshot).not.toBe(first.snapshot);
    await states.restore(first.snapshot);
    expect(text("a.txt")).toBe("one");
  });
  it("reads a file again only when it may have changed, and never trusts a damaged index", async () => {
    const { index, written, save, states, put, take } = open();
    put("a.txt", "one");
    const first = await take();
    // As if the index had been written for the file as it is now, but with what was in it before.
    put("a.txt", "two");
    const second = await take();
    const now = written();
    const wrong = now.files.map(([path, stamp]) => [path, stamp, sha256("one")]);
    save({ ...now, files: wrong, at: now.at });
    expect((await take()).snapshot).toBe(second.snapshot);
    save({ ...now, files: wrong, at: now.at + 60_000 });
    expect((await take()).snapshot).toBe(first.snapshot);
    save({ ...now, files: wrong, at: now.at + 60_000 }, sha256("other"));
    expect((await take()).snapshot).toBe(second.snapshot);
    for (const broken of ["", "x", "{}"]) { writeFileSync(index, broken); expect((await take()).snapshot).toBe(second.snapshot); }
    await states.forget();
    expect(existsSync(index)).toBe(false);
    expect((await take()).snapshot).toBe(second.snapshot);
  });
  it("stores again what the index names and the store has lost", async () => {
    const { put, take, lose, store, written, save } = open();
    put("sub/a.txt", "one");
    const { snapshot } = await take();
    // Long enough after the file was changed for the index to be trusted.
    save({ ...written(), at: Date.now() + 60_000 });
    const list = sha256(writeFolder([{ kind: "file", hash: sha256("one"), size: 3, name: "a.txt" }]));
    for (const hash of [sha256("one"), list]) {
      lose(hash);
      expect((await take()).snapshot).toBe(snapshot);
      save({ ...written(), at: Date.now() + 60_000 });
      expect(await store.missing([hash])).toEqual([]);
    }
  });
  it("has no unfinished files, and an old one is removed", async () => {
    const { put, at, take, states } = open();
    put("sub/a.txt");
    const [old, young] = ["sub/.nh-0123456789ab.tmp", "sub/.nh-0123456789ac.tmp"];
    for (const path of [old, young]) put(path, "half");
    utimesSync(at(old), new Date(), new Date(Date.now() - 2 * 3_600_000));
    const { snapshot, files } = await take();
    expect(files).toBe(1);
    expect([existsSync(at(old)), existsSync(at(young))]).toEqual([false, true]);
    await states.restore(snapshot);
    expect(existsSync(at(young))).toBe(true);
  });
  it("is not made of more than 2 GB or 200,000 files", async () => {
    const { put, at, states, root } = open();
    put("large");
    truncateSync(at("large"), 2 * 1024 ** 3 + 1);
    expect(await states.take()).toEqual({ missed: "too-large", reason: "The workspace is larger than 2 GB or 200,000 files, so no state was saved." });
    expect(existsSync(root)).toBe(false);
  });
  it("is not made when something cannot be read, because it could not be told from newer files", async () => {
    const { folder, put, at, states, take } = open();
    put("open.txt");
    put("closed.txt");
    put("shut/inner.txt");
    chmodSync(at("closed.txt"), 0);
    expect(await states.take()).toEqual({ missed: "failed", reason: "closed.txt cannot be read." });
    chmodSync(at("closed.txt"), 0o644);
    chmodSync(at("shut"), 0);
    expect(await states.take()).toEqual({ missed: "failed", reason: "shut cannot be read." });
    chmodSync(at("shut"), 0o755);
    const { snapshot } = await take();
    chmodSync(folder, 0);
    expect(await states.take()).toEqual({ missed: "failed", reason: "The workspace cannot be read." });
    await expect(states.restore(snapshot)).rejects.toThrow("The workspace cannot be read.");
    chmodSync(folder, 0o755);
  });
  it("asks for room before anything new is written, and is not made without it", async () => {
    const { put, states, root, take } = open();
    put("a.bin", randomBytes(9 * 1024 * 1024));
    const refused = await states.take({ room: async () => { throw new Error("You are at your limit."); } });
    expect(refused).toEqual({ missed: "failed", reason: "You are at your limit." });
    expect(globSync("objects/*/*", { cwd: root })).toEqual([]);
    const asked: number[] = [];
    await take({ room: async (bytes) => { asked.push(bytes); } });
    expect(asked.length).toBe(2);
    expect(asked[0]).toBeGreaterThan(9 * 1024 * 1024);
    // Nothing new, nothing asked.
    await take({ room: async () => { throw new Error("asked"); } });
  });
  it("can be called off", async () => {
    const { put, states, take } = open();
    put("a.txt");
    expect(await states.take({ signal: AbortSignal.abort() })).toEqual({ missed: "failed", reason: "This was stopped." });
    const stop = new AbortController();
    expect(await states.take({ signal: stop.signal, room: () => { stop.abort(); return new Promise(() => {}); } })).toEqual({ missed: "failed", reason: "This was stopped." });
    await take();
  });
  it("holds the repository only when that is asked for, without what can make git run something", async () => {
    const { put, take, states } = open();
    for (const path of [".git/HEAD", ".git/config", ".git/hooks/pre-commit", ".git/refs/heads/a.log", "sub/.git/HEAD", "sub/.git/config", "a.txt"]) put(path);
    put(".gitignore", "*.log\nHEAD\n");
    const plain = await take();
    expect(plain.files).toBe(2);
    const whole = await take({ git: true });
    const has = async (path: string) => (await states.hashOf(whole.snapshot, path)) !== undefined;
    expect(await Promise.all([".git/HEAD", ".git/refs/heads/a.log", "sub/.git/HEAD", "a.txt", ".git/config", ".git/hooks/pre-commit", "sub/.git/config"].map(has))).toEqual([true, true, true, true, false, false, false]);
    put(".git/HEAD", "moved");
    expect((await states.restore(whole.snapshot)).failed).toEqual([]);
    expect(await states.restore(plain.snapshot)).toEqual({ restored: 0, removed: 0, failed: [] });
  });
  it("is refused for a name that is no id of a workspace", () => {
    const { store, folder } = open();
    for (const id of ["", "../objects", "a/b", "."]) expect(() => store.of(id, folder)).toThrow("not the id");
  });
});

describe("what git ignores", () => {
  it("is left out, and stays when a state is put back", async () => {
    const { put, take, states, at, text } = open();
    put(".gitignore", "*.log\nbuild/\n!keep.log\n");
    put(".git/info/exclude", "private.txt\n");
    for (const path of ["a.txt", "a.log", "keep.log", "build/out", "private.txt", ".git/HEAD", "new/x"]) put(path, "before");
    const { snapshot, files } = await take();
    expect(files).toBe(4);
    for (const path of ["a.txt", "a.log", "keep.log", "build/out", "build/more", "private.txt", ".git/HEAD", "later/b.log", "later/b.txt"]) put(path, "after");
    expect(await states.restore(snapshot)).toEqual({ restored: 2, removed: 1, failed: [] });
    expect(["a.txt", "keep.log"].map(text)).toEqual(["before", "before"]);
    for (const path of ["a.log", "build/out", "build/more", "private.txt", ".git/HEAD", "later/b.log"]) expect(text(path), path).toBe("after");
    expect(existsSync(at("later/b.txt"))).toBe(false);
  });
  it("stays also when the rules were changed since, and what they leave out only now is put back", async () => {
    const { put, take, states, at, text } = open();
    put(".gitignore", ".env\nnode_modules/\n");
    put("sub/.gitignore", "local\n");
    for (const path of [".env", "node_modules/x/index.js", "sub/local", "notes.md"]) put(path, "before");
    const { snapshot } = await take();
    put(".gitignore", "*.md\n");
    rmSync(at("sub/.gitignore"));
    put("notes.md", "after");
    expect((await states.changes(snapshot)).map(({ path, status }) => [path, status])).toEqual([[".gitignore", "modified"], ["notes.md", "modified"], ["sub/.gitignore", "deleted"]]);
    for (const path of [".env", "node_modules/x/index.js", "sub/local"]) await expect(states.restoreFile(snapshot, path)).rejects.toMatchObject({ code: "invalid" });
    expect(await states.restore(snapshot)).toEqual({ restored: 3, removed: 0, failed: [] });
    for (const path of [".env", "node_modules/x/index.js", "sub/local", "notes.md"]) expect(text(path), path).toBe("before");
  });
  it("stays when nobody can say any more what the rules were", async () => {
    const { put, take, states, at, damage } = open();
    put(".gitignore", ".env\n");
    put(".env");
    const { snapshot } = await take();
    rmSync(at(".gitignore"));
    damage(sha256(".env\n"));
    expect(await states.restore(snapshot)).toEqual({ restored: 0, removed: 0, failed: [".gitignore"] });
    expect(existsSync(at(".env"))).toBe(true);
  });
  it("keeps a folder in the place of a file when it holds something that was left out", async () => {
    const { put, take, states, at, text } = open();
    put(".gitignore", "*.log\n");
    put("a", "before");
    const { snapshot } = await take();
    rmSync(at("a"));
    put("a/x.log", "mine");
    put("a/y.txt", "newer");
    expect(await states.restore(snapshot)).toEqual({ restored: 0, removed: 1, failed: ["a"] });
    expect(text("a/x.log")).toBe("mine");
  });
});

describe("putting back", () => {
  it("restores links as links and follows none", async () => {
    const { base, put, take, states, at } = open();
    const outside = join(base, "outside");
    mkdirSync(outside);
    writeFileSync(join(outside, "x.txt"), "outside");
    put("sub/x.txt", "before");
    symlinkSync(outside, at("out"));
    symlinkSync("nowhere", at("broken"));
    const { snapshot } = await take();
    for (const path of ["out", "broken", "sub"]) rmSync(at(path), { recursive: true });
    symlinkSync(outside, at("sub"));
    symlinkSync(outside, at("newer"));
    put("out", "a file now");
    expect(await states.restore(snapshot)).toEqual({ restored: 3, removed: 1, failed: [] });
    expect([readlinkSync(at("out")), readlinkSync(at("broken")), readFileSync(at("sub/x.txt"), "utf8")]).toEqual([outside, "nowhere", "before"]);
    expect([readdirSync(outside), readFileSync(join(outside, "x.txt"), "utf8")]).toEqual([["x.txt"], "outside"]);
  });
  it("leaves what is there when the old content is gone or damaged, and says so", async () => {
    const { put, take, states, at, text, lose, damage } = open();
    for (const path of ["damaged", "lost", "deleted", "fine"]) put(path, `${path} before`);
    const { snapshot } = await take();
    for (const path of ["damaged", "lost", "fine"]) put(path, `${path} after`);
    rmSync(at("deleted"));
    damage(sha256("damaged before"));
    damage(sha256("deleted before"));
    lose(sha256("lost before"));
    expect(await states.restore(snapshot)).toEqual({ restored: 1, removed: 0, failed: ["damaged", "deleted", "lost"] });
    expect(["damaged", "lost", "fine"].map(text)).toEqual(["damaged after", "lost after", "fine before"]);
    const damaged = { code: "unavailable", message: "This version of damaged is damaged and cannot be restored." };
    await expect(states.restoreFile(snapshot, "damaged")).rejects.toMatchObject(damaged);
    await expect(states.read(snapshot, "damaged")).rejects.toMatchObject(damaged);
    expect(text("damaged")).toBe("damaged after");
  });
  it("removes nothing below a folder whose list is damaged", async () => {
    const { put, take, states, damage, text } = open();
    put("sub/a.txt", "before");
    put("b.txt", "before");
    const { snapshot } = await take();
    put("sub/a.txt", "after");
    put("sub/deep/new.txt", "after");
    put("b.txt", "after");
    damage(sha256(writeFolder([{ kind: "file", hash: sha256("before"), size: 6, name: "a.txt" }])));
    expect(await states.changes(snapshot)).toMatchObject([{ path: "b.txt" }]);
    expect(await states.restore(snapshot)).toEqual({ restored: 1, removed: 0, failed: ["sub"] });
    expect(["sub/a.txt", "sub/deep/new.txt", "b.txt"].map(text)).toEqual(["after", "after", "before"]);
    await expect(states.restoreFile(snapshot, "sub/a.txt")).rejects.toThrow("This version of sub/a.txt is damaged");
  });
  it("changes nothing when the state itself is gone or damaged", async () => {
    const { put, take, states, text, lose, damage } = open();
    put("a.txt", "before");
    const { snapshot } = await take();
    put("a.txt", "after");
    damage(snapshot);
    await expect(states.restore(snapshot)).rejects.toMatchObject({ code: "unavailable" });
    lose(snapshot);
    for (const work of [() => states.restore(snapshot), () => states.restoreFile(snapshot, "a.txt"), () => states.changes(snapshot), () => states.read(snapshot, "a.txt")]) await expect(work()).rejects.toMatchObject({ code: "not-found", message: "The state from then is over 30 days old and gone." });
    await expect(states.restore("../../secret")).rejects.toMatchObject({ code: "invalid" });
    expect(text("a.txt")).toBe("after");
  });
  it("changes nothing when there is no room", async () => {
    const { put, take, states, store, text } = open();
    put("a.txt", "before");
    await take();
    put("a.txt", "after");
    const large = await store.put(writeFolder([{ kind: "file", hash: sha256("before"), size: 6, name: "a.txt" }, { kind: "file", hash: sha256("large"), size: 9e15, name: "b" }]));
    await expect(states.restore(large)).rejects.toThrow("There is no room to put the files back. Nothing was changed. Delete something first.");
    expect(text("a.txt")).toBe("after");
  });
  it("takes no name from a state that leads out or into the repository", async () => {
    const { base, put, take, states, store, folder } = open();
    put("a.txt");
    await take();
    const evil = await store.put(Buffer.from("evil"));
    const entry = (name: string): FolderEntry => ({ kind: "file", hash: evil, size: 4, name });
    const up = await store.put(writeFolder([entry("evil.txt")]));
    const top = await store.put(writeFolder([entry("../evil.txt"), entry("a/../../evil.txt"), entry("/tmp/evil.txt"), entry(""), { kind: "folder", hash: up, size: 0, name: ".." }, { kind: "folder", hash: up, size: 0, name: ".git" }]));
    expect(await states.restore(top)).toEqual({ restored: 0, removed: 1, failed: [] });
    expect([readdirSync(folder), readdirSync(base).sort()]).toEqual([[], ["snapshots", "ws"]]);
  });
  it("never removes a file it has just put back under another spelling of its name", async () => {
    const { put, take, states, at, text } = open();
    put("Name.txt", "before");
    put("same.txt", "same");
    const { snapshot } = await take();
    renameSync(at("Name.txt"), at("name.txt"));
    renameSync(at("same.txt"), at("SAME.txt"));
    put("name.txt", "after");
    // On a disk that tells the two apart they are other files.
    expect((await states.restore(snapshot)).failed).toEqual([]);
    expect([text("Name.txt"), text("same.txt")]).toEqual(["before", "same"]);
  });
  it("removes a newer second name of a file and keeps the first", async () => {
    const { put, take, states, at, text } = open();
    put("a.txt");
    const { snapshot } = await take();
    linkSync(at("a.txt"), at("b.txt"));
    expect(await states.restore(snapshot)).toEqual({ restored: 0, removed: 1, failed: [] });
    expect(text("a.txt")).toBe("a.txt");
  });
  it("puts single files back, and removes one that is newer", async () => {
    const { put, take, states, at, text } = open();
    for (const path of ["a.txt", "b.txt", "sub/c.txt", "d"]) put(path, "before");
    const { snapshot } = await take();
    for (const path of ["a.txt", "b.txt", "new.txt"]) put(path, "after");
    rmSync(at("sub"), { recursive: true });
    rmSync(at("d"));
    put("d/inner.txt");
    for (const path of ["a.txt", "sub/c.txt", "new.txt", "away.txt"]) await states.restoreFile(snapshot, path);
    expect(["a.txt", "b.txt", "sub/c.txt"].map(text)).toEqual(["before", "after", "before"]);
    expect(existsSync(at("new.txt"))).toBe(false);
    for (const path of ["sub", "d", "", "../b.txt", ".git/config"]) await expect(states.restoreFile(snapshot, path), path).rejects.toThrow();
    expect(text("d/inner.txt")).toBe("d/inner.txt");
  });
  it("finishes when it is done again after being killed, at 20 points", async () => {
    const { base, root, folder, take, put } = open();
    const next = numbers(8);
    change(folder, 300, next);
    put("large.bin", Buffer.alloc(3 * 1024 * 1024, "x"));
    const before = all(folder);
    const { snapshot } = await take();
    change(folder, 300, next);
    put("large.bin", "small");
    put("newer/a/b.txt");
    const run = (at: string, step: number) => new Promise<{ signal: string | null; output: string; problem: string }>((done, fail) => {
      const child = spawn(process.execPath, [join(import.meta.dirname, "../../../../tests/fixtures/restore-until-killed.ts"), root, at, snapshot, String(step)]);
      let [output, problem] = ["", ""];
      child.stdout.on("data", (text) => { output += text; });
      child.stderr.on("data", (text) => { problem += text; });
      child.on("error", fail);
      child.on("close", (_, signal) => done({ signal, output, problem }));
    });
    const copy = (name: string) => { const to = join(base, name); cpSync(folder, to, { recursive: true, verbatimSymlinks: true }); return to; };
    const whole = await run(copy("whole"), 0);
    const { steps, failed } = JSON.parse(whole.output || `{"steps":0,"failed":${JSON.stringify(whole.problem)}}`) as { steps: number; failed: string[] };
    expect(failed).toEqual([]);
    expect(steps).toBeGreaterThan(40);
    const points = Array.from({ length: 20 }, (_, index) => 1 + Math.floor((index * (steps - 1)) / 19));
    for (let from = 0; from < points.length; from += 4) await Promise.all(points.slice(from, from + 4).map(async (point) => {
      const to = copy(`killed${point}`);
      expect((await run(to, point)).signal).toBe("SIGKILL");
      expect((await new Snapshots(root).of(`k${point}`, to).restore(snapshot)).failed).toEqual([]);
      const now = Object.fromEntries(Object.entries(all(to)).filter(([path]) => !/\.nh-[0-9a-f]{12}\.tmp$/.test(path)));
      expect(now, `step ${point}`).toEqual(before);
    }));
  });
});

describe("the differences", () => {
  it("are counted and shown as git does", async () => {
    const { put, take, states, at } = open();
    put("a.txt", "one\ntwo\nthree\n");
    put("gone.txt", "gone\n");
    put("run.sh", "echo\n");
    put("empty");
    put("kind", "text");
    put("same.txt");
    const { snapshot } = await take();
    put("a.txt", "one\n2\nthree\nfour");
    put("new.txt", "new\n");
    rmSync(at("gone.txt"));
    chmodSync(at("run.sh"), 0o755);
    rmSync(at("kind"));
    symlinkSync("a.txt", at("kind"));
    const expected = [
      { path: "a.txt", status: "modified", added: 2, removed: 1, binary: false, diff: "diff --git a/a.txt b/a.txt\n--- a/a.txt\n+++ b/a.txt\n@@ -1,3 +1,4 @@\n one\n-two\n+2\n three\n+four\n\\ No newline at end of file\n" },
      { path: "gone.txt", status: "deleted", added: 0, removed: 1, binary: false, diff: "diff --git a/gone.txt b/gone.txt\ndeleted file mode 100644\n--- a/gone.txt\n+++ /dev/null\n@@ -1,1 +0,0 @@\n-gone\n" },
      { path: "kind", status: "modified", added: 1, removed: 1, binary: false, diff: "diff --git a/kind b/kind\nold mode 100644\nnew mode 120000\n--- a/kind\n+++ b/kind\n@@ -1,1 +1,1 @@\n-text\n\\ No newline at end of file\n+a.txt\n\\ No newline at end of file\n" },
      { path: "new.txt", status: "added", added: 1, removed: 0, binary: false, diff: "diff --git a/new.txt b/new.txt\nnew file mode 100644\n--- /dev/null\n+++ b/new.txt\n@@ -0,0 +1,1 @@\n+new\n" },
      { path: "run.sh", status: "modified", added: 0, removed: 0, binary: false, diff: "diff --git a/run.sh b/run.sh\nold mode 100644\nnew mode 100755\n" },
    ];
    expect(await states.changes(snapshot)).toEqual(expected);
    const later = await take();
    expect(await states.changes(snapshot, later.snapshot)).toEqual(expected);
    expect((await states.changes(later.snapshot, snapshot)).map(({ path, status, added, removed }) => [path, status, added, removed])).toEqual([
      ["a.txt", "modified", 1, 2], ["gone.txt", "added", 1, 0], ["kind", "modified", 1, 1], ["new.txt", "deleted", 0, 1], ["run.sh", "modified", 0, 0],
    ]);
  });
  it("of a file over 1 MB or with a zero byte at its beginning are not shown", async () => {
    const { put, take, states } = open();
    const mega = 1024 * 1024;
    const lines = "line\n".repeat(mega / 5 + 1).slice(0, mega - 1);
    put("large.txt", "small");
    put("zero.bin", "text");
    const { snapshot } = await take();
    put("large.txt", `${lines}\n\n`);
    put("zero.bin", Buffer.concat([Buffer.alloc(7999, "a"), Buffer.alloc(1)]));
    put("late.txt", Buffer.concat([Buffer.alloc(8000, "a"), Buffer.alloc(1)]));
    put("fits.txt", `${lines}\n`);
    const changes = new Map((await states.changes(snapshot)).map((change) => [change.path, change]));
    for (const path of ["large.txt", "zero.bin"]) expect(changes.get(path)).toEqual({ path, status: "modified", binary: true, added: 0, removed: 0, diff: "" });
    expect(changes.get("late.txt")).toMatchObject({ binary: false, added: 1 });
    expect(changes.get("fits.txt")).toMatchObject({ binary: false });
    expect(changes.get("fits.txt")?.diff.length).toBe(400_000);
  });
  it("of two files that have nothing in common come to an end", async () => {
    const { put, take, states } = open();
    const text = (sign: string) => Array.from({ length: 60_000 }, (_, index) => `${sign}${index * 7}`).join("\n");
    put("a.txt", text("a"));
    const { snapshot } = await take();
    put("a.txt", text("b"));
    expect(await states.changes(snapshot)).toMatchObject([{ path: "a.txt", binary: false, added: 60_000, removed: 60_000 }]);
  });
});

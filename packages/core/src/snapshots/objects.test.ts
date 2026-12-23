import { spawn } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { existsSync, globSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { inflateRawSync } from "node:zlib";
import { describe, expect, it } from "vitest";
import { contents } from "../../../../tests/fixtures/put-until-killed.ts";
import { type FolderEntry, readFolder, writeFolder } from "./objects.ts";
import { DamagedContent, Snapshots } from "./snapshots.ts";

const sha256 = (bytes: Uint8Array | string) => createHash("sha256").update(bytes).digest("hex");
const minute = 60_000;
function open() {
  const root = join(mkdtempSync(join(tmpdir(), "nh-contents-")), "snapshots");
  const store = new Snapshots(root);
  const place = (hash: string) => join(root, "objects", hash.slice(0, 2), hash.slice(2));
  const age = (hash: string, minutes: number) => { const at = new Date(Date.now() - minutes * minute); utimesSync(place(hash), at, at); return hash; };
  return {
    root, store, place, age,
    has: (hash: string) => existsSync(place(hash)),
    /** One that was stored two hours ago. */
    old: async (bytes: Uint8Array | string) => age(await store.put(Buffer.from(bytes as string)), 120),
    all: () => globSync("objects/*/*", { cwd: root }).map((path) => path.split("/").slice(1).join("")).sort(),
  };
}
const file = (name: string, hash: string): FolderEntry => ({ kind: "file", hash, size: 1, name });
const folder = (name: string, hash: string): FolderEntry => ({ kind: "folder", hash, size: 0, name });
const damaged = { code: "unavailable", message: "This version is damaged and cannot be restored." };

describe("storing and reading", () => {
  it("names a content by its SHA-256 and gives it back", async () => {
    const { store, all } = open();
    const hash = "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad";
    expect(await store.put(Buffer.from("abc"))).toBe(hash);
    expect(await store.put(Buffer.from("abc"))).toBe(hash);
    expect(all()).toEqual([hash]);
    expect((await store.read(hash))?.toString()).toBe("abc");
  });
  it("makes zeros smaller, and leaves random bytes and nothing as they are", async () => {
    const { store, place } = open();
    for (const [bytes, first] of [[Buffer.alloc(100_000), 1], [randomBytes(100_000), 0], [Buffer.alloc(0), 0], [randomBytes(3 * 1024 * 1024), 0]] as const) {
      const hash = await store.put(bytes);
      const stored = readFileSync(place(hash));
      expect(stored[0]).toBe(first);
      if (!first) expect(stored.length).toBe(bytes.length + 1);
      expect((await store.read(hash))?.equals(bytes)).toBe(true);
    }
  });
  it("is closed to other accounts of the machine", async () => {
    const { root, store, place } = open();
    const path = place(await store.put(Buffer.from("abc")));
    for (const each of [root, dirname(path), path]) expect(statSync(each).mode & 0o077).toBe(0);
  });
  it("says what is not there", async () => {
    const { store, place } = open();
    const [here, away, empty] = [await store.put(Buffer.from("here")), sha256("away"), await store.put(Buffer.from("cut off"))];
    writeFileSync(place(empty), "");
    expect(await store.read(away)).toBeUndefined();
    expect(await store.missing([here, away, empty])).toEqual([away, empty]);
  });
  it.each(["", "../../../secret", `${"a".repeat(62)}/.`, "A".repeat(64), `${"a".repeat(64)}\n`, "a".repeat(40)])("takes %j for no name of a content", async (name) => {
    const { store } = open();
    await expect(store.read(name)).rejects.toMatchObject({ code: "invalid" });
    await expect(store.missing([name])).rejects.toMatchObject({ code: "invalid" });
    await expect(store.clean(new Set([name]))).rejects.toMatchObject({ code: "invalid" });
  });
  it("never gives other bytes than were stored, whichever byte is damaged", async () => {
    const { store, place } = open();
    for (const bytes of [randomBytes(60), Buffer.alloc(5000, "text ")]) {
      const hash = await store.put(bytes);
      const whole = readFileSync(place(hash));
      for (const at of whole.keys()) {
        writeFileSync(place(hash), whole.map((byte, index) => (index === at ? byte ^ 0x40 : byte)));
        // The last bits of a deflated content can mean nothing.
        expect(await store.read(hash).then((read) => read?.equals(bytes), (error: unknown) => error instanceof DamagedContent), `byte ${at}`).toBe(true);
      }
    }
  });
  it("finds a damaged content, wherever the damage is", async () => {
    const { store, place } = open();
    for (const bytes of [randomBytes(500), Buffer.alloc(5000, "text ")]) {
      const hash = await store.put(bytes);
      const whole = readFileSync(place(hash));
      for (const at of [0, 1, Math.floor(whole.length / 2)]) {
        const changed = Buffer.from(whole);
        changed[at] = (changed[at] as number) ^ 0x40;
        writeFileSync(place(hash), changed);
        await expect(store.read(hash), `byte ${at}`).rejects.toMatchObject(damaged);
      }
      for (const length of [0, 1, whole.length - 1]) { writeFileSync(place(hash), whole.subarray(0, length)); await expect(store.read(hash)).rejects.toMatchObject(damaged); }
    }
  });
  it("puts a whole content in the place of a damaged one", async () => {
    const { store, place } = open();
    const hash = await store.put(Buffer.from("abc"));
    writeFileSync(place(hash), "0abd");
    await store.put(Buffer.from("abc"));
    expect((await store.read(hash))?.toString()).toBe("abc");
  });
  it("makes no new place for a folder that was deleted", async () => {
    const { root, store } = open();
    await store.put(Buffer.from("abc"));
    rmSync(dirname(root), { recursive: true });
    await expect(store.put(Buffer.from("def"))).rejects.toMatchObject({ code: "not-found" });
    expect(await store.clean(new Set())).toEqual({ freed: 0 });
    expect(existsSync(dirname(root))).toBe(false);
  });
  it("leaves nothing behind when the folder is deleted while something is being stored", async () => {
    for (let turn = 0; turn < 20; turn++) {
      const { root, store } = open();
      const puts = Array.from({ length: 20 }, () => store.put(randomBytes(5000)).catch(() => undefined));
      for (let wait = 0; wait < turn; wait++) await new Promise((done) => { setImmediate(done); });
      rmSync(dirname(root), { recursive: true });
      await Promise.all(puts);
      expect(existsSync(dirname(root))).toBe(false);
    }
  });
});

describe("a process that is killed", () => {
  const run = (root: string, step: number) => new Promise<{ signal: string | null; output: string; problem: string }>((done, fail) => {
    const child = spawn(process.execPath, [join(import.meta.dirname, "../../../../tests/fixtures/put-until-killed.ts"), root, String(step)]);
    let [output, problem] = ["", ""];
    child.stdout.on("data", (text) => { output += text; });
    child.stderr.on("data", (text) => { problem += text; });
    child.on("error", fail);
    child.on("close", (_, signal) => done({ signal, output, problem }));
  });
  it("leaves only whole contents, at 20 points of 200 of them", async () => {
    const whole = await run(open().root, 0);
    const steps = Number(whole.output);
    expect(steps, whole.problem).toBeGreaterThan(800);
    // Not a multiple of the steps of one content, so that every kind of step is met.
    const points = Array.from({ length: 20 }, (_, index) => 1 + Math.floor((index * (steps - 1)) / 19.5));
    for (let from = 0; from < points.length; from += 4) await Promise.all(points.slice(from, from + 4).map(async (point) => {
      const { root, store, all, place } = open();
      expect((await run(root, point)).signal).toBe("SIGKILL");
      for (const hash of all()) {
        const stored = readFileSync(place(hash));
        expect(sha256(stored[0] === 1 ? inflateRawSync(stored.subarray(1)) : stored.subarray(1))).toBe(hash);
      }
      expect(all().length).toBeLessThan(200);
      expect(await store.put(contents[199] as Buffer)).toBe(sha256(contents[199] as Buffer));
      // What was half written goes, once nobody can still be writing it.
      const rest = globSync("unfinished/*", { cwd: root });
      expect(rest.length).toBeLessThanOrEqual(1);
      await store.clean(new Set());
      expect(globSync("unfinished/*", { cwd: root })).toEqual(rest);
      for (const name of rest) utimesSync(join(root, name), new Date(Date.now() - 120 * minute), new Date(Date.now() - 120 * minute));
      await store.clean(new Set());
      expect(globSync("unfinished/*", { cwd: root })).toEqual([]);
    }));
  }, 60_000);
});

describe("folders", () => {
  it("are written sorted by the bytes of the name and read back", () => {
    const [a, b] = [sha256("a"), sha256("b")];
    const entries: FolderEntry[] = [{ kind: "run", hash: a, size: 3, name: "z" }, { kind: "link", hash: b, size: 4, name: "\u{1F600}" }, folder("\uFFFD", a), file("with \"quotes\"\nand a line", b), file("Z", a)];
    const written = writeFolder(entries);
    expect(written.toString().split("\n")[0]).toBe(`file ${a} 1 "Z"`);
    expect(readFolder(written)?.map((entry) => entry.name)).toEqual(["Z", "with \"quotes\"\nand a line", "z", "\uFFFD", "\u{1F600}"]);
    expect(writeFolder([...entries].reverse()).equals(written)).toBe(true);
    expect(readFolder(writeFolder([]))).toEqual([]);
  });
  it("are told from files", () => {
    const line = writeFolder([file("a", sha256("a"))]).toString();
    for (const text of ["hello", "\n", `${line}hello`, line.trimEnd(), line.replace("file", "pipe"), line.replace('"a"', "a"), line.replace('"a"', "[1]"), line.replace('"a"', `"${"a".repeat(10_000)}"`)]) expect(readFolder(Buffer.from(text)), text.slice(0, 90)).toBeUndefined();
  });
});

describe("cleaning", () => {
  it("removes what nobody names and was stored over an hour ago, and says how much that was", async () => {
    const { store, age, old, all, place } = open();
    const unnamed = await old("nobody names this");
    const young = age(await store.put(Buffer.from("stored a moment ago")), 10);
    const named = await old("named");
    const { size } = statSync(place(unnamed));
    expect(await store.clean(new Set([named, sha256("never stored")]))).toEqual({ freed: size });
    expect(all()).toEqual([young, named].sort());
  });
  it("makes a content young again that is stored a second time", async () => {
    const { store, old, all } = open();
    const hash = await old("again");
    await store.put(Buffer.from("again"));
    await store.clean(new Set());
    expect(all()).toEqual([hash]);
  });
  it("keeps everything below a named folder, and below one stored a moment ago", async () => {
    const { store, old, all } = open();
    const tree = async (name: string) => {
      const [content, link, inner] = [await old(`${name} content`), await old(`${name} target`), await old(`${name} inner`)];
      const below = await old(writeFolder([file("inner", inner)]));
      return { parts: [content, link, inner, below], top: writeFolder([file("a", content), { kind: "link", hash: link, size: 1, name: "l" }, folder("sub", below)]) };
    };
    const [named, young, gone] = [await tree("named"), await tree("young"), await tree("gone")];
    const top = await old(named.top);
    await old(gone.top);
    const fresh = await store.put(young.top);
    await store.clean(new Set([top]));
    expect(all()).toEqual([top, fresh, ...named.parts, ...young.parts].sort());
  });
  it("keeps what is below a folder whose list is also the content of a file", async () => {
    const { store, old, has } = open();
    const inner = await old("inner");
    const list = await old(writeFolder([file("inner", inner)]));
    const [asFile, asFolder] = [await old(writeFolder([file("list.txt", list)])), await old(writeFolder([folder("sub", list)]))];
    for (const order of [[asFile, asFolder], [asFolder, asFile]]) { await store.clean(new Set(order)); expect(has(inner)).toBe(true); }
  });
  it("removes nothing when a named folder is damaged, because nobody knows what it named", async () => {
    const { store, old, all, place } = open();
    await old("unnamed");
    const top = await old(writeFolder([folder("sub", await old(writeFolder([file("a", await old("a"))])))]));
    const before = all();
    const below = sha256(writeFolder([file("a", sha256("a"))]));
    for (const hash of [below, top]) {
      const whole = readFileSync(place(hash));
      writeFileSync(place(hash), "0pipe");
      await expect(store.clean(new Set([top]))).rejects.toMatchObject(damaged);
      writeFileSync(place(hash), whole);
    }
    expect(all()).toEqual(before);
  });
  it("passes over names in the store that are not its own", async () => {
    const { root, store, old } = open();
    await old("unnamed");
    mkdirSync(join(root, "objects", "other"));
    const strange = [join(root, "objects", "other", "x"), join(root, "objects", "note")];
    for (const path of strange) { writeFileSync(path, "x"); utimesSync(path, 1, 1); }
    await store.clean(new Set());
    expect(strange.map((path) => existsSync(path))).toEqual([true, true]);
  });
  it("never runs while something is stored, and asks for the names only when it begins", async () => {
    const { store, old, has } = open();
    const hash = await old("stored again");
    const other = await old("named late");
    const names = new Set<string>();
    const [, , cleaned, after] = await Promise.all([
      store.put(randomBytes(4 * 1024 * 1024)).then(() => { names.add(other); }), store.put(Buffer.from("stored again")),
      store.clean(() => names), store.put(Buffer.from("while it is cleaned")),
    ]);
    expect(cleaned).toEqual({ freed: 0 });
    for (const each of [hash, other, after]) expect(has(each)).toBe(true);
  });
  it("lets others go on after a cleaning that failed", async () => {
    const { store, old, has } = open();
    const hash = await old("unnamed");
    await expect(store.clean(() => { throw new Error("no list"); })).rejects.toThrow("no list");
    expect(has(hash)).toBe(true);
    expect((await store.read(await store.put(Buffer.from("next"))))?.toString()).toBe("next");
    expect((await store.clean(new Set())).freed).toBeGreaterThan(0);
    
  });
});

import { execFileSync } from "node:child_process";
import { chmodSync, createWriteStream, mkdirSync, mkdtempSync, readdirSync, readFileSync, readlinkSync, rmSync, statSync, symlinkSync, truncateSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buffer } from "node:stream/consumers";
import { pipeline } from "node:stream/promises";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { UserSpaces } from "../users/space.ts";
import { type ArchiveEntry, atMost, entriesOf, writeArchive } from "./archive.ts";
import { ArchivePlaces, archivesOf } from "./places.ts";
import { type Entry, walk } from "./walk.ts";

let base: string;
let root: string;
let zip: string;
const at = (path: string) => join(root, path);
const put = (path: string, content: string | Buffer = path) => { mkdirSync(join(at(path), ".."), { recursive: true }); writeFileSync(at(path), content); };
beforeEach(() => { base = mkdtempSync(join(tmpdir(), "nh-archive-")); root = join(base, "root"); zip = join(base, "made.zip"); mkdirSync(root); });
afterEach(() => { rmSync(base, { recursive: true, force: true }); });

const never = new AbortController().signal;
const save = (entries: AsyncIterable<ArchiveEntry>) => pipeline(writeArchive(entries, never), createWriteStream(zip));
const unzip = (...options: string[]) => execFileSync("unzip", options, { encoding: "utf8", maxBuffer: 1e8 });
const names = () => unzip("-Z1", zip).split("\n").filter(Boolean);
const read = (name: string) => unzip("-p", zip, name);
const openFiles = () => readdirSync(process.platform === "linux" ? "/proc/self/fd" : "/dev/fd").length;
async function* listed(...entries: ArchiveEntry[]) { yield* entries; }
/** A walk of names that this computer's disk may refuse. */
async function* walked(...entries: [path: string | Buffer, kind: Entry["kind"]][]): AsyncGenerator<Entry> {
  for (const [path, kind] of entries) yield { path: Buffer.from(path as string), kind, bytes: 0, modified: new Date(), ...(kind === "file" && { problem: "Made up." }) };
}
const pathsOf = async (entries: AsyncIterable<ArchiveEntry>) => { const all: string[] = []; for await (const { path } of entries) all.push(path); return all; };

it("packs what can be packed, and says at its end what is not in it and why", async () => {
  put("src/a.txt", "hello");
  put(".env", "KEY=1");
  put("no", "secret");
  chmodSync(at("no"), 0);
  const long = Buffer.alloc(3_000_000, "0123456789");
  put("shrinks", long);
  symlinkSync("../.env", at("src/near"));
  symlinkSync("/etc", at("away"));
  execFileSync("mkfifo", [at("pipe")]);
  utimesSync(at("src/a.txt"), 1_700_000_000, 1_700_000_000);
  async function* cutting() {
    for await (const entry of entriesOf(walk(root), "website")) {
      yield entry.path !== "website/shrinks" || !("file" in entry) ? entry : { ...entry, file: new Proxy(entry.file, { get: (file, key) => {
        // Cut once the first part of it was read.
        if (key === "read") return async (...how: Parameters<typeof file.read>) => { const part = await file.read(...how); truncateSync(at("shrinks"), 1_500_000); return part; };
        return Reflect.get(file, key, file);
      } }) };
    }
  }
  await save(cutting());
  expect(unzip("-t", zip)).toContain("No errors detected");
  // The administrator of a machine can read everything.
  const everything = process.getuid?.() === 0;
  expect(names().toSorted()).toEqual(["left-out.txt", "website/.env", "website/shrinks", "website/src/", "website/src/a.txt", "website/src/near", ...(everything ? ["website/no"] : [])].toSorted());
  expect(names().at(-1)).toBe("left-out.txt");
  expect(read("left-out.txt").trim().split("\n").toSorted()).toEqual([
    "website/away: It is a link that may lead out of this folder.",
    ...(everything ? [] : ["website/no: The server has no right to read it."]),
    "website/pipe: It is not a file, a folder or a link.",
    "website/shrinks: It became shorter while it was packed. What was left of it is here.",
  ]);
  expect(read("website/shrinks")).toBe(long.subarray(0, 1_500_000).toString());
  const out = join(base, "out");
  unzip("-q", zip, "-d", out);
  expect(readlinkSync(join(out, "website/src/near"))).toBe("../.env");
  expect(readFileSync(join(out, "website/src/near"), "utf8")).toBe("KEY=1");
  expect(statSync(join(out, "website/src/a.txt")).mtimeMs).toBe(1_700_000_000_000);
});

it("keeps a script a script", async () => {
  put("run.sh", "#!/bin/sh\n");
  chmodSync(at("run.sh"), 0o4755);
  put("own");
  chmodSync(at("own"), 0o600);
  await save(entriesOf(walk(root), ""));
  const out = join(base, "out");
  unzip("-q", zip, "-d", out);
  expect(statSync(join(out, "run.sh")).mode & 0o7777).toBe(0o755);
  expect(statSync(join(out, "own")).mode & 0o777).toBe(0o600);
});

it("has no list of what is missing when nothing is, and a name of its own for one that the person has too", async () => {
  await save(listed({ path: "about.txt", text: "é" }, { path: "left-out.txt", text: "mine" }));
  expect(names()).toEqual(["about.txt", "left-out.txt"]);
  expect(read("about.txt")).toBe("é");
  await save(listed({ path: "left-out.txt", text: "mine" }, { path: "a\nb: Forged.", leftOut: "Gone." }));
  expect(names()).toEqual(["left-out.txt", "left-out (2).txt"]);
  expect(read("left-out (2).txt")).toBe("a_b: Forged.: Gone.\n");
  await save(listed());
  expect(readFileSync(zip)).toHaveLength(22);
});

it("ends at the most files there may be, and says where", async () => {
  const text = (path: string): ArchiveEntry => ({ path, file: undefined as never, bytes: 0 });
  const all: ArchiveEntry[] = [];
  for await (const entry of atMost(listed({ path: "d", folder: true }, text("d/1"), { path: "d/pipe", leftOut: "No." }, text("d/2\nx"), { path: "e", folder: true }, text("e/3"), text("e/4")), 2)) all.push(entry);
  expect(all.map(({ path }) => path)).toEqual(["d", "d/1", "d/pipe", "d/2\nx", "e", "e"]);
  await save(listed(all.at(-1) as ArchiveEntry, { path: "a", leftOut: "Two\nlines." }));
  expect(read("left-out.txt")).toBe("e: More than 2 files. Everything after e was left out.\na: Two_lines.\n");
});

it("keeps only links that cannot lead out of the folder, whatever other links they pass", async () => {
  mkdirSync(at("a/b"), { recursive: true });
  const targets = { "a/b/up": "../..", "a/b/out": "../../..", "a/b/beside": "../c", "a/b/through": "up/../../x", "top": "..", "own": "a/b", "dot": "./a", "absolute": root, "odd": "a\\b" };
  for (const [path, target] of Object.entries(targets)) symlinkSync(target, at(path));
  const links: Record<string, string> = {};
  const out: string[] = [];
  for await (const entry of entriesOf(walk(root), "")) {
    if ("link" in entry) links[entry.path] = entry.link;
    if ("leftOut" in entry) out.push(entry.path);
  }
  expect(links).toEqual({ "a/b/up": "../..", "a/b/beside": "../c", own: "a/b", dot: "./a", odd: "a_b" });
  expect(out.toSorted()).toEqual(["a/b/out", "a/b/through", "absolute", "top"]);
});

it("makes names that every program can unpack, and never gives two the same", async () => {
  expect(await pathsOf(entriesOf(walked(
    ["a\\b.txt", "file"], ["a_b.txt", "file"], ["a_b (2).txt", "file"], [Buffer.from([0x61, 0xff]), "file"], [".x\\", "file"], [".x_", "file"], ["C:d", "file"],
    ["f\\", "folder"], ["f\\/1", "file"], ["f_", "folder"], ["f_/1", "file"], ["f_/a:b", "file"],
  ), "w"))).toEqual(["w/a_b.txt", "w/a_b (2).txt", "w/a_b (2) (2).txt", "w/a_", "w/.x_", "w/.x_ (2)", "w/C:d", "w/f_", "w/f_/1", "w/f_ (2)", "w/f_ (2)/1", "w/f_ (2)/a:b"]);
  // Many names that only differ in what is not text do not take longer and longer.
  const odd = Array.from({ length: 50_000 }, (_, i): [Buffer, "file"] => [Buffer.from([0x80 + (i & 63), 0x80 + ((i >> 6) & 63), 0x80 + (i >> 12)]), "file"]);
  const start = performance.now();
  expect(new Set(await pathsOf(entriesOf(walked(...odd), ""))).size).toBe(50_000);
  expect(performance.now() - start).toBeLessThan(5000);
  // At the top it would pass for the letter of a disk, which no archive may name.
  put("C:d", "text");
  await save(entriesOf(walk(root), ""));
  expect(names()).toEqual(["C_d"]);
});

it("takes a file from before 1970, which has no date in an archive", async () => {
  put("old");
  utimesSync(at("old"), -1e9, -1e9);
  await save(entriesOf(walk(root), ""));
  expect(unzip("-t", zip)).toContain("No errors detected");
});

it("holds more files than old archives could count", { timeout: 60_000 }, async () => {
  async function* many() { for (let i = 0; i < 70_000; i++) yield { path: `many/${i}`, text: "" }; }
  await save(many());
  expect(names()).toHaveLength(70_000);
  expect(unzip("-tq", zip)).toContain("No errors detected");
});

it("gives the true size of a file of more than 4 GB", { timeout: 180_000 }, async () => {
  put("large", "");
  truncateSync(at("large"), 4_500_000_000);
  put("next");
  await save(entriesOf(walk(root), ""));
  expect(unzip("-Zl", zip)).toMatch(/ 4500000000 .* large\n/);
  expect(read("next")).toBe("next");
});

it("reads no further than somebody takes it, one file at a time, and closes everything when it is called off", async () => {
  for (let i = 0; i < 50; i++) { put(`deep/er/${i}`, crypto.getRandomValues(Buffer.alloc(60_000))); mkdirSync(at(`deep/er/f${i}`)); }
  const before = openFiles();
  let given = 0;
  async function* counted() { for await (const entry of entriesOf(walk(root), "")) { given++; yield entry; } }
  const packing = writeArchive(counted(), never);
  await new Promise((done) => { packing.once("readable", done); });
  let last = -1;
  await expect.poll(() => { const same = given === last; last = given; return same; }, { interval: 200 }).toBe(true);
  expect(given).toBeLessThan(80);
  // The root, two folders, and one file or folder.
  expect(openFiles()).toBeLessThanOrEqual(before + 4);
  packing.destroy();
  await expect.poll(openFiles, { timeout: 1000 }).toBe(before);

  const stop = new AbortController();
  const stopped = writeArchive(entriesOf(walk(root), ""), stop.signal);
  const got = expect(buffer(stopped)).rejects.toMatchObject({ name: "AbortError" });
  stop.abort();
  await got;
  await expect.poll(openFiles, { timeout: 1000 }).toBe(before);
});

it("does not pile up folders while nobody takes it", async () => {
  let given = 0;
  async function* many(): AsyncGenerator<ArchiveEntry> { for (; given < 20_000; given++) yield { path: `f${given}`, folder: true }; }
  const packing = writeArchive(many(), never);
  let last = -1;
  await expect.poll(() => { const same = given > 0 && given === last; last = given; return same; }, { interval: 200 }).toBe(true);
  expect(given).toBeLessThan(5000);
  packing.destroy();
});

it("goes on after a file that cannot be read to its end", async () => {
  put("bad", Buffer.alloc(200_000, "x"));
  put("next");
  async function* breaking() {
    for await (const entry of entriesOf(walk(root), "")) {
      yield entry.path !== "bad" || !("file" in entry) ? entry : { ...entry, file: new Proxy(entry.file, { get: (file, key) => (key === "read"
        ? async (into: Buffer, offset: number, length: number | null, from: number) => { if (from) throw Object.assign(new Error("EIO: i/o error"), { code: "EIO" }); return file.read(into, offset, length, from); }
        : Reflect.get(file, key, file)) }) };
    }
  }
  await save(breaking());
  expect(unzip("-t", zip)).toContain("No errors detected");
  expect(read("next")).toBe("next");
  expect(read("bad")).toHaveLength(65_536);
  expect(read("left-out.txt")).toBe("bad: It could not be read to its end (EIO). What was read of it is here.\n");
});

it("never passes for whole when what it packs fails", async () => {
  async function* failing(): AsyncGenerator<ArchiveEntry> { yield { path: "a", text: "a" }; throw new Error("The disk is gone."); }
  await expect(save(failing())).rejects.toThrow("The disk is gone.");
  // Such a name would lead out of the folder it is unpacked in.
  await expect(save(listed({ path: "../a", text: "a" }))).rejects.toThrow("invalid relative path");
  // Nobody listens yet. It must not end the server.
  const alone = writeArchive(failing(), never);
  await vi.waitFor(() => expect(alone.destroyed).toBe(true));
});

it("packs for two people at a time, and once for each", () => {
  const places = new ArchivePlaces();
  const ada = places.take("ada");
  expect(() => places.take("ada")).toThrow("Another download is being packed for you. Wait until it is done, or cancel it in your browser.");
  places.take("bob");
  expect(() => places.take("ada")).toThrow("Another download is being packed for you.");
  expect(() => places.take("eve")).toThrow("The server is packing two downloads for other people. Try again in a few minutes.");
  ada.free();
  const again = places.take("ada");
  // A place given back twice does not give back the next one.
  ada.free();
  expect(() => places.take("ada")).toThrow("Another download is being packed for you.");
  again.free();
  places.take("eve");
});

it("does not share its places with another server in the same process", () => {
  const [one, other] = [{ spaces: {} as UserSpaces }, { spaces: {} as UserSpaces }];
  archivesOf(one).places.take("ada");
  expect(() => archivesOf(one).places.take("ada")).toThrow();
  archivesOf(other).places.take("ada");
});

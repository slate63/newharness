import { execFileSync } from "node:child_process";
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, readlinkSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { gzipSync } from "node:zlib";
import { afterAll, afterEach, beforeEach, describe, expect, it } from "vitest";
import { linkMode, pax, tar, tarEnd, tarEntry, tarHeader, zip } from "../../../../tests/fixtures/archives.ts";
import { type ArchiveKind, archiveKind, unpack, type UnpackLimits } from "./unpack.ts";

const base = mkdtempSync(join(tmpdir(), "nh-unpack-"));
afterAll(() => rmSync(base, { recursive: true, force: true }));
let dir: string;
let into: string;
let count = 0;
beforeEach(() => { dir = join(base, String(count++)); mkdirSync(join(dir, "places"), { recursive: true }); into = join(dir, "places/w.new"); });
afterEach(() => rmSync(dir, { recursive: true, force: true }));

const limits: UnpackLimits = { entries: 100_000, bytes: 100e6, ms: 60_000 };
const open = (kind: ArchiveKind, bytes: Buffer | Buffer[], change: Partial<UnpackLimits> = {}, options: Partial<Parameters<typeof unpack>[4]> = {}) => {
  const archive = join(dir, "archive");
  for (const [index, part] of [bytes].flat().entries()) writeFileSync(archive, part, { flag: index ? "a" : "w" });
  return unpack(archive, kind, into, { ...limits, ...change }, { signal: new AbortController().signal, ...options });
};
const text = (path: string) => readFileSync(join(into, path), "utf8");
/** Everything below the folder that holds all of this test. */
const everything = () => readdirSync(dir, { recursive: true }).map(String).sort();
/** It is refused with these words, and there is nothing new anywhere. */
async function refused(kind: ArchiveKind, bytes: Buffer | Buffer[], message: string | RegExp, change: Partial<UnpackLimits> = {}) {
  await expect(open(kind, bytes, change)).rejects.toMatchObject({ code: "invalid", message: typeof message === "string" ? message : expect.stringMatching(message) });
  expect(everything()).toEqual(["archive", "places"]);
}
const outside = (name: string) => `This archive holds a file that would land outside the workspace (${name}), so nothing was unpacked.`;
const damaged = "The archive could not be unpacked: it is damaged or not complete.";
const tooMany = /^This archive holds more than 100,000 files\. Leave out folders such as node_modules and try again\.$/;
const tooLarge = "Unpacked, that is larger than a workspace may be (0.1 GB).";
const badName = /^This archive holds a name that cannot be used here \(.{1,210}\), so nothing was unpacked\.$/s;

describe("what kind of archive a name says", () => {
  it("knows the endings, however they are written", () => {
    expect(["a.zip", "A.ZIP", "a.tar", "a.tar.gz", "a.b.TGZ", "a.tar.bz2", "a.tar.xz"].map(archiveKind)).toEqual(["zip", "zip", "tar", "tar.gz", "tar.gz", "tar.bz2", "tar.xz"]);
    expect(["a.rar", "zip", "a.gz", "a.zip.exe", ""].map(archiveKind)).toEqual([undefined, undefined, undefined, undefined, undefined]);
  });
});

describe("an ordinary archive", () => {
  const project = [
    { name: "project/", type: "5", mode: 0o755 }, { name: "project/._a", content: "mac" }, { name: "__MACOSX/project/x", content: "mac" }, { name: "project/a.txt", content: "first" },
    { name: "./project/run.sh", content: "#!/bin/sh\n", mode: 0o6755 }, { name: "project/in//deep/b.txt", content: "b", mode: 0o600 }, { name: "project/a.txt", content: "second" }, { name: "project/empty/", type: "5" },
  ];
  it("of one folder becomes what is in that folder", async () => {
    expect(await open("tar.gz", gzipSync(tar(...project)))).toMatchObject({ leftOut: 0 });
    expect(readdirSync(into).sort()).toEqual(["a.txt", "empty", "in", "run.sh"]);
    expect([text("a.txt"), text("in/deep/b.txt")]).toEqual(["second", "b"]);
    expect([statSync(join(into, "run.sh")).mode & 0o7777, statSync(join(into, "in/deep/b.txt")).mode & 0o7777]).toEqual([0o755, 0o644]);
    expect(readdirSync(join(dir, "places"))).toEqual(["w.new"]);
  });
  it("of several things stays as it is", async () => {
    const all = await open("zip", zip({ name: "a/x", content: "1" }, { name: "b.txt", content: Buffer.alloc(200_000, "long ") }, { name: "stored", content: "22", store: true }, { name: "a\\y", content: "3" }, { name: "empty/" }));
    expect(all).toEqual({ files: 4, bytes: 200_004, leftOut: 0 });
    expect([text("a/x"), text("a/y"), text("stored"), text("b.txt").length]).toEqual(["1", "3", "22", 200_000]);
    expect(lstatSync(join(into, "empty")).isDirectory()).toBe(true);
  });
  it("keeps names that are long, or not plain letters", async () => {
    const long = `${"d".repeat(90)}/${"é".repeat(60)}.txt`;
    await open("tar", tar({ name: "././@LongLink", type: "L", content: `${long}\0` }, { name: "cut", content: "gnu" }, pax({ path: "ü/日本.txt", mtime: "1.5" }), { name: "x", content: "pax" }, { name: Buffer.from([0x63, 0xe9]), content: "old" }));
    expect([text(long), text("ü/日本.txt")]).toEqual(["gnu", "pax"]);
    expect(text("cé")).toBe("old");
  });
  it("may be one that other programs made", async () => {
    const from = join(dir, "from");
    mkdirSync(join(from, "p/src"), { recursive: true });
    writeFileSync(join(from, "p/src/a.txt"), "text ".repeat(5000));
    writeFileSync(join(from, "p/run"), "x", { mode: 0o755 });
    symlinkSync("src/a.txt", join(from, "p/link"));
    execFileSync("tar", ["-czf", join(dir, "made.tar.gz"), "-C", from, "p"]);
    execFileSync("zip", ["-q", "-r", "-y", join(dir, "made.zip"), "p"], { cwd: from });
    for (const [name, kind] of [["made.tar.gz", "tar.gz"], ["made.zip", "zip"]] as const) {
      expect(await unpack(join(dir, name), kind, into, limits, { signal: new AbortController().signal })).toEqual({ files: 2, bytes: 25_001, leftOut: 0 });
      expect([text("src/a.txt").length, readlinkSync(join(into, "link")), statSync(join(into, "run")).mode & 0o777]).toEqual([25_000, "src/a.txt", 0o755]);
      rmSync(into, { recursive: true });
    }
  });
  it("is never put where something is already", async () => {
    mkdirSync(into);
    writeFileSync(join(into, "mine"), "mine");
    await expect(open("tar", tar({ name: "a", content: "a" }))).rejects.toMatchObject({ code: "EEXIST" });
    expect(readdirSync(into)).toEqual(["mine"]);
  });
});

describe("a hostile archive", () => {
  it.each(["../x", "a/../../x", "a/..", "/x", "/etc/passwd"])("with the name %s is refused as a whole", async (name) => {
    await refused("tar", tar({ name: "good", content: "g" }, { name, content: "bad" }), outside(name));
    await refused("zip", zip({ name: "good", content: "g" }, { name, content: "bad" }), outside(name));
  });
  it("that steps out with the separators of Windows is refused", () => refused("zip", zip({ name: "good" }, { name: "..\\x", content: "bad" }), outside("../x")));
  it("that steps out in the name of a link, a folder or a device is refused", async () => {
    for (const type of ["1", "2", "3", "5", "6"]) await refused("tar", tar({ name: "../x", type, link: "a" }), outside("../x"));
  });
  it("with a zero byte in a name is refused", async () => {
    await refused("zip", zip({ name: "a\0b", content: "x" }), badName);
    await refused("tar", tar(pax({ path: "a\0b" }), { name: "a", content: "x" }), badName);
  });
  it("with a path of 1,001 bytes is refused, and one of 1,000 is not", async () => {
    const path = (length: number) => `${"a/".repeat(length)}`.slice(0, length - 1).concat("b");
    await refused("zip", zip({ name: path(1001), content: "x" }), badName);
    expect(await open("zip", zip({ name: path(1000), content: "x" }))).toMatchObject({ files: 1 });
  });
  it("with a name that no disk takes is refused", () => refused("tar", tar(pax({ path: "n".repeat(300) }), { name: "a", content: "x" }), badName));
  it("cannot write through a link of its own", async () => {
    const away = join(dir, "away");
    mkdirSync(away);
    for (const [kind, bytes] of [["tar", tar({ name: "k", content: "k" }, { name: "etc", type: "2", link: away }, { name: "etc/passwd", content: "bad" })], ["zip", zip({ name: "k", content: "k" }, { name: "etc", content: away, mode: linkMode }, { name: "etc/passwd", content: "bad" })]] as const) {
      await open(kind, bytes);
      expect(readdirSync(away)).toEqual([]);
      expect([lstatSync(join(into, "etc")).isDirectory(), text("etc/passwd")]).toEqual([true, "bad"]);
      rmSync(into, { recursive: true });
    }
    // The link stays inside, and what comes before it lies below its name.
    await open("tar", tar({ name: "real/a", content: "a" }, { name: "p/l", type: "2", link: "../real/a" }, { name: "p/f", content: "f" }, { name: "p", type: "2", link: "real" }, { name: "k", content: "k" }));
    expect([readlinkSync(join(into, "p")), readdirSync(join(into, "real"))]).toEqual(["real", ["a"]]);
  });
  it("leaves out links that lead out, and counts them", async () => {
    const targets = ["../../x", "..", "/etc/passwd", "a/../..", `${"a/".repeat(600)}b`, ""];
    const links = targets.flatMap((link, index) => (link.length > 100 ? [pax({ linkpath: link })] : []).concat({ name: `l${index}`, type: "2", link: link.slice(0, 100) } as never));
    expect(await open("tar", tar({ name: "k", content: "k" }, { name: "d/in", type: "2", link: "../k" }, ...links))).toEqual({ files: 1, bytes: 1, leftOut: targets.length });
    expect(readdirSync(into).sort()).toEqual(["d", "k"]);
    expect(text("d/in")).toBe("k");
    rmSync(into, { recursive: true });
    expect(await open("zip", zip({ name: "k", content: "k" }, ...targets.map((content, index) => ({ name: `l${index}`, content, mode: linkMode }))))).toMatchObject({ leftOut: targets.length });
  });
  it("cannot lead out by links that each stay inside when read alone", async () => {
    // d/e/up is the top folder, so a step up from there is already outside.
    expect(await open("tar", tar({ name: "d/e/f", content: "f" }, { name: "k", content: "k" }, { name: "d/e/up", type: "2", link: "../.." }, { name: "out", type: "2", link: "d/e/up/../.." }))).toMatchObject({ leftOut: 1 });
    expect(readdirSync(into).sort()).toEqual(["d", "k"]);
  });
  it("cannot lead out by a link that counted on the one folder around everything", async () => {
    expect(await open("tar", tar({ name: "p/k", content: "k" }, { name: "p/bad", type: "2", link: "../p/k" }, { name: "p/good", type: "2", link: "k" }))).toMatchObject({ leftOut: 1 });
    expect(readdirSync(into).sort()).toEqual(["good", "k"]);
  });
  it("makes no hard link, device or pipe, and counts them", async () => {
    const special = ["1", "3", "4", "6", "S"].map((type, index) => ({ name: `s${index}`, type, link: "/etc/passwd" }));
    expect(await open("tar", tar({ name: "k", content: "k" }, ...special, { name: "last", content: "l" }))).toMatchObject({ files: 2, leftOut: special.length });
    expect(readdirSync(into).sort()).toEqual(["k", "last"]);
    rmSync(into, { recursive: true });
    expect(await open("zip", zip({ name: "k", content: "k" }, { name: "pipe", mode: 0o010644 }, { name: "device", mode: 0o020644 }))).toMatchObject({ files: 1, leftOut: 2 });
  });
  it("cannot hide a file behind the name of one that is being written", async () => {
    expect(await open("tar", tar({ name: "k", content: "k" }, { name: ".nh-0123456789ab.tmp/x", content: "x" }))).toMatchObject({ leftOut: 1 });
    expect(readdirSync(into)).toEqual(["k"]);
  });
  it("whose names differ only by case or by the form of a letter puts nothing elsewhere", async () => {
    const away = join(dir, "away");
    mkdirSync(away);
    const names = ["Dir/a", "dir/b", "caf\u00e9/a", "cafe\u0301/b"];
    await open("tar", tar({ name: "k", content: "k" }, { name: "DIR", type: "2", link: away }, { name: "D\u0131r", type: "2", link: "." }, ...names.map((name) => ({ name, content: name }))));
    expect(readdirSync(away)).toEqual([]);
    for (const name of names) expect(text(name)).toBe(name);
    rmSync(into, { recursive: true });
    // The link comes last, so on a disk that takes the two for one it is the folder's place that is asked for.
    await open("tar", tar({ name: "k", content: "k" }, { name: "caf\u00e9/a", content: "a" }, { name: "CAF\u00c9", type: "2", link: away }, { name: "CAFE\u0301", type: "2", link: "k" }, { name: "Caf\u00e9/b", content: "b" }));
    expect(readdirSync(away)).toEqual([]);
    expect(text("Caf\u00e9/b")).toBe("b");
  });
  it("with a thing that takes the place of another keeps the last", async () => {
    await open("tar", tar({ name: "k", content: "k" }, { name: "a/b/c", content: "folder" }, { name: "a", content: "file" }, { name: "f", content: "file" }, { name: "f/g", content: "folder" }, { name: "l", type: "2", link: "k" }, { name: "l", content: "file" }));
    expect([text("a"), text("f/g"), text("l"), lstatSync(join(into, "l")).isFile()]).toEqual(["file", "folder", "file", true]);
  });
  it("with 100,001 entries is refused", async () => {
    const one = (index: number) => tarHeader({ name: `f${index}` });
    await refused("tar.gz", gzipSync(Buffer.concat([...Array.from({ length: 100_001 }, (_, index) => one(index)), tarEnd])), tooMany);
  }, 60_000);
  it("with entries that make nothing is refused as well", () => refused("tar.gz", gzipSync(Buffer.concat([Buffer.concat(Array.from({ length: 100_001 }, () => tarHeader({ name: "._a" }))), tarEnd])), tooMany), 60_000);
  it("with folders that only its paths name is refused", async () => {
    const paths = Array.from({ length: 30 }, (_, index) => ({ name: `${index}/${"a/".repeat(400)}x` }));
    await refused("zip", zip(...paths), /^This archive holds more than 10,000 files\./, { entries: 10_000 });
    // A folder counts once, when it is made: 401 folders and 30 files.
    expect(await open("zip", zip(...paths.map((_, index) => ({ name: `${"a/".repeat(400)}${index}` })), { name: "a/" }), { entries: 431 })).toMatchObject({ files: 30 });
  }, 60_000);
  it("that says 10 bytes and holds far more is refused, whatever it says", async () => {
    await refused("zip", zip({ name: "a", content: Buffer.alloc(50_000_000), claims: 10 }), damaged);
    await refused("zip", zip({ name: "a", content: Buffer.alloc(150_000_000) }), tooLarge);
  }, 60_000);
  it("of 10 GB of zeros ends at the limit", async () => {
    let room = 0;
    let most = 0;
    const zeros = gzipSync(Buffer.alloc(64 * 1024 * 1024));
    const bomb = [gzipSync(tarHeader({ name: "bomb", size: 10 * 1024 ** 3 })), ...Array.from({ length: 160 }, () => zeros)];
    const watch = setInterval(() => { most = Math.max(most, statSync(join(into, "bomb"), { throwIfNoEntry: false })?.size ?? 0); }, 5);
    try { await expect(open("tar.gz", bomb, {}, { room: async (bytes) => { room += bytes; } })).rejects.toMatchObject({ message: tooLarge }); } finally { clearInterval(watch); }
    expect(most).toBeLessThanOrEqual(limits.bytes);
    expect(room).toBeLessThanOrEqual(limits.bytes);
    expect(everything()).toEqual(["archive", "places"]);
  }, 60_000);
  it("of zeros that belong to nothing ends as well", async () => {
    const zeros = gzipSync(Buffer.alloc(64 * 1024 * 1024));
    await refused("tar.gz", [gzipSync(tar({ name: "a", content: "a" })), zeros, zeros, zeros], tooLarge);
    await refused("tar.gz", [gzipSync(tarHeader({ name: "._a", size: 10 * 1024 ** 3 })), zeros, zeros, zeros], tooLarge);
  }, 60_000);
  it("with 2 MB said of one entry is refused before they are read", async () => {
    // Only the header is there: whoever read on would find the archive cut off.
    for (const type of ["L", "K", "x"]) await refused("tar", tarHeader({ name: "long", type, size: 2_000_000 }), "This archive says more than 1 MB about one of its files, so nothing was unpacked.");
  });
  it("with a password says so", () => refused("zip", zip({ name: "a", content: "a", flags: 1 }), "This .zip has a password. Unpack it and upload it without one."));
  it("packed in an unusual way says so", () => refused("zip", zip({ name: "a", content: "a", method: 9 }), "This .zip is packed in a way that cannot be opened here. Pack it again as an ordinary .zip or a .tar.gz file."));
});

describe("an archive that is damaged", () => {
  const good = tar({ name: "a", content: "x".repeat(3000) }, { name: "b", content: "b" });
  const packed = zip({ name: "a", content: "x".repeat(3000) }, { name: "b", content: "b" });
  it.each<[string, ArchiveKind, Buffer]>([
    ["is empty", "tar", Buffer.alloc(0)], ["is an empty .zip", "zip", Buffer.alloc(0)], ["ends in a file", "tar", good.subarray(0, 1000)], ["ends between two files", "tar", tarEntry({ name: "a", content: "a" })],
    ["is something else", "tar", Buffer.alloc(2000, "text")], ["is not packed", "tar.gz", good], ["is cut off when packed", "tar.gz", gzipSync(good).subarray(0, -9)], ["is a .zip cut off", "zip", packed.subarray(0, -30)],
    ["has a wrong size", "tar", tar({ name: "a", content: "a", size: 5000 })], ["has a wrong checksum", "zip", zip({ name: "a", content: "a", crc: 5 })], ["leads its list elsewhere", "zip", Buffer.concat([Buffer.alloc(40), packed])],
  ])("%s", (_name, kind, bytes) => refused(kind, bytes, damaged));
  it("is told from one of which something is only different", async () => { expect(await open("tar", good)).toMatchObject({ files: 2 }); });
});

describe("an unpacking that is stopped", () => {
  const large = gzipSync(tar(...Array.from({ length: 3000 }, (_, index) => ({ name: `f${index}`, content: Buffer.alloc(20_000) }))));
  it("in the middle leaves nothing", async () => {
    const stop = new AbortController();
    const unpacking = open("tar.gz", large, {}, { signal: stop.signal });
    await expect.poll(() => existsSync(join(into, "f3")), { interval: 1 }).toBe(true);
    stop.abort();
    await expect(unpacking).rejects.toMatchObject({ code: "unavailable", message: "This was stopped, so nothing was unpacked." });
    expect(everything()).toEqual(["archive", "places"]);
  });
  it("before it began does nothing", async () => {
    await expect(open("tar.gz", large, {}, { signal: AbortSignal.abort() })).rejects.toMatchObject({ code: "unavailable" });
    expect(everything()).toEqual(["archive", "places"]);
  });
  it("when its time is over says so", () => refused("tar.gz", large, /^This took too long, so nothing was unpacked\./, { ms: 1 }));
  it("for want of room gives that reason, and asks before the first byte", async () => {
    const asked: number[] = [];
    const full = new Error("Your data takes too much.");
    await expect(open("tar.gz", large, {}, { room: async (bytes) => { asked.push(bytes); expect(readdirSync(into)).toEqual([]); throw full; } })).rejects.toBe(full);
    expect(asked).toEqual([64 * 1024 * 1024]);
    expect(everything()).toEqual(["archive", "places"]);
  });
  it("asks for room again after every 64 MB", async () => {
    const asked: number[] = [];
    await open("tar", tar({ name: "a", content: Buffer.alloc(70_000_000) }), {}, { room: async (bytes) => { asked.push(bytes); } });
    expect(asked).toEqual([64 * 1024 * 1024, limits.bytes - 64 * 1024 * 1024]);
  });
});

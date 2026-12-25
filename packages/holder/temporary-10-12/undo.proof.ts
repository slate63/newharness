import { execFileSync, fork } from "node:child_process";
import { appendFileSync, chmodSync, existsSync, linkSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, renameSync, rmSync, statSync, symlinkSync, truncateSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { openFiles } from "@newharness/core/workspace/files";
import type { FrameWire } from "@newharness/nethelper";
import type { FromHolder, HolderCall } from "@newharness/protocol/holder";
import { makeIdentity } from "@newharness/protocol/holder-channel";
import { CallLog, canPutBack, FolderUndo, forgetUndo, Holder, type HolderOptions, type PutBackPlan, type Question } from "../src/index.ts";
import { held } from "./held.ts";
import { Side, wires } from "./made-up.ts";
import { fill, Folder, numbers, picture, sha, temporaries } from "./work.ts";

const windows = process.platform === "win32", mac = process.platform === "darwin";
let base: string, root: string, store: string, f: Folder;
beforeEach(() => { base = realpathSync.native(mkdtempSync(join(tmpdir(), "nh-undo-"))); root = join(base, "linked"); store = join(base, "app", "undo"); mkdirSync(root); f = new Folder(root, store); });
afterEach(() => { vi.useRealTimers(); rmSync(base, { recursive: true, force: true, maxRetries: 10 }); });
const text = (path: string) => readFileSync(join(root, path), "utf8");
const put = (path: string, what: string) => { mkdirSync(join(root, path, ".."), { recursive: true }); writeFileSync(join(root, path), what); };
const turn = (event: string, more = {}) => f.does({ do: "turn", eventId: event }, more);
const place = (id = "f1") => join(store, sha(id));
const said = (...words: unknown[]) => console.log(`${process.platform}:`, ...words);
const all = { changed: [], failed: [], stay: [] };

const killed = async (file: string, args: string[], after: number | undefined) => {
  const child = fork(join(import.meta.dirname, file), args, { execArgv: [], stdio: ["ignore", "ignore", "pipe", "ipc"] }); let wrong = "", done = false; child.stderr?.on("data", (d) => { wrong += String(d); });
  const over = new Promise<NodeJS.Signals | null>((end) => { child.once("exit", (_, signal) => { end(signal); }); }); child.on("message", (m) => { if (m === "done") done = true; if (m === "go" && after !== undefined) setTimeout(() => child.kill("SIGKILL"), after); });
  const signal = await over; if (signal !== "SIGKILL" && !done) throw new Error(`It ended by itself: ${wrong}`); return done;
};

describe.skipIf(windows)("putting back", () => {
  it("50 random changes and then all, 60 times", async () => {
    const kinds: Record<string, number> = {}; let changes = 0;
    for (let seed = 1; seed <= 60; seed++) {
      const home = join(base, `s${seed}`), random = numbers(seed); mkdirSync(home); fill(home, random);
      const own = new Folder(home, store, `s${seed}`), before = picture(home);
      for (let done = 0, tries = 0; done < 50 && tries < 1000; tries++) {
        const kind = await own.random(random, { conversation: `c${Math.floor(random() * 3)}` }); kinds[kind] = (kinds[kind] ?? 0) + 1;
        if (!kind.startsWith("refused") && kind !== "none") { done++; changes++; }
        if (random() < 0.05) own.again();
      }
      expect(picture(home)).not.toEqual(before);
      const done = await own.back("all");
      expect({ seed, ...done, restored: 0, now: picture(home) }).toEqual({ seed, ...all, restored: 0, now: before });
      expect(await own.back("all")).toEqual({ restored: [], ...all }); expect(canPutBack(store, `s${seed}`).all).toBe(false);
    }
    said("changes in 60 folders", changes, JSON.stringify(kinds));
  }, 900_000);
  it("the last turn, message by message, and going back to a message for the server, 30 times", async () => {
    for (let seed = 101; seed <= 130; seed++) {
      const home = join(base, `s${seed}`), random = numbers(seed); mkdirSync(home); fill(home, random);
      f = new Folder(home, store, `s${seed}`); const pictures: string[][] = [];
      for (let t = 0; t < 8; t++) { pictures.push(picture(home)); await turn(`e${t}`); await turn(`e${t}`); for (let i = 0; i < 6; i++) await f.random(random); if (random() < 0.3) f.again(); }
      const to = Math.floor(random() * 8), what: HolderCall = { do: "rewind", eventId: `e${to}` };
      const plan = await f.does(what, { onlyPlan: true }) as PutBackPlan; expect(plan.changed).toEqual([]); expect(plan.failed).toEqual([]);
      if (seed % 2) { await f.does(what, { agreed: plan.mark }); expect({ seed, to, now: picture(home) }).toEqual({ seed, to, now: pictures[to] }); }
      else for (let t = 7; t >= 0; t--) {
        // A message for which nothing changed is passed over.
        if (JSON.stringify(picture(home)) === JSON.stringify(pictures[t])) { if (!canPutBack(store, `s${seed}`).turn) break; }
        await f.back("turn"); if (!pictures.slice(0, t + 1).some((each) => JSON.stringify(each) === JSON.stringify(picture(home)))) throw new Error(`${seed} ${t}: this was never so`);
      }
      const left = await f.back("all"); expect({ seed, ...left, restored: 0 }).toEqual({ seed, ...all, restored: 0 }); expect(picture(home)).toEqual(pictures[0]);
    }
  }, 900_000);
  it("one file, one call and its undo, a file that was moved, and rights", async () => {
    put("a", "one"); chmodSync(join(root, "a"), 0o750); put("b", "b");
    await f.write("a", "two", { id: "w1" }); await f.write("b", "b2", { id: "w2" }); await f.write("a", "three", { id: "w3" });
    expect(canPutBack(store, "f1")).toEqual({ calls: ["w1", "w2", "w3"], turn: true, all: true });
    expect(await f.back({ call: "w3" })).toEqual({ restored: ["a"], ...all }); expect(text("a")).toBe("two");
    const again = canPutBack(store, "f1").calls.find((id) => id.startsWith("p")) as string;
    expect((await f.back({ call: again })).restored).toEqual(["a"]); expect(text("a")).toBe("three");
    await f.move("a", "deep/er/c"); await f.write("deep/er/c", "four"); chmodSync(join(root, "deep/er/c"), 0o750);
    expect((await f.back({ path: "a" })).changed).toEqual([]); expect(text("a")).toBe("one"); expect(statSync(join(root, "a")).mode & 0o777).toBe(0o750); expect(text("b")).toBe("b2"); expect(existsSync(join(root, "deep"))).toBe(false);
    await f.remove("a"); expect(existsSync(join(root, "a"))).toBe(false); await f.back({ path: "a" }); expect(text("a")).toBe("one"); expect(statSync(join(root, "a")).mode & 0o777).toBe(0o750);
    expect((await f.back("all")).restored).toEqual(["b"]); expect(picture(root).map((line) => line.split(" ")[1])).toEqual(["a", "b"]);
  });
  it("names what somebody else changed and leaves it, until exactly that is agreed to", async () => {
    for (const path of ["a", "b", "c", "m"]) put(path, path);
    for (const path of ["a", "b"]) await f.write(path, `${path} new`);
    await f.write("made/x", "x"); await f.move("m", "moved"); await f.remove("c");
    put("a", "mine"); put("made/y", "mine"); put("moved", "mine too"); put("c", "mine again");
    const first = await f.back("all");
    expect(first.restored).toEqual(expect.arrayContaining(["b", "made/x"])); expect(first.stay).toEqual(["made"]); expect(first.failed).toEqual([]);
    expect(first.changed.map(({ path }) => path).sort()).toEqual(["a", "c", "m", "moved"]); expect(first.changed.filter(({ why }) => why !== undefined).map(({ path }) => path)).toEqual(["m"]); expect(first.changed.find(({ path }) => path === "m")?.why).toContain("moved"); expect([text("a"), text("moved"), text("c"), text("made/y")]).toEqual(["mine", "mine too", "mine again", "mine"]); expect(existsSync(join(root, "m"))).toBe(false);
    const yes = first.changed.find(({ path }) => path === "a")?.yes as string;
    put("a", "mine, later"); const stale = await f.back("all", [yes, "1", "true", ""]); expect(text("a")).toBe("mine, later"); expect(stale.changed.length).toBe(4);
    const now = stale.changed.find(({ path }) => path === "a")?.yes as string; const forced = await f.back({ path: "a" }, [now]);
    expect(forced.restored).toEqual(["a"]); expect(text("a")).toBe("a"); expect([text("moved"), text("c")]).toEqual(["mine too", "mine again"]);
    // Also what was written over with a yes is kept.
    const call = canPutBack(store, "f1").calls.findLast((id) => id.startsWith("p")) as string; await f.back({ call }); expect(text("a")).toBe("mine, later");
    const rest = await f.back("all"); const last = await f.back("all", rest.changed.map(({ yes: each }) => each)); expect(last.changed).toEqual([]); expect([text("c"), text("m")]).toEqual(["c", "m"]);
    said("left", JSON.stringify(first.changed.map(({ path }) => path)));
  });
  it("putting back one's own putting back stays one's own, and theirs stays theirs", async () => {
    put("a", "one"); await f.write("a", "two", { id: "w1" }); await f.write("a", "three", { id: "w2" }); put("a", "mine");
    const yes = (await f.back({ call: "w2" })).changed[0]?.yes as string; await f.back({ call: "w2" }, [yes]); expect(text("a")).toBe("two"); const p = canPutBack(store, "f1").calls.at(-1) as string;
    await f.back({ call: p }); expect(text("a")).toBe("mine"); f.again(); expect((await f.back("all")).changed.length).toBe(1); expect(text("a")).toBe("mine");
    const q = canPutBack(store, "f1").calls.at(-1) as string; await f.back({ call: q }); expect(text("a")).toBe("two"); expect((await f.back("all")).changed).toEqual([]); expect(text("a")).toBe("one");
  });
  it("a folder that is away for a moment loses nothing", async () => {
    put("d/f", "old"); put("d/sub/g", "g"); await turn("e1"); await f.write("d/f", "new"); await f.write("d/n/m", "made"); await f.write("d/x", "made"); await f.remove("d/sub/g"); await f.write("top", "made");
    renameSync(join(root, "d"), join(root, "elsewhere")); const plan = await f.does({ do: "rewind", eventId: "e1" }, { onlyPlan: true }) as PutBackPlan; expect(plan.failed.map(({ path }) => path).sort()).toEqual(["d/f", "d/n/m", "d/sub/g", "d/x"]);
    const away = await f.back("all"); expect(away.restored).toEqual(["top"]); expect(away.changed).toEqual([]); expect(away.failed.map(({ path }) => path).sort()).toEqual(["d/f", "d/n", "d/n/m", "d/sub/g", "d/x"]); expect(existsSync(join(root, "d"))).toBe(false); said("away:", away.failed[0]?.why);
    f.again(); await f.back("all"); symlinkSync(join(root, "elsewhere"), join(root, "d")); expect((await f.back("all")).restored).toEqual([]); rmSync(join(root, "d")); put("d", "a file"); expect((await f.back("all")).restored).toEqual([]); expect(text("d")).toBe("a file"); rmSync(join(root, "d"));
    renameSync(join(root, "elsewhere"), join(root, "d")); f.again(); expect(await f.back("all")).toMatchObject(all); expect(picture(root).map((line) => line.split(" ")[1])).toEqual(["d", "d/f", "d/sub", "d/sub/g"]); expect([text("d/f"), text("d/sub/g")]).toEqual(["old", "g"]);
  });
  it.each(["before", "after"])("a folder that is away at the first start after a crash, %s the write", async (when) => {
    put("d/a", "old"); await killed("killed.ts", [root, store, "1", when === "before" ? "d-before" : "d-after"], undefined); expect(text("d/a")).toBe(when === "before" ? "old" : "new");
    renameSync(join(root, "d"), join(root, "gone")); f.again(); await turn("e"); const done = await f.back("all"); expect(done.restored).toEqual([]); expect(done.failed.map(({ path }) => path)).toEqual(["d/a"]); f.again(); await f.back("all"); expect(readFileSync(join(root, "gone", "a"), "utf8")).toBe(when === "before" ? "old" : "new");
    renameSync(join(root, "gone"), join(root, "d")); if (when === "after") f.again(); expect(await f.back("all")).toEqual({ restored: when === "before" ? [] : ["d/a"], ...all }); expect(text("d/a")).toBe("old");
  });
  it("a link in the place of a folder that was just made is not removed", async () => {
    mkdirSync(join(base, "theirs")); const by = { call: "n", ownerId: "u1", conversationId: "c1" };
    await expect(f.undo.change(openFiles(root, { caller: "model" }), by, { path: "n/x", base: null, after: { hash: sha("x"), bytes: 1 }, signal: new AbortController().signal }, async () => { rmSync(join(root, "n"), { recursive: true }); symlinkSync(join(base, "theirs"), join(root, "n")); throw new Error("stopped"); })).rejects.toThrow("stopped");
    expect(lstatSync(join(root, "n")).isSymbolicLink()).toBe(true); await f.back("all"); expect(lstatSync(join(root, "n")).isSymbolicLink()).toBe(true); expect(existsSync(join(base, "theirs"))).toBe(true);
    const failing = f.undo.change(openFiles(root, { caller: "model" }), by, { path: "q/x", base: null, after: { hash: sha("x"), bytes: 1 }, signal: new AbortController().signal }, async () => { throw new Error("stopped"); }); await expect(failing).rejects.toThrow("stopped"); expect(existsSync(join(root, "q"))).toBe(false);
  });
  it("one's own empty folder is not taken for one that was made while it was away", async () => {
    mkdirSync(join(root, "a", "sub"), { recursive: true }); renameSync(join(root, "a"), join(root, "b")); await f.write("a/sub/x", "x"); rmSync(join(root, "a"), { recursive: true }); renameSync(join(root, "b"), join(root, "a"));
    const inode = (path: string) => statSync(join(root, path)).ino; const mine = inode("a/sub"); const book = readFileSync(join(place(), "changes.jsonl"), "utf8"); const last = await f.back("all"); said("own folder: number", mine, "numbers in the book", JSON.stringify([...book.matchAll(/"inode":(\d+)/g)].map((each) => each[1])), "stays", JSON.stringify(last.stay), "there after it:", existsSync(join(root, "a/sub")));
    expect([last.restored, last.changed, last.failed.map(({ path }) => path), last.stay]).toEqual([[], [], ["a/sub/x"], ["a/sub", "a"]]); expect(picture(root)).toEqual(["folder a", "folder a/sub"]); expect(inode("a/sub")).toBe(mine); expect(canPutBack(store, "f1").all).toBe(true);
  });
  it("one's own empty folder is not removed after a sudden end either", async () => {
    mkdirSync(join(root, "d", "n"), { recursive: true }); await new Promise((next) => { setTimeout(next, 200); }); renameSync(join(root, "d"), join(root, "b")); await killed("killed.ts", [root, store, "1", "m-made"], undefined); expect(existsSync(join(root, "d", "n"))).toBe(true);
    rmSync(join(root, "d"), { recursive: true }); renameSync(join(root, "b"), join(root, "d")); f.again(); expect((await f.back("all")).restored).toEqual([]); expect(picture(root)).toEqual(["folder d", "folder d/n"]);
  });
  it("what was made in a folder is not taken for gone while another one has its name", async () => {
    mkdirSync(join(root, "d")); await f.write("d/x", "x"); await f.write("d/n/y", "y"); renameSync(join(root, "d"), join(root, "b")); await f.write("d/z", "z"); const during = await f.back("all"); said("another folder of the name:", JSON.stringify(during));
    expect(during.failed.map(({ path }) => path).sort()).toEqual(["d/n", "d/n/y", "d/x"]); expect(during.changed).toEqual([]); expect(existsSync(join(root, "d", "z"))).toBe(false);
    // The other one is gone by now, and still nothing is taken for done.
    expect(existsSync(join(root, "d"))).toBe(false); expect((await f.back("all")).failed.map(({ path }) => path).sort()).toEqual(["d/n", "d/n/y", "d/x"]);
    renameSync(join(root, "b"), join(root, "d")); const last = await f.back("all"); expect([last.changed, last.failed, last.stay]).toEqual([[], [], []]); expect(picture(root)).toEqual(["folder d"]);
  });
  it("names every file that waits for one yes, and a folder that was made again meanwhile", async () => {
    await f.write("a", "1"); await f.move("a", "b"); await f.write("a", "2"); put("b", "mine"); const { changed } = await f.back("all"); expect(changed.map(({ path }) => path).sort()).toEqual(["a", "b"]); expect(new Set(changed.map(({ yes }) => yes)).size).toBe(1); expect([text("a"), text("b")]).toEqual(["2", "mine"]);
    expect(changed.find(({ path }) => path === "b")?.why).toBeUndefined(); said("goes with it:", changed.find(({ path }) => path === "a")?.why); expect(changed.find(({ path }) => path === "a")?.why).toContain("b");
    // One yes is for all of it as it is now. When one of its files changes, that yes counts for none of them.
    const yes = changed[0]?.yes as string; put("a", "mine as well"); expect((await f.back("all", [yes])).restored).toEqual([]); expect([text("a"), text("b")]).toEqual(["mine as well", "mine"]);
    const now = (await f.back("all")).changed[0]?.yes as string; expect((await f.back("all", [now])).changed).toEqual([]); expect(existsSync(join(root, "a")) || existsSync(join(root, "b"))).toBe(false);
    const by = { call: "z", ownerId: "u1", conversationId: "c1" }, files = openFiles(root, { caller: "model" });
    await f.undo.change(files, by, { path: "n/m/x", base: null, after: { hash: sha("x"), bytes: 1 }, signal: new AbortController().signal }, async (made) => { rmSync(join(root, "n"), { recursive: true }); return files.writeBytes("n/m/x", Buffer.from("x"), { base: null, made }); });
    const last = await f.back({ call: "z" }), named = [...last.stay, ...last.failed.map(({ path }) => path)];
    // A disk can give the new folder the number of the old one. Then it goes. Otherwise it is named.
    said("made again:", JSON.stringify(last)); for (const path of ["n", "n/m"]) expect(!existsSync(join(root, path)) || named.includes(path)).toBe(true);
  });
  it("a person's empty folder that got the number of ours stays", async () => {
    let again = 0;
    for (let round = 0; round < 20; round++) {
      await f.write("r/x", "x"); const ours = statSync(join(root, "r")); rmSync(join(root, "r"), { recursive: true });
      const others: string[] = []; for (let k = 0; k < 200; k++) { mkdirSync(join(root, "r")); if (statSync(join(root, "r")).ino === ours.ino) break; const other = join(base, `other-${round}-${k}`); renameSync(join(root, "r"), other); others.push(other); }
      if (!existsSync(join(root, "r"))) mkdirSync(join(root, "r")); const theirs = statSync(join(root, "r")); if (theirs.ino === ours.ino) again++;
      const last = await f.back("all"); expect(last.stay).toEqual(["r"]); expect(last.restored).toEqual([]); expect(statSync(join(root, "r")).ino).toBe(theirs.ino); rmSync(join(root, "r"), { recursive: true }); for (const other of others) rmSync(other, { recursive: true });
    }
    said("a person's folder with the number of ours:", again, "of 20 rounds, all 20 stayed"); if (process.platform === "linux") expect(again).toBeGreaterThan(0);
  });
  it.runIf(process.platform === "linux")("on a disk that does not know when a folder was made, ours stays and is named", async () => {
    const disk = join(base, "old-disk"), image = join(base, "image"); mkdirSync(disk); writeFileSync(image, ""); truncateSync(image, 16 * 1024 * 1024); execFileSync("sudo", ["mkfs.ext4", "-q", "-I", "128", image]); execFileSync("sudo", ["mount", "-o", "loop", image, disk]);
    try {
      execFileSync("sudo", ["chown", String(process.getuid?.()), disk]); const place = join(disk, "linked"); mkdirSync(place); const g = new Folder(place, join(base, "app-old"));
      const stat = statSync(place); said("no time of making: birthtimeMs", stat.birthtimeMs, "ctimeMs", stat.ctimeMs, "here", statSync(root).birthtimeMs);
      await g.write("top", "1"); await g.write("m/x", "x"); await g.write("top", "2"); const last = await g.back("all"); said("there:", JSON.stringify(last)); expect(last.stay).toEqual(["m"]); expect([last.changed, last.failed]).toEqual([[], []]); expect(readdirSync(place)).toEqual(["m"]); expect(readdirSync(join(place, "m"))).toEqual([]); expect((await g.back("all")).stay).toEqual([]);
    } finally { execFileSync("sudo", ["umount", disk]); }
  });
  it("what one change costs", async () => {
    for (const depth of [0, 1, 3]) {
      const folder = Array.from({ length: depth }, (_, i) => `p${i}`).join("/"), at = folder ? `${folder}/x` : "x"; mkdirSync(join(root, folder), { recursive: true }); put(at, "old");
      const inner = openFiles(root, { caller: "model" }), counts: Record<string, number> = {}; const files = new Proxy(inner, { get: (target, name) => { const value = Reflect.get(target, name) as unknown; return typeof value === "function" ? (...given: unknown[]) => { counts[String(name)] = (counts[String(name)] ?? 0) + 1; return (value as (...all: unknown[]) => unknown).apply(target, given); } : value; } });
      const write = (text: string, old: string, through: typeof inner) => through.writeBytes(at, Buffer.from(text), { base: sha(old) }); const kept = (text: string, old: string, through: typeof inner) => f.undo.change(through, { call: "c", ownerId: "u1", conversationId: "c1" }, { path: at, base: sha(old), after: { hash: sha(text), bytes: text.length }, signal: new AbortController().signal }, () => write(text, old, through));
      await kept("t0", "old", files); const first = JSON.stringify(counts), total = Object.values(counts).reduce((a, b) => a + b, 0); let from = performance.now(); for (let i = 1; i <= 50; i++) await kept(`t${i}`, `t${i - 1}`, inner); const with50 = performance.now() - from;
      from = performance.now(); for (let i = 51; i <= 100; i++) await write(`t${i}`, `t${i - 1}`, inner); said("cost, folders above it", depth, "calls", total, first, "ms each with the undo", (with50 / 50).toFixed(2), "without", ((performance.now() - from) / 50).toFixed(2));
    }
  });
  it("what stands in the way is never touched, also with a yes", async () => {
    mkdirSync(join(base, "outside")); writeFileSync(join(base, "outside", "f"), "outside"); put("a", "a"); put("d/f", "f"); await f.write("a", "2"); await f.write("d/f", "2");
    rmSync(join(root, "a")); symlinkSync(join(base, "outside", "f"), join(root, "a")); renameSync(join(root, "d"), join(root, "was")); symlinkSync(join(base, "outside"), join(root, "d"));
    const done = await f.back("all"); expect(done.changed).toEqual([]); expect(done.failed.map(({ path }) => path).sort()).toEqual(["a", "d/f"]); expect(readFileSync(join(base, "outside", "f"), "utf8")).toBe("outside"); expect(lstatSync(join(root, "a")).isSymbolicLink()).toBe(true);
    said(JSON.stringify(done.failed));
  });
  it("another name for the same file does not change with it", async () => { put("a", "one"); linkSync(join(root, "a"), join(root, "same")); await f.write("a", "two"); await f.back("all"); expect([text("a"), text("same")]).toEqual(["one", "one"]); });
});

describe.skipIf(windows)("when the old content cannot be kept, nothing changes", () => {
  it("too large, unreadable", async () => {
    truncateSync(((path) => { writeFileSync(path, ""); return path; })(join(root, "big")), 64 * 1024 * 1024 + 1); put("none", "x"); const old = f.hash("none") as string; chmodSync(join(root, "none"), 0);
    const before = lstatSync(join(root, "big")).mtimeMs, base64 = f.hash("big") as string;
    for (const call of [{ do: "writeText", path: "/workspace/big", text: "x", base: base64 }, { do: "remove", path: "/workspace/big", base: base64 }] as HolderCall[]) { const error = await f.does(call).catch((each: unknown) => each); said((error as Error).message); expect(error).toMatchObject({ problem: "refused" }); }
    for (const call of [{ do: "writeText", path: "/workspace/none", text: "x", base: old }, { do: "remove", path: "/workspace/none", base: old }] as HolderCall[]) { const error = await f.does(call).catch((each: unknown) => each); said((error as Error).message); expect(error).toMatchObject({ fileCode: "EACCES" }); }
    expect(lstatSync(join(root, "big")).mtimeMs).toBe(before); expect(existsSync(join(root, "none"))).toBe(true); expect(canPutBack(store, "f1").all).toBe(false);
    await f.move("big", "big2"); expect((await f.back("all")).restored.sort()).toEqual(["big", "big2"]);
  });
  it("a full disk", async () => {
    const disk = join(base, "disk"); mkdirSync(disk); const random = numbers(5);
    if (mac) { execFileSync("hdiutil", ["create", "-quiet", "-size", "8m", "-fs", "HFS+", "-volname", "nh", join(base, "i.dmg")]); execFileSync("hdiutil", ["attach", "-quiet", "-nobrowse", "-mountpoint", disk, join(base, "i.dmg")]); }
    else execFileSync("sudo", ["mount", "-t", "tmpfs", "-o", `size=2m,uid=${process.getuid?.()}`, "tmpfs", disk]);
    try {
      const own = new Folder(root, join(disk, "undo")); let refused = 0, went = 0;
      for (let i = 0; i < 40; i++) { const bytes = Buffer.from(Array.from({ length: 400_000 }, () => Math.floor(random() * 256))); writeFileSync(join(root, `r${i}`), bytes); try { await own.write(`r${i}`, "new"); went++; expect(text(`r${i}`)).toBe("new"); } catch (error) { if (!refused++) said((error as Error).message); expect(error).toMatchObject({ problem: "unavailable" }); expect(readFileSync(join(root, `r${i}`)).equals(bytes)).toBe(true); } }
      expect(went).toBeGreaterThan(1); expect(refused).toBeGreaterThan(5);
      // Filled to the last byte, so that also the line does not fit.
      try { for (let i = 0; ; i++) writeFileSync(join(disk, `fill${i}`), Buffer.alloc(i < 40 ? 50_000 : 100)); } catch { /* Full. */ }
      put("small", "s"); let line = 0; for (let i = 0; i < 40; i++) try { await own.write("small", `${i}`.repeat(30)); } catch { line++; }
      own.again(); for (const each of readdirSync(disk)) if (each.startsWith("fill")) rmSync(join(disk, each));
      const done = await own.back("all"); expect({ ...done, restored: 0 }).toEqual({ ...all, restored: 0 }); expect(text("small")).toBe("s"); for (let i = 0; i < 40; i++) expect(statSync(join(root, `r${i}`)).size).toBe(400_000);
      said(`full disk: ${went} went, ${refused} refused; with no byte left ${line} of 40 refused`);
    } finally { if (mac) execFileSync("hdiutil", ["detach", "-quiet", "-force", disk]); else execFileSync("sudo", ["umount", disk]); }
  }, 300_000);
});

describe.skipIf(windows)("a sudden end", () => {
  it("between keeping and writing leaves the old file whole, and what was kept", async () => {
    put("a", "old"); await killed("killed.ts", [root, store, "1", "between"], undefined); expect(text("a")).toBe("old");
    const lines = readFileSync(join(place(), "changes.jsonl"), "utf8"); expect(lines).toContain(sha("old")); expect(readdirSync(join(place(), "kept"), { recursive: true }).some((name) => String(name).endsWith(sha("old").slice(2)))).toBe(true);
    f.again(); expect(await f.back("all")).toEqual({ restored: [], ...all }); await f.write("a", "new"); await f.back("all"); expect(text("a")).toBe("old");
  });
  it("between making a folder and writing that down: it stays and is named, and after that it goes", async () => {
    await killed("killed.ts", [root, store, "1", "mkdir"], undefined); expect(picture(root)).toEqual(["folder n", "folder n/m"]); const lines = readFileSync(join(place(), "changes.jsonl"), "utf8"); expect(lines).not.toContain('"made"');
    f.again(); const last = await f.back("all"); said("ended before it was written down:", JSON.stringify(last)); expect(last).toEqual({ restored: [], changed: [], failed: [], stay: ["n/m", "n"] }); expect(picture(root)).toEqual(["folder n", "folder n/m"]);
    rmSync(join(root, "n"), { recursive: true }); mkdirSync(join(root, "d")); f.again(); await killed("killed.ts", [root, store, "1", "m-made"], undefined); expect(picture(root)).toEqual(["folder d", "folder d/n"]);
    f.again(); expect((await f.back("all")).stay).toEqual([]); expect(picture(root)).toEqual(["folder d"]);
  });
  it.each([["changes", "work", 150], ["putting back", "back", 400]])("at a random moment of %s: all goes back to the first state", async (_, kind, times) => {
    let cut = 0, pending = 0, ended = 0, stays = 0;
    for (let i = 0; i < times; i++) {
      const home = join(base, `k${i}`), kept = join(base, `u${i}`), random = numbers(1000 + i); mkdirSync(home); fill(home, random); const before = picture(home);
      if (await killed("killed.ts", [home, kept, String(i), kind], Math.random() * (kind === "back" ? 45 : 400))) ended++;
      const file = join(kept, sha("f1"), "changes.jsonl"), lines = existsSync(file) ? readFileSync(file, "utf8") : "";
      if (lines && !lines.endsWith("\n")) cut++; const begun = lines.match(/^\{"entry"/gm)?.length ?? 0, over = lines.match(/^\{"(done|failed)"/gm)?.length ?? 0; if (begun > over) pending++;
      if (temporaries(home)) said(`${temporaries(home)} unfinished file left`);
      // Half a line, as a power cut can leave it.
      if (i % 3 === 0 && lines) appendFileSync(file, '{"entry":{"id":"x","at":1');
      const own = new Folder(home, kept); if (i % 2) await own.write("after", "x");
      // A folder of which the end came before it was written down stays, and is named.
      const done = await own.back("all"), extra = done.stay.map((path) => `folder ${path}`); if (extra.length) stays++; expect({ i, ...done, stay: [], restored: 0, now: picture(home).filter((line) => !extra.includes(line) || before.includes(line)) }).toEqual({ i, ...all, restored: 0, now: before }); rmSync(home, { recursive: true, force: true }); rmSync(kept, { recursive: true, force: true });
    }
    said(`${times} kills during ${kind}: ${pending} in the middle of a change, ${cut} left half a line, ${ended} came too late, ${stays} left a folder that was named`); if (kind === "work") expect(pending).toBeGreaterThan(0);
  }, 900_000);
  it("damaged lines are passed over, and what was kept is not lost", async () => {
    put("a", "one"); put("b", "b"); await f.write("a", "two"); appendFileSync(join(place(), "changes.jsonl"), 'garbage\n{"entry":{"id":5}}\n\u0000\u0000\n{"half'); f.again(); await f.write("b", "c"); f.again(); await f.back("all"); expect([text("a"), text("b")]).toEqual(["one", "b"]);
  });
});
it("the log after a sudden end at 40 random moments", async () => {
  let begun = 0, most = 0;
  for (let i = 0; i < 40; i++) {
    const at = join(base, `log${i}`); const child = fork(join(import.meta.dirname, "logging.ts"), [at], { execArgv: [] });
    await new Promise<void>((over) => { child.once("exit", () => { over(); }); child.once("message", () => { setTimeout(() => child.kill("SIGKILL"), Math.random() * 300); }); });
    if (i % 2) appendFileSync(join(at, "log.jsonl"), '{"id":"x","folder');
    const log = new CallLog(at), entries = log.entries(); most = Math.max(most, entries.length); expect(entries.length).toBeLessThanOrEqual(5000); const open = entries.filter(({ result }) => result === "begun").length; expect(open).toBeLessThanOrEqual(1); begun += open;
    const numbersOf = entries.map(({ path }) => Number(path.slice(5))); expect(numbersOf).toEqual(numbersOf.map((_, k) => (numbersOf[0] ?? 0) + k));
    log.begin("f1", "after"); expect(new CallLog(at).entries().at(-1)?.what).toBe("after");
  }
  said(`log: 40 kills, ${begun} calls without an end, up to ${most} entries`);
}, 300_000);

describe.skipIf(windows)("limits", () => {
  const kept = () => readdirSync(join(place(), "kept", "objects"), { recursive: true, withFileTypes: true }).filter((each) => each.isFile()).length;
  it("a byte more than the limit drops the oldest, and never what was just kept", async () => {
    f = new Folder(root, store, "f1", { bytes: 3000 }); const old = (n: string) => n.repeat(1000);
    for (const n of ["1", "2", "3", "4"]) put(n, n === "4" ? "4" : old(n));
    for (const n of ["1", "2", "3"]) await f.write(n, "new"); expect(kept()).toBe(3); expect(canPutBack(store, "f1").calls.length).toBe(3);
    await f.write("4", "new"); expect(kept()).toBe(3);
    const done = await f.back("all"); expect(done.restored.sort()).toEqual(["2", "3", "4"]); expect(text("1")).toBe("new"); expect([text("2"), text("3"), text("4")]).toEqual([old("2"), old("3"), "4"]);
    put("five", "x".repeat(3001)); await expect(f.write("five", "n")).rejects.toMatchObject({ problem: "refused" }); expect(text("five").length).toBe(3001);
    put("six", "x".repeat(3000)); await f.write("six", "n"); await f.back({ path: "six" }); expect(text("six").length).toBe(3000);
  });
  it("a file of which the beginning is gone is named, and not put back to its middle", async () => {
    f = new Folder(root, store, "f1", { bytes: 2500 }); put("a", "1".repeat(1000)); await f.write("a", "2".repeat(1000)); await f.write("a", "3".repeat(1000)); await f.write("a", "4".repeat(1000), { id: "last" });
    const done = await f.back("all"); expect(done.restored).toEqual([]); expect(done.failed).toMatchObject([{ path: "a" }]); said(done.failed[0]?.why); expect(text("a")).toBe("4".repeat(1000)); await f.back({ call: "last" }); expect(text("a")).toBe("3".repeat(1000));
  });
  it("31 days are gone, 29 are not, also after a new start", async () => {
    vi.useFakeTimers({ toFake: ["Date"] }); const now = Date.now(), day = 86_400_000; put("a", "a"); put("b", "b"); const log = new CallLog(join(base, "l"));
    await turn("old"); await f.write("a", "2"); log.begin("f1", "a"); vi.setSystemTime(now + 2 * day); await turn("newer"); await f.write("b", "2"); log.begin("f1", "b"); vi.setSystemTime(now + 31 * day); if (Math.random() < 0.5) f.again();
    expect(log.entries().map(({ what }) => what)).toEqual(["b"]); expect(new CallLog(join(base, "l")).entries().map(({ what }) => what)).toEqual(["b"]);
    expect(canPutBack(store, "f1").calls).toEqual(["n4"]); await expect(f.does({ do: "rewind", eventId: "old" }, { onlyPlan: true })).rejects.toMatchObject({ problem: "not-found" }); expect(kept()).toBe(1);
    expect((await f.back("all")).restored).toEqual(["b"]); expect([text("a"), text("b")]).toEqual(["2", "b"]);
  });
});
it("the 5,001st entry of the log drops the first", () => {
  const log = new CallLog(join(base, "l")); for (let i = 1; i <= 5001; i++) log.end(log.begin("f1", "list", `${i}`), "done");
  for (const each of [log, new CallLog(join(base, "l"))]) { const entries = each.entries("f1"); expect([entries.length, entries[0]?.path, entries.at(-1)?.path, entries.at(-1)?.result]).toEqual([5000, "2", "5001", "done"]); }
  for (let i = 0; i < 12_000; i++) log.begin("f2", "list", "x"); const size = statSync(join(base, "l", "log.jsonl")).size; said(`log after 17,001 calls: ${size} bytes`); expect(size).toBeLessThan(5_000_000); expect(new CallLog(join(base, "l")).entries().length).toBe(5000);
});

describe.skipIf(windows)("apart from each other", () => {
  it("two folders, two people and two conversations", async () => {
    const other = join(base, "other"); mkdirSync(other); writeFileSync(join(other, "a"), "other old"); const g = new Folder(other, store, "f2");
    put("a", "zebra old"); put("b", "b old"); await turn("e1"); await turn("e1", { who: "u2", conversation: "c1" }); await f.write("a", "a new"); await f.write("b", "b new", { who: "u2" }); await g.write("a", "x", { who: "u2" });
    const seen = async (more: object) => JSON.stringify(await f.does({ do: "changes" }, more));
    expect(await seen({})).toContain("zebra old"); expect(await seen({})).not.toContain("b old"); for (const more of [{ who: "u2" }, { conversation: "c2" }]) expect(await seen(more)).not.toContain("zebra"); expect(JSON.stringify(await g.does({ do: "changes" }, { who: "u2" }))).not.toContain("zebra");
    for (const more of [{ who: "u2" }, { conversation: "c2" }, { who: '["u1"', conversation: "c1" }]) await expect(f.does({ do: "revert", path: "/workspace/a" }, { ...more, onlyPlan: true })).rejects.toMatchObject({ problem: "not-found" });
    expect(((await f.does({ do: "rewind", eventId: "e1" }, { who: "u2", onlyPlan: true })) as PutBackPlan).files.map(({ path }) => path)).toEqual(["b"]);
    await g.back("all"); expect(readFileSync(join(other, "a"), "utf8")).toBe("other old"); expect([text("a"), text("b")]).toEqual(["a new", "b new"]);
    forgetUndo(store, "f2"); expect(existsSync(place("f2"))).toBe(false); await f.back("all"); expect([text("a"), text("b")]).toEqual(["zebra old", "b old"]);
  });
  it("lies outside the linked folder, for one person only", async () => {
    const refusedAt = (folder: string, host: string) => expect(new FolderUndo({ folder, folderId: "z", host }).change(openFiles(root, { caller: "model" }), { call: "n", ownerId: "u1", conversationId: "c1" }, { path: "q", after: "folder", signal: new AbortController().signal }, async () => { throw new Error("it went on"); })).rejects.toMatchObject({ problem: "unavailable" });
    put(".env", "zebra"); await f.write(".env", "2"); for (const name of [store, ...readdirSync(store, { recursive: true }).map((each) => join(store, String(each)))]) { const { mode } = statSync(name); expect((mode & 0o077).toString(8), name).toBe("0"); }
    for (const [host, folder] of [[root, join(root, "u")], [base, store], [store, store], [join(store, "in"), store]] as const) { mkdirSync(host, { recursive: true }); await refusedAt(folder, host); }
    symlinkSync(root, join(base, "lead")); await refusedAt(join(base, "lead", "v"), root); expect(existsSync(join(root, "v"))).toBe(false);
    // Looking goes on where nothing can be kept.
    writeFileSync(join(base, "file"), ""); const none = new Folder(root, join(base, "file", "u")); expect(await none.does({ do: "readText", path: "/workspace/.env" })).toBeTruthy(); await none.does({ do: "turn", eventId: "e" }); await expect(none.write(".env", "3")).rejects.toMatchObject({ problem: "unavailable" }); expect(text(".env")).toBe("2");
  });
  it("a file with secrets shows nothing of it, also under its other name", async () => {
    put(".env", "zebra"); put("n", "n"); await f.write(".env", "giraffe"); await f.write("n", "tiger"); let changes = await f.does({ do: "changes" }) as { path: string; diff: string }[]; expect(changes.map(({ path }) => path)).toEqual([".env", "n"]); expect(changes[0]?.diff).toBe(""); expect(changes[1]?.diff).toContain("tiger");
    await f.move(".env", "notes"); await f.write("notes", "zebra two"); changes = await f.does({ do: "changes" }) as typeof changes; expect(JSON.stringify(changes)).not.toMatch(/zebra|giraffe/); expect(changes.map(({ path }) => path)).toEqual([".env", "n", "notes"]);
    // Many large differences still fit into one message.
    for (let i = 0; i < 40; i++) await f.write(`l${i}`, `${`${i} line é\n`}`.repeat(20_000)); const size = Buffer.byteLength(JSON.stringify(await f.does({ do: "changes" }))); said(`changes: ${size} bytes`); expect(size).toBeLessThan(4 * 1024 * 1024 - 65_536);
  });
});

describe("through the holder", () => {
  const server = makeIdentity(), identity = makeIdentity(), holders: Holder[] = []; afterEach(async () => { for (const each of holders.splice(0)) await each.close(); });
  type Asking = Extract<FromHolder, { type: "asking" }>;
  async function start(mode: "ask" | "auto-run" | "accept-edits" | "plan", more: Partial<HolderOptions> = {}) {
    const [a, b] = wires(), ready: FrameWire[] = [a], asked: Question[] = [], answers = { allow: true, first: async () => {} }, own = [{ held: held({ mode, undo: true }), host: root }];
    const holder = new Holder({ wire: async () => ready.shift() ?? await new Promise<never>(() => {}), kind: "desktop", identity, server: { key: server.key, address: "http://s" }, folders: () => own, engine: {} as HolderOptions["engine"], dataDir: join(base, "data"), abilities: [], platform: "t", appVersion: "1", log: () => {}, ask: async (question) => { asked.push(question); await answers.first(); return { allow: answers.allow, feedback: "" }; }, ...more });
    holders.push(holder); void holder.run(); const side = await new Side(b).greet(server); await expect.poll(() => holder.connected).toBe(true); let n = 0;
    const call = async (what: object, extra: object = {}) => { const mine = ++n; side.call(mine, what, { conversationId: "c1", ...extra }); await expect.poll(() => side.results(mine)[0], { timeout: 20_000 }).toBeTruthy(); return side.results(mine)[0]; };
    return { holder, side, call, asked, answers, own };
  }
  const write = (path: string, what: string) => ({ do: "writeText", path: `/workspace/${path}`, text: what, base: f.hash(path) });
  it.skipIf(windows)("a forged force is refused, whatever it says, and what somebody else changed stays", async () => {
    put("a", "old"); const { call, holder, asked } = await start("auto-run"); await call({ do: "turn", eventId: "e1" }); await call(write("a", "new")); put("a", "mine");
    const yes = (await holder.putBack("f1", "all")).changed[0]?.yes as string;
    for (const what of [{ do: "revert", path: "/workspace/a" }, { do: "rewind", eventId: "e1" }]) { for (const force of [true, false, null, [yes], yes, "", 0, {}]) expect(await call({ ...what, force })).toMatchObject({ ok: false, problem: "refused" }); expect(await call(what)).toMatchObject({ ok: false, problem: "changed" }); }
    for (const more of [{ force: [yes] }, { agreed: yes }]) expect(await call({ do: "revert", path: "/workspace/a" }, more)).toMatchObject({ ok: false }); expect(await call({ do: "revert", path: "/workspace/a", agreed: yes, yes: [yes] })).toMatchObject({ ok: false, problem: "changed" }); expect(await call({ do: "putBack", what: "all", force: [yes] })).toMatchObject({ ok: false });
    expect(text("a")).toBe("mine"); expect(asked).toEqual([]); expect((await holder.putBack("f1", "all", { force: [yes] })).restored).toEqual(["a"]); expect(text("a")).toBe("old"); said(JSON.stringify(holder.calls("f1").map(({ what, result }) => `${what} ${result}`)));
  });
  it.skipIf(windows)("the server's revert and rewind ask with the whole list, and do only what was shown", async () => {
    for (const path of ["a", "b"]) put(path, path); const { call, asked, answers, side, own } = await start("ask"); await call({ do: "turn", eventId: "e1" }); await call(write("a", "a2")); await call(write("new", "n")); await call({ do: "move", path: "/workspace/b", to: "/workspace/c", base: sha("b") }); asked.length = 0;
    answers.allow = false; expect(await call({ do: "rewind", eventId: "e1" })).toMatchObject({ problem: "refused" }); expect(text("a")).toBe("a2"); const [question] = asked as Asking[]; said(JSON.stringify([question?.title, question?.subject, question?.why])); expect(question).toMatchObject({ why: "delete", subjectKind: "text", answerable: false }); for (const name of ["a", "b", "c", "new"]) expect(question?.subject).toContain(name);
    answers.allow = true; answers.first = async () => { put("a", "meanwhile"); }; expect(await call({ do: "rewind", eventId: "e1" })).toMatchObject({ problem: "changed" }); expect([text("a"), text("new"), text("c")]).toEqual(["meanwhile", "n", "b"]);
    put("a", "a2"); answers.first = async () => { own[0]!.held.mode = "plan"; }; expect(await call({ do: "revert", path: "/workspace/a" })).toMatchObject({ problem: "refused" }); own[0]!.held.mode = "ask"; answers.first = async () => {};
    expect(await call({ do: "revert", path: "/workspace/b" })).toMatchObject({ ok: true, value: null }); expect(text("b")).toBe("b"); expect(existsSync(join(root, "c"))).toBe(false); expect(text("a")).toBe("a2");
    expect(await call({ do: "rewind", eventId: "e1" })).toMatchObject({ ok: true, value: null }); expect(picture(root).map((line) => line.split(" ")[1])).toEqual(["a", "b"]); expect(text("a")).toBe("a"); expect(await call({ do: "changes" })).toMatchObject({ ok: true, value: [] }); expect(await call({ do: "rewind", eventId: "no" })).toMatchObject({ problem: "not-found" }); expect(await call({ do: "changes" }, { conversationId: null })).toMatchObject({ ok: false });
    expect(side.over).toBe(false);
  });
  it.skipIf(windows)("asks for files with secrets in every mode, and refuses a list too long to be shown", async () => {
    put(".env", "zebra"); const { call, asked, answers, side } = await start("auto-run"); await call({ do: "turn", eventId: "e1" }); await call(write(".env", "2")); asked.length = 0; answers.allow = false; expect(await call({ do: "revert", path: "/workspace/.env" })).toMatchObject({ problem: "refused" }); expect(asked).toMatchObject([{ why: "secret", answerable: false }]); expect(JSON.stringify([asked, side.got])).not.toContain("zebra");
    answers.allow = true; for (let i = 0; i < 260; i++) expect(await call(write(`${"long".repeat(50)}/${"name".repeat(50)}/${"more".repeat(50)}/${"deep".repeat(50)}${i}`, "x"))).toMatchObject({ ok: true }); asked.length = 0; expect(await call({ do: "rewind", eventId: "e1" })).toMatchObject({ problem: "refused", message: "This is too long to be shown to the person who has to allow it. Do it in smaller steps." }); expect(asked).toEqual([]); expect(text(".env")).toBe("2");
  }, 300_000);
  it("the log holds paths and results, never contents, and cleans them", async () => {
    put("a", "zebra"); const { call, holder } = await start("auto-run"); await call({ do: "readText", path: "/workspace/a" }); await call(write("a", "giraffe")); await call({ do: "readText", path: "/workspace/x\u202egpj\u0007" }); await call({ do: "dance\u202e", path: "/workspace/a" }); await call({ do: "search", mode: "content", pattern: "secretpattern", limit: 5 }); await call({ do: "run", command: "secretcommand", environment: {}, timeoutMs: 1000, hosts: [], files: null }); await call({ do: "readText", path: "/workspace/a" }, { folderId: "elsewhere" });
    const raw = readFileSync(join(base, "data", "log.jsonl"), "utf8"); expect(raw).not.toMatch(/zebra|giraffe|secret|\u202e/); const entries = holder.calls("f1"); said(JSON.stringify(entries.map(({ what, path, result }) => [what, path, result]))); expect(entries.map(({ result }) => result)).toEqual(["done", windows ? "refused" : "done", "not-found", "unknown", "done", "refused"].map((each, i) => (i === 2 && windows ? entries[2]?.result : each)));
    if (!windows) { expect(holder.canPutBack("f1").calls).toEqual([entries[1]?.id]); await holder.putBack("f1", { call: entries[1]?.id as string }); expect(text("a")).toBe("zebra"); } expect(new CallLog(join(base, "data")).entries("f1").length).toBe(windows ? 6 : 7);
  });
  it.runIf(windows)("on Windows nothing is changed and there is nothing to put back", async () => {
    put("a", "a"); const { call, holder, side } = await start("auto-run"), before = [text("a"), readdirSync(root)]; expect(await call({ do: "turn", eventId: "e1" })).toMatchObject({ ok: true });
    for (const what of [write("a", "2"), { do: "revert", path: "/workspace/a" }, { do: "rewind", eventId: "e1" }]) expect(await call(what)).toMatchObject({ ok: false, problem: "refused" }); expect(await call({ do: "changes" })).toMatchObject({ ok: true, value: [] });
    const error = await holder.putBack("f1", "all").catch((each: unknown) => each); said((error as Error).message); expect(error).toMatchObject({ problem: "refused" }); expect(holder.canPutBack("f1")).toEqual({ calls: [], turn: false, all: false }); expect(side.got.find((m) => m.type === "here")).toMatchObject({ folders: [{ undo: false, mode: "plan" }] }); expect([text("a"), readdirSync(root)]).toEqual(before);
  });
  it.skipIf(windows)("without a connection, in a paused folder, and through a process of the folder", async () => {
    put("a", "old"); await f.write("a", "new"); const got: unknown[] = []; const holder = new Holder({ wire: async () => { throw new Error("no server"); }, kind: "desktop", identity, server: { key: server.key, address: "http://s" }, folders: () => [{ held: held({ paused: true }), host: root }], engine: {} as HolderOptions["engine"], dataDir: join(base, "app"), abilities: [], platform: "t", appVersion: "1", log: () => {} }); holders.push(holder);
    expect((await holder.putBack("f1", "all")).restored).toEqual(["a"]); expect(text("a")).toBe("old"); await expect(holder.putBack("no", "all")).rejects.toMatchObject({ problem: "not-found" });
    const { call, holder: second } = await start("auto-run", { carry: async (id, what, { by, onlyPlan, agreed }) => { got.push([id, what.do, by.conversationId, by.call !== "", onlyPlan, agreed]); return onlyPlan ? { mark: "m", files: [], changed: [], failed: [], secret: false, deletes: false } : null; }, carryBack: async (id, what, { force }) => { got.push([id, what, force]); return { restored: [], ...all }; } });
    await call({ do: "rewind", eventId: "e" }); await second.putBack("f1", "turn", { force: ["x"] }); expect(got).toEqual([["f1", "rewind", "c1", true, true, undefined], ["f1", "rewind", "c1", true, undefined, "m"], ["f1", "turn", ["x"]]]);
  });
});

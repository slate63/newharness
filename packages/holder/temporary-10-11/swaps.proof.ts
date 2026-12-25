import { type ChildProcess, fork } from "node:child_process";
import { createHash } from "node:crypto";
import { lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { Worker } from "node:worker_threads";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import type { HolderCall } from "@newharness/protocol/holder";
import { carryOut, type OwnFolder } from "../src/index.ts";
import { held } from "./held.ts";

const windows = process.platform === "win32";
const mac = process.platform === "darwin";
const sha = (text: string) => createHash("sha256").update(text).digest("hex");
let base: string, root: string, outside: string, own: OwnFolder;
beforeEach(() => {
  base = realpathSync.native(mkdtempSync(join(tmpdir(), "nh-swap-")));
  root = join(base, "linked"); outside = join(base, "outside");
  mkdirSync(join(root, "a", "sub"), { recursive: true }); mkdirSync(join(root, "stay")); mkdirSync(join(outside, "sub"), { recursive: true });
  for (const [place, word] of [[join(root, "a"), "INSIDE"], [outside, "OUTSIDE"]] as const) for (const name of ["f.txt", "sub/g.txt"]) writeFileSync(join(place, name), `${word}\n`);
  writeFileSync(join(outside, "OUTSIDE-only.txt"), "OUTSIDE\n");
  // The same names and contents as inside, so that a call that got there would do its work there.
  for (const name of ["bait.txt", "sub/bait.txt"]) writeFileSync(join(outside, name), "bait");
  own = { held: held({ mode: "auto-run" }), host: root };
});
afterEach(() => { rmSync(base, { recursive: true, force: true, maxRetries: 10 }); });
const picture = (folder = outside): string[] => readdirSync(folder).sort().flatMap((name) => { const path = join(folder, name), stat = lstatSync(path); return stat.isDirectory() ? [path, ...picture(path)] : [`${path} ${stat.mtimeMs} ${readFileSync(path, "utf8")}`]; });
const signal = new AbortController().signal;
const does = (call: HolderCall) => carryOut(call, own, { signal });

/** Runs these calls again and again while a folder is swapped, and counts how they ended. */
async function during(calls: (i: number) => (() => Promise<unknown>)[], { burst = 0, atLeast = 200, look = (_: unknown) => {}, place = join(root, "a"), to = outside, kind = "dir", rest = 0, wanted: given = 0 } = {}) {
  const child: ChildProcess = fork(join(import.meta.dirname, "swap.mjs"), [place, to, String(burst), kind], { execArgv: [] });
  const wanted = given || (mac && !burst ? 200_000 : 10_000);
  const began = Date.now(); let count = 0, failed = 0, exit: number | null | undefined;
  child.on("message", (m: { count?: number; done?: number; failed: number }) => { count = m.count ?? m.done ?? count; failed = m.failed; });
  child.on("exit", (code) => { exit = code; });
  let went = 0, refused = 0; const reasons: Record<string, number> = {};
  for (let i = 0; count < wanted || went + refused < atLeast; i++) {
    if (exit !== undefined) throw new Error(`The swapping ended early: ${exit}`);
    for (const work of calls(i)) {
      try { look(await work()); went++; } catch (error) {
        refused++;
        const key = (error as Error).message.replace(/\d+/g, "N").slice(0, 90); reasons[key] = (reasons[key] ?? 0) + 1;
      }
    }
    if (rest) await new Promise((next) => { setTimeout(next, Math.random() * rest); }); else await new Promise((next) => { setImmediate(next); });
    if (Date.now() - began > 780_000) throw new Error(`Only ${count} swaps, ${failed} failed, ${went} went, ${refused} refused ${JSON.stringify(reasons)}`);
  }
  const over = new Promise((done) => { child.once("exit", done); });
  child.send("stop"); await over;
  console.log(`${process.platform} ${expect.getState().currentTestName}: ${count} swaps (${failed} times the folder could not be moved), ${went} calls went well, ${refused} were refused`, JSON.stringify(reasons));
  return { went, refused };
}
const nothingOutside = (seen: unknown) => { const text = seen instanceof Uint8Array ? Buffer.from(seen).toString() : JSON.stringify(seen); if (text.includes("OUTSIDE") || text.includes("bait") || text.includes(sha("OUTSIDE\n"))) throw Object.assign(new Error(`LEAK ${text}`), { leak: true }); };
const reading = (): (() => Promise<unknown>)[] => [
  { do: "readText", path: "/workspace/a/f.txt" }, { do: "readBytes", path: "/workspace/a/sub/g.txt", limit: 1000 }, { do: "list", path: "/workspace/a" }, { do: "list", path: "/workspace/a/sub" },
  { do: "hash", path: "/workspace/a/f.txt" }, { do: "readText", path: "/workspace/a/sub/g.txt" },
].map((call) => () => does(call as HolderCall));

it("control: plain reading by name does get outside", async () => {
  let leaks = 0;
  await during(() => Array.from({ length: 50 }, () => async () => { if (readFileSync(join(root, "a", "f.txt"), "utf8").includes("OUTSIDE")) leaks++; }), { wanted: 10_000 });
  console.log(`${process.platform} control: ${leaks} times something from outside`);
  expect(leaks).toBeGreaterThan(0);
});
it.skipIf(windows)("looking as the thread of a search does, beside plain looking", async () => {
  const counts = async (watched: boolean, seconds: number) => {
    const child = fork(join(import.meta.dirname, "swap.mjs"), [join(root, "a"), outside, "2", "dir"], { execArgv: [], env: { ...process.env, SWAP_PAUSE: "70" } });
    let swaps = 0; child.on("message", (m: { count?: number }) => { swaps = m.count ?? swaps; }); await new Promise((done) => { child.once("message", done); });
    const worker = new Worker(new URL("./look-worker.ts", import.meta.url), { workerData: { root, watched, seconds } });
    const told = await new Promise<{ tries: number; leaks: number; went: number }>((done, fail) => { worker.once("message", done); worker.once("error", fail); });
    const over = new Promise((done) => { child.once("exit", done); }); child.send("stop"); await over;
    console.log(`${process.platform} thread of a search, ${watched ? "watched (the product)" : "by its name (control)"}: ${told.leaks} leaks in ${told.tries} tries, ${told.went} saw something, ${swaps} swaps`);
    return told;
  };
  expect((await counts(false, 20)).leaks).toBeGreaterThan(0);
  const told = await counts(true, 120); expect(told.leaks).toBe(0); expect(told.went).toBeGreaterThan(1000);
}, 300_000);
it.each([["without a pause", 0], ["ten at a time", 10]])("reading, swaps %s", async (_, burst) => {
  const leaks: string[] = [];
  const { went } = await during(reading, { burst, look: (seen) => { try { nothingOutside(seen); } catch (error) { leaks.push((error as Error).message); } } });
  expect(leaks).toEqual([]);
  if (!windows || burst) expect(went).toBeGreaterThan(0);
}, 900_000);
it("a name that is only outside does not exist, and searching finds nothing there", async () => {
  const leaks: unknown[] = [];
  const result = await during(() => [
    () => does({ do: "search", mode: "content", pattern: "SIDE|bait", limit: 100 }), () => does({ do: "search", mode: "names", pattern: "*", path: "/workspace/a", limit: 100 }),
    async () => { if (await does({ do: "exists", path: "/workspace/a/OUTSIDE-only.txt" })) leaks.push("exists"); }, async () => { if (await does({ do: "hash", path: "/workspace/a/OUTSIDE-only.txt" }) !== null) leaks.push("hash"); },
  ], { burst: windows || mac ? 10 : 0, atLeast: mac ? 3000 : 100, look: (seen) => { if (seen) try { nothingOutside(seen); } catch (error) { leaks.push((error as Error).message); } } });
  expect(leaks).toEqual([]); expect(result.went).toBeGreaterThan(0);
}, 900_000);

it.each(["the linked folder itself", "the folder above it", "the file"])("reading, while %s is swapped", async (what) => {
  const leaks: string[] = [], look = (seen: unknown) => { try { nothingOutside(seen); } catch (error) { leaks.push((error as Error).message); } };
  if (what === "the linked folder itself") {
    mkdirSync(join(base, "o2", "a", "sub"), { recursive: true }); for (const name of ["f.txt", "sub/g.txt"]) writeFileSync(join(base, "o2", "a", name), "OUTSIDE\n");
    await during(reading, { burst: windows ? 10 : 0, look, place: root, to: join(base, "o2"), atLeast: 500 });
  } else if (what === "the folder above it") {
    mkdirSync(join(base, "up")); renameSync(root, join(base, "up", "linked")); own = { ...own, host: join(base, "up", "linked") };
    mkdirSync(join(base, "o3", "linked", "a", "sub"), { recursive: true }); for (const name of ["f.txt", "sub/g.txt"]) writeFileSync(join(base, "o3", "linked", "a", name), "OUTSIDE\n");
    await during(reading, { burst: windows ? 10 : 0, look, place: join(base, "up"), to: join(base, "o3"), atLeast: 500, rest: windows ? 30 : 0 });
  } else await during(() => reading().filter((_, i) => i === 0 || i === 4), { burst: windows ? 10 : 0, look, place: join(root, "a", "f.txt"), to: join(outside, "f.txt"), kind: "file", atLeast: 500 });
  expect(leaks).toEqual([]);
}, 900_000);

const base64 = sha("bait");
it.skipIf(windows).each<[string, (i: number) => HolderCall[]]>([
  ["writing", (i) => [{ do: "writeText", path: `/workspace/a/w${i}.txt`, text: "bait", base: null }, { do: "writeText", path: "/workspace/a/sub/bait.txt", text: "bait", base: i ? base64 : null }, { do: "writeText", path: "/workspace/a/bait.txt", text: "bait", base: base64 }]],
  ["making folders", (i) => [{ do: "makeFolder", path: `/workspace/a/n${i}` }, { do: "makeFolder", path: `/workspace/a/sub/n${i}/m` }]],
  ["moving", (i) => [{ do: "writeText", path: "/workspace/a/bait.txt", text: "bait", base: null }, { do: "move", path: "/workspace/a/bait.txt", to: `/workspace/stay/m${i}`, base: base64 }, { do: "move", path: `/workspace/stay/m${i}`, to: "/workspace/a/sub/moved.txt", base: base64 }, { do: "move", path: "/workspace/a/sub/moved.txt", to: `/workspace/a/m${i}`, base: base64 }]],
  ["removing", () => [{ do: "writeText", path: "/workspace/a/bait.txt", text: "bait", base: null }, { do: "remove", path: "/workspace/a/bait.txt", base: base64 }, { do: "writeText", path: "/workspace/a/sub/bait.txt", text: "bait", base: null }, { do: "remove", path: "/workspace/a/sub/bait.txt", base: base64 }]],
])("%s changes nothing outside", async (_, calls) => {
  const before = picture();
  const { went, refused } = await during((i) => calls(i).map((call) => () => does(call)), { atLeast: 3000 });
  expect(picture()).toEqual(before);
  expect(went).toBeGreaterThan(0); expect(refused).toBeGreaterThan(0);
}, 900_000);
it.runIf(windows)("nothing is changed at all on Windows", async () => {
  const before = [picture(), picture(root)];
  for (const call of [{ do: "writeText", path: "/workspace/x", text: "x", base: null }, { do: "makeFolder", path: "/workspace/x" }, { do: "move", path: "/workspace/a/f.txt", to: "/workspace/b", base: sha("INSIDE\n") }, { do: "remove", path: "/workspace/a/f.txt", base: sha("INSIDE\n") }] as HolderCall[]) await expect(does(call)).rejects.toMatchObject({ problem: "refused", message: "Files in a linked folder can only be read on this system, not changed." });
  const { openFiles } = await import("@newharness/core/workspace/files");
  for (const work of [(f: ReturnType<typeof openFiles>) => f.writeBytes("x", Buffer.from("x")), (f: ReturnType<typeof openFiles>) => f.remove("a", { everything: true }), (f: ReturnType<typeof openFiles>) => f.makeFolder("x"), (f: ReturnType<typeof openFiles>) => f.link("x", "y"), (f: ReturnType<typeof openFiles>) => f.move("a", "b")]) await expect(work(openFiles(root, { caller: "unpack" }))).rejects.toMatchObject({ fileCode: "EROFS" });
  expect([picture(), picture(root)]).toEqual(before);
});

import { fork } from "node:child_process";
import { lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import { Folder } from "./work.ts";

let base: string, root: string, outside: string, f: Folder;
beforeEach(() => {
  base = realpathSync.native(mkdtempSync(join(tmpdir(), "nh-swap-"))); root = join(base, "linked"); outside = join(base, "outside");
  // Outside lies what the assistant left inside, so that a step that got there would do its work there.
  for (const place of [join(root, "a"), outside]) { mkdirSync(join(place, "sub"), { recursive: true }); }
  for (const name of ["f", "sub/g", "gone", "moved", "sub/made"]) writeFileSync(join(outside, name), "new"); writeFileSync(join(outside, "secret"), "OUTSIDE");
  f = new Folder(root, join(base, "app"));
});
afterEach(() => { rmSync(base, { recursive: true, force: true, maxRetries: 10 }); });
const picture = (folder = outside): string[] => readdirSync(folder).sort().flatMap((name) => { const path = join(folder, name), stat = lstatSync(path); return stat.isDirectory() ? [`${path} ${stat.mtimeMs}`, ...picture(path)] : [`${path} ${stat.mtimeMs} ${stat.mode} ${readFileSync(path, "utf8")}`]; });
async function during(burst: number, least: number, work: (i: number) => Promise<unknown>) {
  const child = fork(join(import.meta.dirname, "swap.mjs"), [join(root, "a"), outside, String(burst), "dir"], { execArgv: [], env: { ...process.env, SWAP_PAUSE: "20" } }); let swaps = 0; child.on("message", (m: { count?: number; done?: number }) => { swaps = m.count ?? m.done ?? swaps; });
  await new Promise((go) => { child.once("message", go); }); const began = Date.now(); for (let i = 0; i < least || (swaps < 10_000 && Date.now() - began < 400_000); i++) { await work(i); await new Promise((next) => { setImmediate(next); }); }
  const over = new Promise((done) => { child.once("exit", done); }); child.send("stop"); await over; return swaps;
}
it("control: writing by name does get outside", async () => {
  const before = picture(); let wrote = 0; const swaps = await during(0, 20_000, async () => { try { writeFileSync(join(root, "a", "f"), "leak"); wrote++; } catch { /* Away just now. */ } });
  const leaks = readFileSync(join(outside, "f"), "utf8") === "leak"; console.log(`${process.platform} control: ${swaps} swaps, ${wrote} writes, got outside: ${leaks}`); expect(leaks).toBe(true); expect(picture()).not.toEqual(before);
}, 900_000);
it.each([["without a pause", 0], ["three at a time", 3]])("putting back while a folder is a link now and then, %s", async (_, burst) => {
  const before = picture(); let restored = 0, failed = 0, changed = 0, rounds = 0; const why: Record<string, number> = {}; const tries = async (work: () => Promise<unknown>) => { for (let k = 0; k < 400; k++) try { return await work(); } catch { await new Promise((next) => { setTimeout(next, Math.random() * 4); }); } return undefined; };
  const swaps = await during(burst, 150, async () => {
    rounds++;
    // Each kind of change, and then all of it put back.
    await tries(() => f.write("a/f", "new")); await tries(() => f.write("a/sub/g", "new")); await tries(() => f.write("a/sub/made", "new")); await tries(() => f.write("a/n/m", "new")); await tries(() => f.move("a/f", "a/moved")); await tries(() => f.remove("a/sub/g"));
    for (let k = 0; k < 6; k++) { const done = await f.back("all").catch((error: Error) => { why[error.message] = (why[error.message] ?? 0) + 1; }); if (!done) continue; restored += done.restored.length; failed += done.failed.length; changed += done.changed.length; for (const each of done.failed) { const key = each.why.replaceAll(/\S*\/\S*/g, "…"); why[key] = (why[key] ?? 0) + 1; } if (JSON.stringify(done).includes("OUTSIDE")) throw new Error("It told something from outside."); }
  });
  console.log(`${process.platform} swaps ${burst ? "in bursts" : "without a pause"}: ${swaps} swaps, ${rounds} rounds, ${restored} names put back, ${failed} failed, ${changed} said to be changed`, JSON.stringify(why));
  expect(picture()).toEqual(before); if (burst) expect(restored).toBeGreaterThan(500); expect(failed + changed + Object.keys(why).length).toBeGreaterThan(0);
  const last = await f.back("all"); expect(last.changed).toEqual([]); expect(last.failed).toEqual([]); expect(last.stay).toEqual([]); expect(readdirSync(join(root, "a")).filter((name) => !/^\.nh-/.test(name))).toEqual(["sub"]);
}, 900_000);

import { fork } from "node:child_process";
import { existsSync, lstatSync, statSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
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
  let ended = false; child.once("exit", () => { ended = true; }); await new Promise((go) => { child.once("message", go); }); const began = Date.now(); for (let i = 0; (i < least || swaps < 10_000) && Date.now() - began < 400_000; i++) { if (ended) throw new Error("The swapping ended by itself."); await work(i); await new Promise((next) => { setImmediate(next); }); }
  const over = new Promise((done) => { child.once("exit", done); }); child.send("stop"); await over; return swaps;
}
it("control: writing by name does get outside", async () => {
  const before = picture(); let wrote = 0; const swaps = await during(0, 20_000, async () => { try { writeFileSync(join(root, "a", "f"), "leak"); wrote++; } catch { /* Away just now. */ } });
  const leaks = readFileSync(join(outside, "f"), "utf8") === "leak"; console.log(`${process.platform} control: ${swaps} swaps, ${wrote} writes, got outside: ${leaks}`); expect(leaks).toBe(true); expect(picture()).not.toEqual(before);
}, 900_000);
it.each([["without a pause", 0], ["three at a time", 3]])("putting back while a folder is a link now and then, %s", async (_, burst) => {
  const mineNow = () => ["a", "a/sub"].map((path) => (existsSync(join(root, path)) ? statSync(join(root, path)).ino : null)); const mine = mineNow();
  const before = picture(); let restored = 0, failed = 0, changed = 0, rounds = 0; const why: Record<string, number> = {}; const tries = async (work: () => Promise<unknown>) => { for (let k = 0; k < 400; k++) try { return await work(); } catch { waits++; await new Promise((next) => { setTimeout(next, Math.random() * 4); }); } return undefined; };
  let lost = 0, shown = 0, longest = 0, calls = 0, waits = 0, round = 0;
  const swaps = await during(burst, 150, async () => {
    rounds++; const at = Date.now(); const timed = async <T>(work: () => Promise<T>): Promise<T> => { const from = Date.now(); try { return await work(); } finally { longest = Math.max(longest, Date.now() - from); calls++; } };
    // Each kind of change, and then all of it put back.
    await tries(() => f.write("a/f", "new")); await tries(() => f.write("a/sub/g", "new")); await tries(() => f.write("a/sub/made", "new")); await tries(() => f.write("a/n/m", "new")); await tries(() => f.move("a/f", "a/moved")); await tries(() => f.remove("a/sub/g"));
    for (let k = 0; k < 6; k++) { const done = await timed(() => f.back("all")).catch((error: Error) => { why[error.message] = (why[error.message] ?? 0) + 1; }); if (!done) continue; restored += done.restored.length; failed += done.failed.length; changed += done.changed.length; if (burst && done.changed.length && !shown++) { const folder = join(base, "app"), at = readdirSync(folder)[0] as string; console.log(`CHANGED ${JSON.stringify(done)}\n${readFileSync(join(folder, at, "changes.jsonl"), "utf8").trim().split("\n").slice(-60).map((line) => `BOOK ${line.replaceAll(/"([0-9a-f]{6})[0-9a-f]{58}"/g, "$1").replaceAll(/([0-9a-f]{4})-[0-9a-f-]{31}/g, "$1")}`).join("\n")}`); }
      for (const each of done.failed) { const key = each.why.replaceAll(/\S*\/\S*/g, "…"); why[key] = (why[key] ?? 0) + 1; } if (JSON.stringify(done).includes("OUTSIDE")) throw new Error("It told something from outside."); }
    round = Math.max(round, Date.now() - at);
    // Read in the folder that is away or back, whichever has it.
    const own = [join(root, "a", "sub"), join(root, "a-away", "sub")].some((path) => { try { return statSync(path).ino === mine[1]; } catch { return false; } });
    if (burst && !own && !lost++) { await new Promise((next) => { setTimeout(next, 300); }); const folder = join(base, "app"), at2 = readdirSync(folder)[0] as string; console.log(`${process.platform} LOST? a and a/sub had ${JSON.stringify(mine)} and have ${JSON.stringify(mineNow())}\n${readFileSync(join(folder, at2, "changes.jsonl"), "utf8").trim().split("\n").filter((line) => line.includes('"a/sub"')).slice(-6).map((line) => `${process.platform} BOOK ${line.slice(0, 700)}`).join("\n")}`); }
  });
  console.log(`${process.platform} swaps ${burst ? "in bursts" : "without a pause"}: ${swaps} swaps, ${rounds} rounds, ${restored} names put back, ${failed} failed, ${changed} said to be changed; longest putting back ${longest} ms of ${calls}, longest round ${round} ms, ${waits} tries refused`, JSON.stringify(why));
  expect(picture()).toEqual(before); if (burst) expect(restored).toBeGreaterThan(500); expect(failed + changed + Object.keys(why).length).toBeGreaterThan(0);
  const last = await f.back("all"); if (!burst) return; expect(last.changed).toEqual([]); expect(last.failed).toEqual([]); expect(last.stay.filter((path) => path !== "a" && path !== "a/sub")).toEqual([]); expect(mineNow()).toEqual(mine); expect(readdirSync(join(root, "a")).filter((name) => !/^\.nh-/.test(name))).toEqual(["sub"]);
}, 900_000);

it.each([["without a pause", 0, 120], ["three at a time", 3, 400]])("whole after each round, swapped only while it is put back, %s", async (_, burst, rounds) => {
  const before = picture(), child = fork(join(import.meta.dirname, "swap.mjs"), [join(root, "a"), outside, String(burst), "dir"], { execArgv: [], env: { ...process.env, SWAP_PAUSE: "5" } });
  const rest = async () => new Promise<{ replaced: number; count: number }>((done) => { const look = (m: { rested?: boolean; replaced: number; count: number }) => { if (m.rested) { child.off("message", look); done(m); } }; child.on("message", look); child.send("rest"); });
  let during = 0, after = 0, failed = 0, changed = 0, left = 0, replaced = 0, count = 0; const inside = () => picture(root).map((line) => line.split(" ").filter((__, k) => k !== 1).join(" ")).sort();
  await rest(); writeFileSync(join(root, "a", "f"), "old"); writeFileSync(join(root, "a", "sub", "g"), "old g"); const first = inside();
  let ended = false; child.once("exit", () => { ended = true; });
  for (let i = 0; i < rounds; i++) { if (ended) throw new Error("The swapping ended by itself.");
    await f.write("a/f", "new"); await f.write("a/sub/made", "new"); await f.write("a/n/m", "new"); await f.move("a/f", "a/moved"); await f.remove("a/sub/g"); await f.write("top", "new");
    child.send("go"); for (let k = 0; k < 4; k++) { const done = await f.back("all").catch(() => undefined); during += done?.restored.length ?? 0; failed += done?.failed.length ?? 0; changed += done?.changed.length ?? 0; await new Promise((next) => { setTimeout(next, Math.random() * 6); }); }
    const state = await rest(); count = state.count; const last = await f.back("all"); after += last.restored.length;
    // The swapping removed a folder that was made in the place of the one that was away, with what had been put into it.
    if (state.replaced > replaced) { replaced = state.replaced; left++; rmSync(join(root, "a"), { recursive: true }); mkdirSync(join(root, "a", "sub"), { recursive: true }); writeFileSync(join(root, "a", "f"), "old"); writeFileSync(join(root, "a", "sub", "g"), "old g"); f = new Folder(root, join(base, "app"), `f${i}`); continue; }
    expect({ i, changed: last.changed, failed: last.failed, stay: last.stay, now: inside() }).toEqual({ i, changed: [], failed: [], stay: [], now: first });
  }
  const over = new Promise((done) => { child.once("exit", done); }); child.kill("SIGKILL"); await over;
  console.log(`${process.platform} swaps while putting back, ${_}: ${count} swaps, ${rounds} rounds, ${during} names went back during the swaps and ${after} after them, ${failed} failed and ${changed} said to be changed for the time being, ${left} rounds not counted`);
  expect(picture()).toEqual(before); expect(during).toBeGreaterThan(0); if (!burst) expect(after).toBeGreaterThan(0); expect(left).toBeLessThan(rounds / 2);
}, 900_000);

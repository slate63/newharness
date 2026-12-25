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
it.each([["without a pause", 0], ["three at a time", 3]])("changing and putting back while a folder is a link now and then, %s", async (_, burst) => {
  writeFileSync(join(root, "a", "own"), "the person's");
  const before = picture(), child = fork(join(import.meta.dirname, "swap.mjs"), [join(root, "a"), outside, String(burst), "dir"], { execArgv: [], env: { ...process.env, SWAP_PAUSE: "20" } }); let ended = false; child.once("exit", () => { ended = true; });
  const rest = async () => new Promise<{ replaced: number; count: number }>((done) => { const look = (m: { rested?: boolean; replaced: number; count: number }) => { if (m.rested) { child.off("message", look); done(m); } }; child.on("message", look); child.send("rest"); });
  let restored = 0, failed = 0, changed = 0, rounds = 0, strict = 0, replaced = 0, swaps = 0, waits = 0, longest = 0, folders = 0, files = 0, unknown = 0, unnamed = 0; const told = new Set<string>(); const why: Record<string, number> = {}, began = Date.now(), wrong: string[] = [];
  const tries = async (work: () => Promise<unknown>) => { for (let k = 0; k < 400; k++) try { return await work(); } catch { waits++; await new Promise((next) => { setTimeout(next, Math.random() * 4); }); } return undefined; };
  const mine = () => [join(root, "a"), join(root, "a", "sub"), join(root, "a", "own")].map((path) => (existsSync(path) ? statSync(path).ino : null)); await rest(); let own = mine();
  while ((rounds < 150 || swaps < 10_000) && Date.now() - began < 400_000) {
    if (ended) throw new Error("The swapping ended by itself."); rounds++; child.send("go");
    // Each kind of change, and then all of it put back.
    await tries(() => f.write("a/f", "new")); await tries(() => f.write("a/sub/g", "new")); await tries(() => f.write("a/sub/made", "new")); await tries(() => f.write("a/n/m", "new")); await tries(() => f.move("a/f", "a/moved")); await tries(() => f.remove("a/sub/g"));
    for (let k = 0; k < 6; k++) { const from = Date.now(), done = await f.back("all").catch((error: Error) => { why[error.message] = (why[error.message] ?? 0) + 1; }); longest = Math.max(longest, Date.now() - from); if (!done) continue; restored += done.restored.length; failed += done.failed.length; for (const path of done.stay) told.add(path); changed += done.changed.length; for (const each of done.failed) { const key = each.why.replaceAll(/\S*\/\S*/g, "…"); why[key] = (why[key] ?? 0) + 1; } if (JSON.stringify(done).includes("OUTSIDE")) throw new Error("It told something from outside."); }
    const state = await rest(); swaps = state.count;
    // In every round: what the person had is there, and is the same.
    if (JSON.stringify(mine()) !== JSON.stringify(own) || readFileSync(join(root, "a", "own"), "utf8") !== "the person's") { wrong.push(JSON.stringify([rounds, "the person's own is gone", own, mine()])); break; }
    if (state.replaced > replaced) {
      // A folder was made in the place of the one that was away, with files in it, and the swapping removed it. Only these rounds are not looked at.
      replaced = state.replaced; rmSync(join(root, "a"), { recursive: true }); mkdirSync(join(root, "a", "sub"), { recursive: true }); writeFileSync(join(root, "a", "own"), "the person's"); told.clear(); own = mine(); f = new Folder(root, join(base, "app"), `m${rounds}`); continue;
    }
    strict++; const last = await f.back("all"), tree = readdirSync(join(root, "a"), { recursive: true }).map(String).filter((name) => !name.includes(".nh-"));
    for (const path of last.stay) told.add(path); for (const path of told) if (!existsSync(join(root, path))) told.delete(path);
    // What is left is an empty folder that was named, or a file that waits for a yes. Nothing else, and nothing without a word.
    const named = new Set(last.changed.map(({ path }) => path)), left = tree.filter((name) => name !== "sub" && name !== "own").map((name) => `a/${name}`);
    const isFolder = (path: string) => statSync(join(root, path)).isDirectory(), isEmpty = (path: string) => !readdirSync(join(root, path)).some((name) => !name.includes(".nh-"));
    // Without any pause an empty folder may be left without a word. A file never.
    const quiet = left.filter((path) => isFolder(path) && !told.has(path)), silent = [...left.filter((path) => !isFolder(path) && !named.has(path)), ...(burst ? quiet : quiet.filter((path) => !isEmpty(path)))]; unnamed += quiet.length;
    folders += left.filter(isFolder).length; files += left.filter((path) => !isFolder(path)).length;
    // A name may be under `failed` only when nothing is there: it was made while the folder was another one, and nobody knows in which. It is named, not taken for done.
    unknown += last.failed.length;
    if (last.failed.some(({ path }) => existsSync(join(root, path))) || silent.length) { wrong.push(JSON.stringify([rounds, last, tree, [...told], silent])); break; }
  }
  const over = new Promise((done) => { child.once("exit", done); }); child.kill("SIGKILL"); await over;
  console.log(`${process.platform} mixed ${burst ? "bursts" : "without a pause"}: ${swaps} swaps, ${rounds} rounds, ${strict} of them looked at, ${restored} names put back, ${failed} failed, ${changed} said to be changed; at the ends of rounds ${folders} empty folders and ${files} files left, ${unnamed} empty folders of them not named, and ${unknown} names of which nothing is there; longest putting back ${longest} ms, ${waits} tries refused`, JSON.stringify(why).slice(0, 600));
  if (wrong.length) { const folder = join(base, "app"); for (const at of readdirSync(folder)) { const book = readFileSync(join(folder, at, "changes.jsonl"), "utf8").trim().split("\n"); console.log(book.slice(-40).map((line) => `BOOK ${line.replaceAll(/"([0-9a-f]{6})[0-9a-f]{58}"/g, "$1").slice(0, 380)}`).join("\n")); } }
  expect(picture()).toEqual(before); expect(wrong).toEqual([]); if (burst) { expect(restored).toBeGreaterThan(300); expect(strict).toBeGreaterThan(rounds / 2); }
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

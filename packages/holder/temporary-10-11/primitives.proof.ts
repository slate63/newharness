import { fork } from "node:child_process";
import { closeSync, constants, existsSync, fstatSync, lstatSync, mkdirSync, mkdtempSync, openSync, readdirSync, readFileSync, readlinkSync, realpathSync, renameSync, rmdirSync, rmSync, statSync, symlinkSync, unlinkSync, writeFileSync } from "node:fs";
import { release, tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { inFolder, pathOf } from "@newharness/sandbox";

/** Each kind of call with one name in an opened folder, while that folder is swapped for a link: does it ever reach what the link leads to? */
const anyLink = 0x20000000; // O_NOFOLLOW_ANY
type Way = <T>(descriptor: number, work: (at: string) => T) => T;
const byNumber = (descriptor: number) => { const { dev, ino } = fstatSync(descriptor, { bigint: true }); return `/.vol/${dev}/${ino}`; };
const ways: Record<string, Way> = {
  "/.vol (the old way)": (descriptor, work) => work(byNumber(descriptor)),
  "/.nofollow/.vol": (descriptor, work) => work(`/.nofollow${byNumber(descriptor)}`),
  "inFolder (the product)": (descriptor, work) => inFolder(pathOf(descriptor, "unused"), work),
};
const attempts: Record<string, (outside: string, at: <T>(work: (at: string) => T) => T, i: number) => boolean> = {
  lstat: (outside, at) => at((a) => lstatSync(`${a}/only`, { throwIfNoEntry: false })) !== undefined,
  open: (_, at) => { const file = at((a) => openSync(`${a}/only`, constants.O_RDONLY | constants.O_NOFOLLOW)); closeSync(file); return true; },
  "open without any link": (_, at) => { const file = at((a) => openSync(`${a}/only`, constants.O_RDONLY | constants.O_NOFOLLOW | anyLink)); closeSync(file); return true; },
  create: (outside, at, i) => { closeSync(at((a) => openSync(`${a}/c${i}`, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW, 0o600))); return existsSync(join(outside, `c${i}`)); },
  "create without any link": (outside, at, i) => { closeSync(at((a) => openSync(`${a}/e${i}`, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW | anyLink, 0o600))); return existsSync(join(outside, `e${i}`)); },
  readdir: (_, at) => at((a) => readdirSync(a)).includes("only"),
  readlink: (_, at) => at((a) => readlinkSync(`${a}/link`)) === "somewhere",
  mkdir: (outside, at, i) => { at((a) => mkdirSync(`${a}/m${i}`)); return existsSync(join(outside, `m${i}`)); },
  symlink: (outside, at, i) => { at((a) => symlinkSync("x", `${a}/s${i}`)); return lstatSync(join(outside, `s${i}`), { throwIfNoEntry: false }) !== undefined; },
  rename: (outside, at) => { try { at((a) => renameSync(`${a}/r`, `${a}/r2`)); } finally { if (!existsSync(join(outside, "r"))) writeFileSync(join(outside, "r"), "x"); } return true; },
  unlink: (outside, at) => { at((a) => unlinkSync(`${a}/u`)); writeFileSync(join(outside, "u"), "x"); return true; },
  rmdir: (outside, at) => { at((a) => rmdirSync(`${a}/d`)); mkdirSync(join(outside, "d")); return true; },
};
const found: Record<string, Record<string, { leaks: number; tries: number }>> = {};
async function attack(what: string, name: string, seconds: number) {
  const base = realpathSync.native(mkdtempSync(join(tmpdir(), "nh-prim-"))), a = join(base, "linked", "a"), outside = join(base, "outside");
  mkdirSync(a, { recursive: true }); mkdirSync(join(outside, "d"), { recursive: true });
  for (const each of ["only", "r", "u"]) writeFileSync(join(outside, each), "OUTSIDE"); symlinkSync("somewhere", join(outside, "link"));
  const descriptor = openSync(a, constants.O_RDONLY | constants.O_DIRECTORY);
  const child = fork(join(import.meta.dirname, "swap.mjs"), [a, outside, "0", "dir"], { execArgv: [] });
  let swaps = 0; child.on("message", (m: { count?: number }) => { swaps = m.count ?? swaps; });
  await new Promise((done) => { child.once("message", done); });
  let leaks = 0, tries = 0; const errors: Record<string, number> = {}, way = ways[name] as Way, attempt = attempts[what] as (typeof attempts)[string];
  const cwd = process.cwd();
  for (const end = Date.now() + seconds * 1000; Date.now() < end;) {
    for (let i = 0; i < 200; i++) { tries++; try { if (attempt(outside, (work) => way(descriptor, work), tries)) leaks++; } catch (error) { const code = (error as NodeJS.ErrnoException).code ?? String(error); errors[code] = (errors[code] ?? 0) + 1; } }
    await new Promise((next) => { setImmediate(next); });
  }
  expect(process.cwd()).toBe(cwd);
  const over = new Promise((done) => { child.once("exit", done); }); child.send("stop"); await over; closeSync(descriptor);
  rmSync(base, { recursive: true, force: true });
  console.log(`${process.platform} ${release()} ${what}, ${name}: ${leaks} leaks in ${tries} tries, ${swaps} swaps ${JSON.stringify(errors)}`);
  (found[what] ??= {})[name] = { leaks, tries };
  return { leaks, tries };
}
const mac = process.platform === "darwin";
it.runIf(mac)("what the prefixes are to this system", () => {
  const base = realpathSync.native(mkdtempSync(join(tmpdir(), "nh-pre-"))); mkdirSync(join(base, "a")); writeFileSync(join(base, "a", "f"), "x"); symlinkSync(join(base, "a"), join(base, "l"));
  const descriptor = openSync(join(base, "a"), "r"), say = (what: string, work: () => unknown) => { let out: unknown; try { out = work(); } catch (error) { out = (error as Error).message.slice(0, 90); } console.log(`darwin ${release()} ${what}: ${String(out)}`); };
  say("/.nofollow + name", () => readFileSync(`/.nofollow${base}/a/f`, "utf8")); say("/.nofollow + a link in the middle", () => readFileSync(`/.nofollow${base}/l/f`, "utf8"));
  say("/.nofollow + /.vol", () => readFileSync(`/.nofollow${byNumber(descriptor)}/f`, "utf8")); say("/.resolve/1 + name", () => readFileSync(`/.resolve/1${base}/a/f`, "utf8")); say("/.resolve/1 + a link in the middle", () => readFileSync(`/.resolve/1${base}/l/f`, "utf8"));
  say("/.vol, no link anywhere", () => { closeSync(openSync(`${byNumber(descriptor)}/f`, constants.O_RDONLY | anyLink)); return "opened"; });
  say("/dev/fd/N itself", () => statSync(`/dev/fd/${descriptor}/f`).size);
  closeSync(descriptor); rmSync(base, { recursive: true, force: true });
});
it.runIf(mac).each(Object.keys(attempts))("%s", async (what) => {
  const control = await attack(what, "/.vol (the old way)", 20);
  await attack(what, "/.nofollow/.vol", 5);
  const product = await attack(what, "inFolder (the product)", 60);
  expect(product.leaks).toBe(0); expect(product.tries).toBeGreaterThan(20_000);
  void control;
}, 300_000);
it.runIf(mac)("stepping up and down, as a move does", async () => {
  // As in a move: the folder is swapped for a link, and the thing goes from the folder to the one above it and back.
  const base = realpathSync.native(mkdtempSync(join(tmpdir(), "nh-step-"))), linked = join(base, "linked"), a = join(linked, "a"), outside = join(base, "outside");
  mkdirSync(join(a, "deep"), { recursive: true }); mkdirSync(join(outside, "deep"), { recursive: true }); mkdirSync(join(linked, "stay"));
  writeFileSync(join(outside, "f"), "OUTSIDE"); writeFileSync(join(outside, "deep", "f"), "OUTSIDE");
  const { openFiles } = await import("@newharness/core/workspace/files"), files = openFiles(linked, { caller: "person" });
  const child = fork(join(import.meta.dirname, "swap.mjs"), [a, outside, "0", "dir"], { execArgv: [] });
  let swaps = 0; child.on("message", (m: { count?: number }) => { swaps = m.count ?? swaps; }); await new Promise((done) => { child.once("message", done); });
  const seen = () => JSON.stringify([readdirSync(base).sort(), readdirSync(outside).sort(), readdirSync(join(outside, "deep")).sort(), readFileSync(join(outside, "f"), "utf8")]), before = seen();
  writeFileSync(join(linked, "stay", "f"), "INSIDE");
  let went = 0, refused = 0; const reasons: Record<string, number> = {};
  const all = ["stay/f", "a/f", "a/deep/f"];
  for (const end = Date.now() + 150_000; Date.now() < end;) {
    for (const from of all) for (const to of all) if (from !== to) try { await files.move(from, to); went++; } catch (error) { refused++; const key = (error as Error).message.replace(/nh-[0-9a-f]+/, "nh-N").slice(0, 70); reasons[key] = (reasons[key] ?? 0) + 1; }
    await new Promise((next) => { setImmediate(next); });
  }
  const over = new Promise((done) => { child.once("exit", done); }); child.send("stop"); await over;
  console.log(`darwin ${release()} moves through folders: ${went} went, ${refused} refused, ${swaps} swaps ${JSON.stringify(reasons)}`);
  expect(seen()).toBe(before); expect(went).toBeGreaterThan(100);
  const everything = readdirSync(linked, { recursive: true, withFileTypes: true }).filter((each) => each.isFile());
  console.log("left inside:", everything.map((each) => join(each.parentPath, each.name).slice(linked.length)).join(" "));
  expect(everything.map((each) => readFileSync(join(each.parentPath, each.name), "utf8"))).toEqual(["INSIDE"]);
  rmSync(base, { recursive: true, force: true });
}, 300_000);
it.runIf(mac)("the control did find the hole", () => {
  console.log(JSON.stringify(found, null, 1));
  expect(Object.values(found).filter((each) => (each["/.vol (the old way)"]?.leaks ?? 0) > 0).length).toBeGreaterThan(5);
});

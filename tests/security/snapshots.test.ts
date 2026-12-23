import { spawn, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { chmodSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, readlinkSync, symlinkSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { expect, it } from "vitest";
import { Snapshots } from "../../packages/core/src/snapshots/snapshots.ts";
import { States } from "../../packages/core/src/snapshots/states.ts";

const sha256 = (text: string) => createHash("sha256").update(text).digest("hex");
function open() {
  const base = mkdtempSync("/data/snapshots-test-");
  const [root, folder] = [join(base, "store"), join(base, "ws")];
  mkdirSync(folder);
  const put = (path: string, text = path) => { mkdirSync(dirname(join(base, path)), { recursive: true }); writeFileSync(join(base, path), text); };
  const store = new Snapshots(root);
  return { base, root, folder, put, store, states: store.of("w", folder) };
}

it("leaves out what git ignores", async () => {
  const { folder, put, states } = open();
  const rules: Record<string, string> = {
    ".gitignore": "*.log\r\n!keep.log\n/only-top\na/**/b\nbuild/\n# no rule\n\\#rule\n\\!bang\ntrailing \nspace\\ \n**/deep/x\ndocs/*.txt\n!docs/b.txt\nq?.c\n[a-c]1\n[!a-c]2\ncache/*\n!cache/keep\n/sub/taken\nCase\nall/**\n!all/\n",
    "sub/.gitignore": "!x.log\n!taken/\n/only-here\ninner/\n",
    "sub/taken/.gitignore": "b.txt\n",
    "ignored-by-exclude/.gitignore": "!y.tmp\n",
    ".git/info/exclude": "*.tmp\n",
  };
  const folders = ["", "a", "a/x", "a/x/y", "build", "docs", "cache", "cache/keep", "sub", "sub/taken", "sub/inner", "sub/a/z", "deep", "sub/deep", "all", "all/of", "ignored-by-exclude"];
  const names = ["b", "x", "x.log", "keep.log", "only-top", "only-here", "#rule", "!bang", "trailing", "space ", "b.txt", "a.txt", "q1.c", "q.c", "a1", "d1", "d2", "a2", "x.tmp", "y.tmp", "case", "Case", "taken.txt"];
  const paths = folders.flatMap((at) => names.map((name) => (at ? `${at}/${name}` : name)));
  expect(spawnSync("git", ["init", "-q", folder]).status).toBe(0);
  for (const [path, text] of Object.entries(rules)) put(`ws/${path}`, text);
  const made = paths.filter((path) => { try { put(`ws/${path}`); return true; } catch { return false; /* A folder has that name. */ } });
  expect(made.length).toBeGreaterThan(200);
  const said = spawnSync("git", ["-C", folder, "-c", "core.excludesFile=/dev/null", "-c", "core.ignorecase=false", "check-ignore", "--no-index", "--stdin", "-z"], { input: made.join("\0"), encoding: "utf8" });
  const ignored = new Set(said.stdout.split("\0").filter(Boolean));
  expect(ignored.size, said.stderr).toBeGreaterThan(50);
  const taken = await states.take();
  if (!("snapshot" in taken)) throw new Error(taken.reason);
  for (const path of made) expect(await states.hashOf(taken.snapshot, path) === undefined, path).toBe(ignored.has(path));
});

it("puts links back as links, and follows none", async () => {
  const { base, folder, put, states } = open();
  put("outside/kept.txt", "kept");
  put("ws/sub/kept.txt", "before");
  symlinkSync("../outside", join(folder, "link"));
  const taken = await states.take();
  if (!("snapshot" in taken)) throw new Error(taken.reason);
  spawnSync("sh", ["-c", "rm -r sub link; ln -s ../outside sub; ln -s ../outside newer; mkfifo link"], { cwd: folder });
  expect(await states.restore(taken.snapshot)).toEqual({ restored: 2, removed: 1, failed: [] });
  expect([readlinkSync(join(folder, "link")), readdirSync(folder).sort(), lstatSync(join(folder, "sub")).isDirectory()]).toEqual(["../outside", ["link", "sub"], true]);
  expect([readFileSync(join(folder, "sub/kept.txt"), "utf8"), readdirSync(join(base, "outside")), readFileSync(join(base, "outside/kept.txt"), "utf8")]).toEqual(["before", ["kept.txt"], "kept"]);
});

it("leaves alone what has no readable name or is no file", async () => {
  const { folder, put, states } = open();
  put("ws/a.txt", "before");
  const name = Buffer.concat([Buffer.from(`${folder}/`), Buffer.from([0x61, 0xff, 0x62])]);
  writeFileSync(name, "mine");
  spawnSync("mkfifo", [join(folder, "pipe")]);
  const taken = await states.take();
  if (!("snapshot" in taken)) throw new Error(taken.reason);
  expect(taken).toMatchObject({ files: 1, leftOut: 1 });
  put("ws/a.txt", "after");
  expect(await states.restore(taken.snapshot)).toEqual({ restored: 1, removed: 0, failed: [] });
  expect([readFileSync(name, "utf8"), lstatSync(join(folder, "pipe")).isFIFO()]).toEqual(["mine", true]);
});

it("removes nothing newer from a folder that it may not look into, and says so", async () => {
  const { folder, put, states } = open();
  put("ws/a.txt");
  const taken = await states.take();
  if (!("snapshot" in taken)) throw new Error(taken.reason);
  put("ws/shut/new.txt");
  chmodSync(join(folder, "shut"), 0);
  expect(await states.restore(taken.snapshot)).toEqual({ restored: 0, removed: 0, failed: ["shut"] });
  chmodSync(join(folder, "shut"), 0o755);
  expect(readFileSync(join(folder, "shut/new.txt"), "utf8")).toBe("ws/shut/new.txt");
});

/** Swaps the folder `ws/a` and a link that leads out of `ws` for each other until it is ended, and says when it has done so 10,000 times. */
const swapping = `
  const { mkdirSync, renameSync, rmSync, symlinkSync, writeFileSync } = require("node:fs");
  const again = () => {
    for (const path of ["ws/a", "ws/link", "ws/folder"]) rmSync(path, { recursive: true, force: true });
    mkdirSync("ws/a/sub", { recursive: true });
    for (const path of ["ws/a/kept.txt", "ws/a/sub/kept.txt", "ws/a/newer.txt"]) writeFileSync(path, "inside " + Math.random());
    symlinkSync("../outside", "ws/link");
  };
  again();
  process.stdout.write("ready");
  for (let i = 1; ; i++) {
    try { renameSync("ws/a", "ws/folder"); renameSync("ws/link", "ws/a"); renameSync("ws/a", "ws/link"); renameSync("ws/folder", "ws/a"); } catch { try { again(); } catch {} }
    if (i === 10000) process.stdout.write("enough");
  }`;

it("does not enter a folder that is swapped for a link meanwhile", async () => {
  const { base, root, folder, put, store, states } = open();
  for (const path of ["outside/kept.txt", "outside/sub/kept.txt", "outside/newer.txt"]) put(path, "outside");
  for (const path of ["ws/a/kept.txt", "ws/a/sub/kept.txt", "ws/b.txt"]) put(path, "before");
  const before = await states.take();
  if (!("snapshot" in before)) throw new Error(before.reason);
  const child = spawn(process.execPath, ["-e", swapping], { cwd: base, stdio: ["ignore", "pipe", "inherit"] });
  const ended = new Promise((resolve) => child.once("close", resolve));
  let said = "";
  await new Promise<void>((resolve) => child.stdout.on("data", (chunk: Buffer) => { said += chunk.toString(); resolve(); }));
  // In this thread, because starting one takes longer than the work.
  const here = new States({ store: root, workspaceId: "w", folder }, { alive() {}, room: async () => {} });
  const done = { taken: 0, restored: 0 };
  try {
    for (let i = 0; i < 150 || !said.includes("enough") || !done.taken; i++) {
      await here.take().then(() => { done.taken++; }, () => undefined);
      await here.changes(before.snapshot).catch(() => undefined);
      await here.restore(before.snapshot).then(() => { done.restored++; }, () => undefined);
      for (const path of ["a/kept.txt", "a/newer.txt", "a/sub/kept.txt"]) await here.restoreFile(before.snapshot, path).catch(() => undefined);
    }
  } finally { child.kill("SIGKILL"); await ended; }
  expect(done.restored).toBeGreaterThan(100);
  expect(readdirSync(join(base, "outside"), { recursive: true }).sort()).toEqual(["kept.txt", "newer.txt", "sub", "sub/kept.txt"]);
  for (const path of ["kept.txt", "newer.txt", "sub/kept.txt"]) expect(readFileSync(join(base, "outside", path), "utf8")).toBe("outside");
  expect(await store.missing([sha256("outside")])).toEqual([sha256("outside")]);
  expect((await states.restore(before.snapshot)).failed).toEqual([]);
  expect(readdirSync(folder, { recursive: true }).filter((name) => !String(name).endsWith(".tmp")).sort()).toEqual(["a", "a/kept.txt", "a/sub", "a/sub/kept.txt", "b.txt"]);
  for (const path of ["a/kept.txt", "a/sub/kept.txt"]) expect(readFileSync(join(folder, path), "utf8")).toBe("before");
}, 120_000);

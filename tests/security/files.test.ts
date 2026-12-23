import { spawn } from "node:child_process";
import { closeSync, existsSync, fstatSync, mkdirSync, mkdtempSync, openSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, it } from "vitest";
import { Checkpoints } from "../../packages/core/src/workspace/checkpoints.ts";
import { openFiles } from "../../packages/core/src/workspace/files.ts";
import { sandboxSource } from "../../packages/core/src/workspace/engines/sandbox.ts";
import { LocalWorkspace } from "../../packages/core/src/workspace/local.ts";

/** Swaps the folder `ws/a` and a link that leads out of `ws` for each other until it is ended, and says when it has done so 10,000 times. */
const swapping = `
  const { mkdirSync, renameSync, rmSync, symlinkSync } = require("node:fs");
  const again = () => {
    for (const path of ["ws/a", "ws/link", "ws/folder"]) rmSync(path, { recursive: true, force: true });
    mkdirSync("ws/a/sub", { recursive: true });
    symlinkSync("../outside", "ws/link");
  };
  again();
  process.stdout.write("ready");
  for (let i = 1; ; i++) {
    // A write that finds nothing there makes the folder itself, which is then in the way.
    try { renameSync("ws/a", "ws/folder"); renameSync("ws/link", "ws/a"); renameSync("ws/a", "ws/link"); renameSync("ws/folder", "ws/a"); } catch { try { again(); } catch {} }
    if (i === 10000) process.stdout.write("enough");
  }`;

it("a folder that is swapped for a link meanwhile leads no change outside", async () => {
  const base = mkdtempSync("/data/files-test-");
  for (const path of ["ws/a/sub", "outside/sub"]) mkdirSync(join(base, path), { recursive: true });
  for (const path of ["outside/kept.txt", "outside/sub/kept.txt"]) writeFileSync(join(base, path), "kept");
  const outside = () => readdirSync(join(base, "outside"), { recursive: true }).sort();
  const before = outside();
  const child = spawn(process.execPath, ["-e", swapping], { cwd: base, stdio: ["ignore", "pipe", "inherit"] });
  const ended = new Promise((resolve) => child.once("close", resolve));
  let said = "";
  await new Promise<void>((resolve) => child.stdout.on("data", (chunk: Buffer) => { said += chunk.toString(); resolve(); }));
  const files = openFiles(join(base, "ws"), { caller: "model" });
  let done = 0;
  const attempt = (work: Promise<unknown>) => work.then(() => { done++; }, () => undefined);
  try {
    for (let i = 0; i < 2000 || !said.includes("enough"); i++) {
      await attempt(files.writeBytes(`a/f${i % 50}`, Buffer.from("x")));
      if (i % 4 === 0) await attempt(files.writeBytes(`a/sub/f${i % 50}`, Buffer.from("x")));
      if (i % 5 === 0) await attempt(files.remove("a/kept.txt"));
      if (i % 7 === 0) await attempt(files.remove("a/sub", { everything: true }));
      if (i % 9 === 0) await attempt(files.move("a/kept.txt", `taken${i}`));
    }
  } finally { child.kill("SIGKILL"); await ended; }
  expect(done).toBeGreaterThan(100);
  expect(outside()).toEqual(before);
  for (const path of ["kept.txt", "sub/kept.txt"]) expect(readFileSync(join(base, "outside", path), "utf8")).toBe("kept");
});

it("a file that a helper's running command has mounted by name is written in place, and only while it runs", async () => {
  const base = mkdtempSync("/data/files-test-");
  for (const path of ["ws", "spill", "tmp"]) mkdirSync(join(base, path));
  const file = join(base, "ws/mine.txt");
  writeFileSync(file, "old\n");
  const now = () => {
    const descriptor = openSync(file, "r");
    try { return { text: readFileSync(descriptor, "utf8"), ino: fstatSync(descriptor).ino }; } finally { closeSync(descriptor); }
  };
  const { ino } = now();
  const workspace = (files: string[] | null) => new LocalWorkspace({
    files, spillFolder: join(base, "spill"), commands: sandboxSource(() => ({ available: true })),
    roots: () => [{ inside: "/tmp", host: join(base, "tmp"), writable: true }, { inside: "/workspace", host: join(base, "ws"), writable: true }, { inside: "/spill", host: join(base, "spill"), writable: false }],
  });
  const helper = workspace(["mine.txt"]);
  const { handle } = await helper.runInBackground("touch /tmp/on; until grep -q new mine.txt; do sleep 0.05; done; echo helper >> mine.txt; touch /tmp/said; sleep 60");
  const there = async (name: string) => { for (let i = 0; i < 100 && !existsSync(join(base, "tmp", name)); i++) await new Promise((resolve) => setTimeout(resolve, 50)); return existsSync(join(base, "tmp", name)); };
  expect(await there("on")).toBe(true);
  await workspace(null).writeText("mine.txt", "new\n");
  expect(await there("said")).toBe(true);
  expect(now()).toEqual({ text: "new\nhelper\n", ino });
  await helper.stopBackground(handle);
  await workspace(null).writeText("mine.txt", "after\n");
  const after = now();
  expect([after.text, after.ino === ino]).toEqual(["after\n", false]);
});

it("a file that is still being written is in no snapshot, and does not keep the others out of it", async () => {
  const base = mkdtempSync("/data/files-test-");
  mkdirSync(join(base, "ws"));
  const file = (name: string, text: string) => writeFileSync(join(base, "ws", name), text);
  const checkpoints = new Checkpoints(join(base, "ws"), join(base, "store"));
  file("a.txt", "one\n");
  const taken = async () => { const answer = await checkpoints.take(); if (!("snapshot" in answer)) throw new Error(answer.reason); return answer.snapshot; };
  const first = await taken();
  file("a.txt", "two\n");
  file(".nh-0123456789ab.tmp", "half");
  expect((await checkpoints.changes(first)).map((change) => change.path)).toEqual(["a.txt"]);
  const second = await taken();
  file("a.txt", "three\n");
  await checkpoints.restore(second);
  expect([readFileSync(join(base, "ws/a.txt"), "utf8"), readFileSync(join(base, "ws/.nh-0123456789ab.tmp"), "utf8")]).toEqual(["two\n", "half"]);
});

import { execFileSync, spawn } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, readdirSync, renameSync, rmSync, symlinkSync, unlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import { type Entry, walk } from "./walk.ts";

let base: string;
let root: string;
const at = (path: string) => join(root, path);
const put = (path: string, text = path) => { mkdirSync(join(at(path), ".."), { recursive: true }); writeFileSync(at(path), text); };
beforeEach(() => { base = mkdtempSync(join(tmpdir(), "nh-walk-")); root = join(base, "root"); mkdirSync(root); });
afterEach(() => { rmSync(base, { recursive: true, force: true }); });

type Seen = Pick<Entry, "kind" | "problem"> & { text?: string; target?: string };
/** What a walk gives, by path. Bytes that are not text are read as Latin letters, so that each stays itself. */
async function seen(options?: Parameters<typeof walk>[1], each: (entry: Entry) => void = () => {}): Promise<Record<string, Seen>> {
  const all: Record<string, Seen> = {};
  for await (const entry of walk(root, options)) {
    const { kind, problem, file, target } = entry;
    each(entry);
    all[entry.path.toString("latin1")] = { kind, ...(problem && { problem }), ...(target && { target: target.toString() }), ...(file && { text: await file.readFile("utf8") }) };
  }
  return all;
}
/** Every file this process has open. */
const openFiles = () => readdirSync(process.platform === "linux" ? "/proc/self/fd" : "/dev/fd").length;

it("says of each entry what it is, opens files only, and names what it could not open", async () => {
  put("src/a.txt");
  put(".hidden");
  put("back\\slash");
  put("no", "secret");
  chmodSync(at("no"), 0);
  mkdirSync(at("empty"));
  put("closed/x");
  chmodSync(at("closed"), 0);
  symlinkSync("/etc", at("away"));
  execFileSync("mkfifo", [at("pipe")]);
  // A Mac refuses such a name.
  const odd = process.platform === "linux";
  if (odd) writeFileSync(Buffer.concat([Buffer.from(`${root}/odd`), Buffer.from([0xff])]), "odd");
  // The administrator of a machine can read everything.
  const everything = process.getuid?.() === 0;
  const refused = "The server has no right to read it.";
  try {
    expect(await seen()).toEqual({
      src: { kind: "folder" }, "src/a.txt": { kind: "file", text: "src/a.txt" }, ".hidden": { kind: "file", text: ".hidden" }, "back\\slash": { kind: "file", text: "back\\slash" },
      empty: { kind: "folder" }, away: { kind: "link", target: "/etc" }, pipe: { kind: "other" },
      ...(odd && { "odd\u00ff": { kind: "file", text: "odd" } }),
      ...(everything ? { no: { kind: "file", text: "secret" }, closed: { kind: "folder" }, "closed/x": { kind: "file", text: "closed/x" } } : { no: { kind: "file", problem: refused }, closed: { kind: "folder", problem: refused } }),
    });
  } finally { chmodSync(at("closed"), 0o700); }
});

it("gives size and time, and a folder before what is in it", async () => {
  put("a/b/c.txt", "12345");
  const order: string[] = [];
  await seen({}, (entry) => {
    order.push(entry.path.toString());
    expect(Math.abs(Date.now() - entry.modified.getTime())).toBeLessThan(60_000);
    if (entry.kind === "file") expect(entry.bytes).toBe(5);
  });
  expect(order).toEqual(["a", "a/b", "a/b/c.txt"]);
});

it("yields nothing from outside when a folder is swapped for a link at any moment", async () => {
  const outside = join(base, "outside");
  mkdirSync(join(outside, "deep"), { recursive: true });
  for (const name of ["secret", "deep/secret", "deep/0"]) writeFileSync(join(outside, name), "somebody else's");
  for (let i = 0; i < 5; i++) { put(`d/${i}`, "own"); put(`d/deep/${i}`, "own"); }
  symlinkSync(outside, join(base, "link"));
  const swap = () => { renameSync(at("d"), join(base, "aside")); renameSync(join(base, "link"), at("d")); };
  const swapBack = () => { renameSync(at("d"), join(base, "link")); renameSync(join(base, "aside"), at("d")); };
  let refused = 0;
  for (let run = 0; run < 200; run++) {
    // Each entry has two moments: just before it is opened, and just after it was given.
    let left = run % 26;
    let swapped = false;
    const moment = () => { if (left-- === 0) { swap(); swapped = true; } };
    const found = await seen({ skip: () => { moment(); return false; } }, moment);
    if (swapped) swapBack();
    for (const [path, entry] of Object.entries(found)) { expect(path).not.toContain("secret"); expect(entry.text ?? "own").toBe("own"); }
    if (found.d?.problem) { refused++; expect(found).toEqual({ d: { kind: "folder", problem: "It was changed or removed meanwhile." } }); }
    // What was opened stays what is read, whatever has its name by now.
    else expect(Object.keys(found)).toHaveLength(12);
  }
  expect(refused).toBeGreaterThan(0);
});

it("does not wait for a pipe that took the place of a file, and says what has gone", async () => {
  put("a");
  put("b");
  const found = await seen({ skip: (path) => {
    unlinkSync(at(path));
    if (path === "a") execFileSync("mkfifo", [at("a")]);
    return false;
  } });
  expect(found).toEqual({ a: { kind: "other" }, b: { kind: "file", problem: "It was changed or removed meanwhile." } });
});

it("holds one file open at a time, and none after the loop was left early or has ended", async () => {
  for (let i = 0; i < 100; i++) put(`deep/er/${i}`);
  const before = openFiles();
  let count = 0;
  for await (const entry of walk(root)) if (entry.kind === "file" && ++count === 3) { expect(openFiles()).toBe(before + 4); break; }
  expect(openFiles()).toBe(before);
  await seen();
  expect(openFiles()).toBe(before);
});

it("opens nothing in a folder that is skipped", async () => {
  put("node_modules/a/b.js");
  put("sub/node_modules/c.js");
  put("sub/x.ts");
  const asked: string[] = [];
  const found = await seen({ skip: (path, kind) => { asked.push(`${kind} ${path}`); return path.split("/").includes("node_modules"); } });
  expect(Object.keys(found).sort()).toEqual(["sub", "sub/x.ts"]);
  expect(asked.sort()).toEqual(["file sub/x.ts", "folder node_modules", "folder sub", "folder sub/node_modules"]);
});

it("asks again when a folder to be skipped took the place of a file", async () => {
  put("a");
  expect(await seen({ skip: (_, kind) => {
    if (kind === "folder") return true;
    unlinkSync(at("a"));
    put("a/b");
    return false;
  } })).toEqual({});
});

it("does not open folders without end that a command nested in each other", async () => {
  const child = spawn("python3", ["-c", 'import os\nfor _ in range(100):\n  os.mkdir("n" * 50); os.chdir("n" * 50)'], { cwd: root, stdio: "ignore" });
  expect(await new Promise((done) => { child.on("exit", done); })).toBe(0);
  const found = Object.values(await seen());
  expect(found).toHaveLength(81);
  expect(found.filter((entry) => entry.problem)).toEqual([{ kind: "folder", problem: "It lies too deep in other folders." }]);
});

it("fails when it is called off, and for a folder that is not there or is a link, instead of passing for an empty one", async () => {
  put("a");
  put("b");
  const before = openFiles();
  const stop = new AbortController();
  await expect(seen({ signal: stop.signal }, () => stop.abort())).rejects.toMatchObject({ name: "AbortError" });
  symlinkSync(root, join(base, "to-root"));
  for (const path of ["nowhere", "to-root"]) await expect(walk(join(base, path)).next()).rejects.toHaveProperty("code");
  expect(openFiles()).toBe(before);
});

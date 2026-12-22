import { mkdirSync, mkdtempSync, realpathSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { beforeEach, describe, expect, it } from "vitest";
import { sandboxSource } from "./engines/sandbox.ts";
import { LocalWorkspace } from "./local.ts";
import { type SearchAsk, searchInWorker } from "./search.ts";

let base: string;
let root: string;
beforeEach(() => {
  base = realpathSync(mkdtempSync(join(tmpdir(), "nh-search-")));
  root = join(base, "ws");
  mkdirSync(root);
});
const never = () => new AbortController().signal;
const put = (path: string, text: string) => { mkdirSync(join(root, path, ".."), { recursive: true }); writeFileSync(join(root, path), text); };
const find = (mode: "names" | "content", pattern: string, options: { folder?: string; limit?: number; signal?: AbortSignal } = {}) =>
  searchInWorker({ mode, pattern, limit: options.limit ?? 50, root, folder: options.folder ?? "" }, options.signal ?? never());

const endless = { content: "(a+)+$", names: "*a".repeat(20) + "b" };
const endlessLine = `${"a".repeat(40)}!`;
const endlessName = `${"a".repeat(80)}c`;

/** The longest time in which nothing else on the server could have been answered. */
async function longestGap<T>(work: Promise<T>): Promise<{ result: T; gap: number; took: number }> {
  const started = performance.now();
  let last = started;
  let gap = 0;
  const look = () => { const now = performance.now(); gap = Math.max(gap, now - last); last = now; };
  const timer = setInterval(look, 50);
  try { const result = await work; look(); return { result, gap, took: performance.now() - started }; } finally { clearInterval(timer); }
}

describe("a search that would never end", () => {
  it("is stopped when its pattern is the reason, keeps what it found, says so to the model, and holds nobody up", async () => {
    put("a.txt", `a\n${endlessLine}\n`);
    const workspace = new LocalWorkspace({ spillFolder: base, commands: sandboxSource(() => ({ available: false, reason: "test" })), roots: () => [{ inside: "/workspace", host: root, writable: true }] });
    const { result, gap, took } = await longestGap(Promise.all([find("content", endless.content), workspace.search("content", endless.content, undefined, 50, never())]));
    expect(result[0]).toEqual({ hits: ["a.txt:1:a"], more: false, cut: "time" });
    expect(result[1]).toEqual({ hits: ["a.txt:1:a"], more: false, note: "[Stopped after 10 seconds. Give a path or a simpler pattern.]" });
    expect(took).toBeGreaterThan(9_900);
    expect(took).toBeLessThan(12_000);
    expect(gap).toBeLessThan(500);
  });
  it("is stopped when a glob for names is the reason, whoever listed the names", async () => {
    put(endlessName, "");
    const names: SearchAsk = { mode: "names", pattern: endless.names, limit: 50, names: [endlessName] };
    const { result, gap, took } = await longestGap(Promise.all([find("names", endless.names), searchInWorker(names, never())]));
    for (const each of result) expect(each).toEqual({ hits: [], more: false, cut: "time" });
    expect(took).toBeLessThan(12_000);
    expect(gap).toBeLessThan(500);
  });
  it("ends at once when the person stops, and gives what it found", async () => {
    put("a.txt", `a\n${endlessLine}\n`);
    const stop = new AbortController();
    const searching = find("content", endless.content, { signal: stop.signal });
    await new Promise((done) => setTimeout(done, 1500));
    const stopped = performance.now();
    stop.abort();
    expect(await searching).toEqual({ hits: ["a.txt:1:a"], more: false, cut: "" });
    expect(performance.now() - stopped).toBeLessThan(500);
    expect(await find("content", "a", { signal: stop.signal })).toEqual({ hits: [], more: false, cut: "" });
  });
  it("makes a third search wait until one of two has ended", async () => {
    put("a.txt", `a\n${endlessLine}\n`);
    const stops = [new AbortController(), new AbortController(), new AbortController()] as const;
    const running = stops.slice(0, 2).map((stop) => find("content", endless.content, { signal: stop.signal }));
    const leaves = find("content", "a", { signal: stops[2].signal });
    let answered = false;
    const waits = find("content", "^a$").finally(() => { answered = true; });
    await new Promise((done) => setTimeout(done, 1000));
    expect(answered).toBe(false);
    // One that is stopped while it waits takes nobody's turn.
    stops[2].abort();
    expect((await leaves).hits).toEqual([]);
    expect(answered).toBe(false);
    stops[0].abort();
    expect((await waits).hits).toEqual(["a.txt:1:a"]);
    stops[1].abort();
    await Promise.all(running);
  });
});

describe("what is searched", () => {
  it("leaves out .git, node_modules and the contents of files over 2 MB", async () => {
    for (const path of [".git/config", "node_modules/x/needle.js", "src/node_modules/needle.js", "src/needle.js", ".hidden/needle.js"]) put(path, "needle");
    put("needle-large.txt", `needle\n${"x".repeat(2 * 1024 * 1024)}`);
    put("needle-binary", "needle\0");
    expect((await find("content", "needle")).hits).toEqual([".hidden/needle.js:1:needle", "src/needle.js:1:needle"]);
    expect((await find("names", "needle")).hits).toEqual([".hidden/needle.js", "needle-binary", "needle-large.txt", "src/needle.js"]);
    expect((await find("names", "config")).hits).toEqual([]);
  });
  it("follows no link, and names none", async () => {
    writeFileSync(join(base, "needle.txt"), "needle");
    symlinkSync("/etc", join(root, "etc"));
    symlinkSync(base, join(root, "up"));
    symlinkSync(join(base, "needle.txt"), join(root, "needle.txt"));
    for (const [mode, pattern] of [["content", "."], ["names", "*"], ["names", "**/hosts"]] as const) expect((await find(mode, pattern)).hits, pattern).toEqual([]);
    for (const folder of ["etc", "up", "up/ws"]) expect((await find("content", ".", { folder })).hits, folder).toEqual([]);
  });
  it("stays in the folder that was asked for and gives names from there", async () => {
    put("src/deep/a.ts", "one");
    put("b.ts", "one");
    expect((await find("content", "one", { folder: "src" })).hits).toEqual(["deep/a.ts:1:one"]);
    expect((await find("names", "*.ts", { folder: "src" })).hits).toEqual(["deep/a.ts"]);
    expect((await find("names", "*.ts", { folder: "gone" })).hits).toEqual([]);
  });
  it("stops at the limit and says that there is more", async () => {
    put("a.txt", "a\n".repeat(20));
    expect(await find("content", "a", { limit: 3 })).toEqual({ hits: ["a.txt:1:a", "a.txt:2:a", "a.txt:3:a"], more: true, cut: "" });
    expect(await find("content", "a", { limit: 20 })).toMatchObject({ more: false, cut: "" });
  });
  it("looks at 50,000 files and says when there were more", async () => {
    for (let folder = 0; folder < 51; folder++) {
      mkdirSync(join(root, `d${String(folder).padStart(2, "0")}`));
      for (let file = 0; file < (folder === 50 ? 1 : 1000); file++) writeFileSync(join(root, `d${String(folder).padStart(2, "0")}`, `f${file}`), "");
    }
    expect(await find("names", "d50")).toEqual({ hits: [], more: false, cut: "files" });
    expect(await find("names", "d49/f999")).toEqual({ hits: ["d49/f999"], more: false, cut: "files" });
  }, 60_000);
  it("says what is wrong with a pattern", async () => {
    await expect(find("content", "(")).rejects.toThrow("That pattern is not a valid regular expression.");
  });
  it("says so when its thread fails, and leaves room for the next", async () => {
    put("a.txt", "a");
    const broken = { mode: "content", pattern: "a", limit: 50, root: 5, folder: "" } as unknown as SearchAsk;
    for (let i = 0; i < 3; i++) await expect(searchInWorker(broken, never())).rejects.toThrow("This search could not be finished. Give a path or a simpler pattern.");
    expect((await find("content", "a")).hits).toEqual(["a.txt:1:a"]);
  });
});

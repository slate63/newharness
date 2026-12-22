import { mkdirSync, mkdtempSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, it } from "vitest";
import { sandboxSource } from "../../packages/core/src/workspace/engines/sandbox.ts";
import { LocalWorkspace } from "../../packages/core/src/workspace/local.ts";

const never = () => new AbortController().signal;
/** The same files, searched with the command sandbox and without it. */
function both() {
  const base = mkdtempSync("/data/search-test-");
  const [ws, spill] = [join(base, "ws"), join(base, "spill")];
  for (const path of [ws, spill, join(ws, "src")]) mkdirSync(path);
  writeFileSync(join(ws, "src/needle.ts"), "one needle\n");
  writeFileSync(join(ws, "a".repeat(80)), "");
  writeFileSync(join(base, "secret-needle.txt"), "needle");
  symlinkSync("../secret-needle.txt", join(ws, "secret-needle.txt"));
  symlinkSync("/etc", join(ws, "etc"));
  const make = (sandbox: { available: true } | { available: false; reason: string }) => new LocalWorkspace({ spillFolder: spill, commands: sandboxSource(() => sandbox), roots: () => [{ inside: "/workspace", host: ws, writable: true }] });
  return [make({ available: true }), make({ available: false, reason: "test" })] as const;
}

it("a search finds the same files with and without the sandbox, and follows no link", async () => {
  for (const workspace of both()) {
    expect((await workspace.search("names", "*needle*", undefined, 50, never())).hits).toEqual(["src/needle.ts"]);
    expect((await workspace.search("names", "**/hosts", undefined, 50, never())).hits).toEqual([]);
    expect((await workspace.search("content", "needle", undefined, 50, never())).hits).toEqual(["src/needle.ts:1:one needle"]);
  }
});

it("a glob that never ends holds nobody up, with the sandbox or without it", async () => {
  let last = performance.now();
  let gap = 0;
  const look = () => { const now = performance.now(); gap = Math.max(gap, now - last); last = now; };
  const timer = setInterval(look, 50);
  try {
    const found = await Promise.all(both().map((workspace) => workspace.search("names", `${"*a".repeat(20)}b`, undefined, 50, never())));
    look();
    for (const each of found) expect(each).toEqual({ hits: [], more: false, note: "[Stopped after 10 seconds. Give a path or a simpler pattern.]" });
  } finally { clearInterval(timer); }
  expect(gap).toBeLessThan(500);
}, 30_000);

import { closeSync, existsSync, mkdirSync, mkdtempSync, openSync, readdirSync, readFileSync, renameSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { beforeEach, expect, it } from "vitest";
import { openInside } from "../../packages/sandbox/src/index.ts";
import { sandboxSource } from "../../packages/core/src/workspace/engines/sandbox.ts";
import { LocalWorkspace } from "../../packages/core/src/workspace/local.ts";

let base: string;
let ws: string;
beforeEach(() => {
  base = mkdtempSync("/data/offered-test-");
  ws = join(base, "ws");
  for (const path of ["ws/.git/hooks", "ws/sub", "outside", "tmp", "spill"]) mkdirSync(join(base, path), { recursive: true });
  for (const path of ["ws/a.txt", "ws/sub/b.txt", "outside/secret.txt"]) writeFileSync(join(base, path), `${path}\n`);
});
/** A folder of somebody's own, which the person may change. */
const offered = (files: string[] | null = null) => new LocalWorkspace({
  files, spillFolder: join(base, "spill"), commands: sandboxSource(() => ({ available: true })),
  roots: () => [{ inside: "/workspace", host: ws, writable: true, commands: "read" }, { inside: "/tmp", host: join(base, "tmp"), writable: true }],
});
const run = (command: string, files: string[] | null = null) => offered(files).run(command, { timeoutMs: 20_000, signal: new AbortController().signal });

it("a command reads an offered folder and changes nothing in it, also one of a helper with files of its own", async () => {
  for (const files of [null, ["sub"], ["a.txt"], []]) {
    expect((await run("cat /workspace/a.txt", files)).output.trim()).toBe("ws/a.txt");
    for (const command of ["echo x > /workspace/x", "echo x > a.txt", "echo x > sub/b.txt", "rm a.txt", "rm -rf sub", "mv sub other", "mkdir made", "touch a.txt", "chmod 777 a.txt", "ln a.txt hard", "echo x > .git/config", "mount -o remount,rw /workspace", "umount /workspace"]) {
      expect((await run(command, files)).exitCode, command).not.toBe(0);
    }
    expect((await run("echo x > /workspace/x", files)).output).toContain("[Commands cannot write in this folder. Use edit or write.]");
    expect((await run("echo x > /tmp/x && cat /tmp/x", files)).output.trim()).toBe("x");
  }
  expect(readdirSync(ws, { recursive: true }).sort()).toEqual([".git", ".git/hooks", "a.txt", "sub", "sub/b.txt"]);
  expect(readFileSync(join(ws, "a.txt"), "utf8")).toBe("ws/a.txt\n");
});

it("what somebody else makes there while a command runs is not removed after it", async () => {
  const running = run("touch /tmp/started; until [ -e .vscode ]; do sleep 0.05; done; echo seen");
  // Only once the command runs, because what was there before it is never removed.
  await expect.poll(() => existsSync(join(base, "tmp/started")), { timeout: 20_000 }).toBe(true);
  mkdirSync(join(ws, ".vscode"));
  writeFileSync(join(ws, ".vscode/settings.json"), "{}");
  expect((await running).output.trim()).toBe("seen");
  expect(existsSync(join(ws, ".vscode/settings.json"))).toBe(true);
});

it("no command starts when a link was put in the folder's place", async () => {
  renameSync(ws, `${ws}.old`);
  symlinkSync(join(base, "outside"), ws);
  await expect(run("cat /workspace/secret.txt")).rejects.toThrow("is not there, or is a link");
  await expect(offered().runInBackground("cat /workspace/secret.txt")).rejects.toThrow("is not there, or is a link");
  expect(openInside(ws, join(ws, "secret.txt"))).toBeUndefined();
  expect(openInside(ws, ws)).toBeUndefined();
});

it("what is open already can still be the start, by its descriptor", () => {
  const folder = openSync(join(base, "outside"), "r");
  try {
    const file = openInside(`/proc/self/fd/${folder}`, `/proc/self/fd/${folder}/secret.txt`);
    expect(file).toBeDefined();
    closeSync(file as number);
  } finally { closeSync(folder); }
});

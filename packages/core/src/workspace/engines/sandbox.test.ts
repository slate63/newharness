import { EventEmitter } from "node:events";
import { PassThrough } from "node:stream";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { SandboxPolicy } from "@newharness/sandbox";
import { beforeEach, expect, it, vi } from "vitest";
import { openFiles, type WorkspaceFiles } from "../files.ts";
import type { CommandEngine, EnginePlace } from "./engine.ts";
import type { Root } from "../workspace.ts";
import { isMounted, runsInSandbox, sandboxSource } from "./sandbox.ts";

/** What a command does, in place of the real sandbox, which this computer may have or not. */
let command: (policy: SandboxPolicy) => Promise<void>;
let said = "";
let child: EventEmitter & { kill: () => void; stdout?: PassThrough };
vi.mock("@newharness/sandbox", async (original) => ({
  ...await original<typeof import("@newharness/sandbox")>(),
  runSandboxed: async (policy: SandboxPolicy) => { await command(policy); return { exitCode: 0, output: said, timedOut: false, truncated: false }; },
  spawnSandboxed: () => child,
}));

let ws: string;
let person: WorkspaceFiles;
let egress: () => Promise<undefined>;
/** How often it was told that a command in the background ended. */
let ends: number;
let open: (files?: string[], root?: Partial<Root>) => CommandEngine;
const signal = new AbortController().signal;
const refused = { fileCode: "EBUSY" };
beforeEach(() => {
  const base = mkdtempSync(join(tmpdir(), "nh-sandbox-"));
  ws = join(base, "ws");
  mkdirSync(ws);
  command = async () => {};
  said = "";
  ends = 0;
  child = Object.assign(new EventEmitter(), { kill: () => { child.emit("close", null); } });
  egress = async () => undefined;
  person = openFiles(ws, { caller: "person", commandRuns: () => runsInSandbox(base) });
  open = (files, root) => sandboxSource(() => ({ available: true })).open({
    userId: "u", conversationId: "c", workspaceId: base, folder: "/workspace", roots: () => [{ inside: "/workspace", host: ws, writable: true, ...root }],
    files: files ?? null, spillFolder: base, egressSocket: () => egress(), refusedHosts: () => [], hosts: () => [], ended: () => { ends++; },
  } satisfies EnginePlace);
});

it("a workspace counts as one with a command while one runs, in the foreground or background", async () => {
  command = async () => { await expect(person.writeBytes(".envrc", Buffer.from("x"))).rejects.toMatchObject(refused); await person.writeBytes("a.txt", Buffer.from("a")); };
  await open().run("x", { signal });
  await person.writeBytes(".envrc", Buffer.from("mine"));
  const engine = open();
  const { handle } = await engine.runInBackground?.("x") ?? {};
  await expect(person.remove(".envrc")).rejects.toMatchObject(refused);
  expect(engine.background()).toMatchObject([{ handle, running: true, endedAt: null }]);
  await engine.close();
  await person.remove(".envrc");
  expect(existsSync(join(ws, "a.txt"))).toBe(true);
});

it("a protected file that a person saves while a command starts is never removed as one the command made", async () => {
  // Asked for between the look at what is there and the start.
  let late: Promise<unknown> = Promise.resolve();
  egress = async () => { late = person.writeBytes(".envrc", Buffer.from("late")).catch((error: unknown) => error); await late; return undefined; };
  await open().run("x", { signal });
  expect(await late).toMatchObject(refused);
  egress = async () => undefined;
  // Let through before the command came: it is on the disk before the command starts.
  const saved = person.writeBytes(".envrc", Buffer.alloc(3 * 1024 * 1024, "m"));
  let there = false;
  command = async () => { there = existsSync(join(ws, ".envrc")); };
  // Long enough for the save to have begun, and far from its end.
  await new Promise((done) => { setImmediate(done); });
  await open().run("x", { signal });
  await saved;
  expect(there).toBe(true);
  expect(readFileSync(join(ws, ".envrc")).length).toBe(3 * 1024 * 1024);
});

it("a protected file that a command makes is removed, and nothing stays held when a command cannot start", async () => {
  command = async () => { writeFileSync(join(ws, ".envrc"), "bad"); };
  expect((await open().run("x", { signal })).output).toContain("[Removed because it is protected: .envrc]");
  expect(existsSync(join(ws, ".envrc"))).toBe(false);
  writeFileSync(join(ws, "mine.txt"), "");
  command = async () => { expect(isMounted(join(ws, "mine.txt"))).toBe(true); throw new Error("no"); };
  await expect(open(["mine.txt"]).run("x", { signal })).rejects.toThrow("no");
  expect(isMounted(join(ws, "mine.txt"))).toBe(false);
  egress = async () => { throw new Error("no socket"); };
  await expect(open().run("x", { signal })).rejects.toThrow("no socket");
  await expect(open().runInBackground?.("x")).rejects.toThrow("no socket");
  await person.writeBytes(".envrc", Buffer.from("mine"));
});

it("where commands only read, nothing is mounted for writing, and what is new after a command stays", async () => {
  for (const files of [undefined, ["mine.txt"], []]) {
    for (const name of [".envrc", "mine.txt"]) rmSync(join(ws, name), { force: true });
    writeFileSync(join(ws, "mine.txt"), "");
    let seen: SandboxPolicy | undefined;
    // Somebody else saves a file with a name that counts elsewhere as made by the command.
    command = async (policy) => { seen = policy; expect(isMounted(join(ws, "mine.txt"))).toBe(false); writeFileSync(join(ws, ".envrc"), "theirs"); };
    said = "bash: x: Read-only file system";
    const { output } = await open(files, { commands: "read" }).run("x", { signal });
    expect(output).toBe("bash: x: Read-only file system\n[Commands cannot write in this folder. Use edit or write.]");
    expect(seen?.mounts).toEqual([{ host: ws, inside: "/workspace", writable: false, noLink: true }]);
    expect(seen?.writablePaths ?? []).toEqual([]);
    expect(readFileSync(join(ws, ".envrc"), "utf8")).toBe("theirs");
    said = "fine";
    expect((await open(files, { commands: "read" }).run("x", { signal })).output).toBe("fine");
  }
});

it("a background command has ended once all it printed can be read, and it is known who stopped it", async () => {
  const engine = open();
  const stdout = new PassThrough();
  child = Object.assign(new EventEmitter(), { stdout, kill: () => { child.emit("close", null); } });
  const { outputPath } = await engine.runInBackground?.("x") ?? { outputPath: "" };
  const text = "x".repeat(3_000_000);
  stdout.end(text);
  await new Promise((done) => { stdout.once("end", done); });
  child.emit("close", 1);
  // It is over, but its output is still being saved: too late to stop it.
  expect(engine.background()).toMatchObject([{ running: true }]);
  expect(await engine.stopBackground?.("bg1", "person")).toBe(false);
  expect(engine.background()).toMatchObject([{ running: false, exitCode: 1 }]);
  expect(engine.background()[0]?.stoppedBy).toBeUndefined();
  expect(readFileSync(join(ws, "..", outputPath.slice("/spill/".length)), "utf8")).toBe(text);
  expect(ends).toBe(1);

  child = Object.assign(new EventEmitter(), { kill: () => { child.emit("close", null); } });
  for (const by of ["person", undefined] as const) {
    const { handle } = await engine.runInBackground?.("y") ?? { handle: "" };
    expect(await engine.stopBackground?.(handle, by)).toBe(true);
  }
  expect(engine.background().map(({ stoppedBy }) => stoppedBy)).toEqual([undefined, "person", "assistant"]);
  expect(ends).toBe(3);
});

// TEMPORARY. Is taken out again.
import { spawn, type ChildProcess } from "node:child_process";
import { mkdtempSync } from "node:fs";
import { expect, it } from "vitest";
import { startProgram } from "../../packages/core/src/workspace/programs.ts";
import { openSandboxed } from "../../packages/core/src/workspace/terminal-source.ts";
import { endSandboxed, runSandboxed, spawnSandboxed, type SandboxPolicy } from "../../packages/sandbox/src/index.ts";
import { processes } from "./processes-proof.ts";

const wait = (ms: number) => new Promise<void>((r) => { setTimeout(r, ms); });
const spin = async (ms: number) => { for (const at = performance.now(); performance.now() - at < ms;) await new Promise<void>((r) => { setImmediate(r); }); };
const home = mkdtempSync("/data/orphan-");
const policy: SandboxPolicy = { mounts: [{ host: home, inside: "/workspace", writable: true }], protectedPaths: [], workingDirectory: "/workspace", home: "/workspace" };
const alive = (word: string) => processes().filter((l) => !l.includes("state=Z") && l.includes(word));
const child = async (start: () => ChildProcess, ms: number) => { const c = start(); c.stdout?.resume(); c.stderr?.resume(); c.stdin?.on("error", () => undefined); const over = new Promise<true>((r) => { c.once("close", () => r(true)); }); await spin(ms); endSandboxed(c); return Promise.race([over, wait(900).then(() => false)]); };
const command = ["/bin/bash", "-c", "sleep 66"];
const ways: [string, (ms: number) => Promise<boolean>][] = [
  ["a command in the background", (ms) => child(() => spawnSandboxed(policy, command), ms)],
  ["an MCP server", (ms) => child(() => startProgram({ home, install: `${home}/i`, bundle: null, extra: [] }, command, { KEY: "x" }), ms)],
  ["a command that is stopped", async (ms) => { const stop = new AbortController(); const over = runSandboxed(policy, command, { timeoutMs: 60_000, signal: stop.signal }).then(() => true); await spin(ms); stop.abort(); return Promise.race([over, wait(900).then(() => false)]); }],
  ["a terminal", async (ms) => { const t = await openSandboxed(policy, { cols: 80, rows: 24 }, async () => ""); const over = new Promise<true>((r) => { t.onEnd(() => r(true)); }); t.write(Buffer.from("sleep 66\r")); await spin(ms); t.end(); return Promise.race([over, wait(900).then(() => false)]); }],
];
it("O1 nothing is left of a sandbox that is ended while it begins", async () => {
  for (const [name, end] of ways) {
    const left: string[] = [], count = name === "a command in the background" ? 1200 : 300;
    for (let i = 0; i < count; i++) { const ms = (i % 300) / 10; if (!(await end(ms))) left.push(ms.toFixed(1)); }
    await wait(300);
    const still = alive("sleep 66");
    console.log(`O1 ${name}: ${left.length} of ${count} go on ${left.join(" ")}; processes left: ${still.length} ${still.slice(0, 3).join(" | ")}`);
    expect(left).toEqual([]); expect(still).toEqual([]);
  }
}, 600_000);
it("O2 a server that is ended itself takes all of them with it", async () => {
  for (const how of ["SIGKILL", "SIGTERM"] as const) {
    const server = spawn(process.execPath, ["tests/security/ends-proof.ts", home], { stdio: ["ignore", "pipe", "inherit"] });
    await new Promise<void>((r) => { server.stdout.once("data", () => r()); });
    const before = alive("sleep 77").length; server.kill(how); await wait(1000);
    console.log(`O2 ${how}: ${before} processes before, ${alive("sleep 77").length} after`); expect(before).toBeGreaterThan(9); expect(alive("sleep 77")).toEqual([]);
  }
}, 60_000);

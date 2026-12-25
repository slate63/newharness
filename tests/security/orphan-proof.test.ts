// TEMPORARY. Is taken out again.
import { execFileSync, spawn, type ChildProcess } from "node:child_process";
import { closeSync, mkdtempSync, openSync, readFileSync, writeFileSync } from "node:fs";
import { expect, it } from "vitest";
import { processes } from "./processes-proof.ts";
import { bubblewrapArguments, spawnSandboxed, type SandboxPolicy } from "../../packages/sandbox/src/index.ts";
import { syscallFilter } from "../../packages/sandbox/src/syscall-filter.ts";

const wait = (ms: number) => new Promise<void>((r) => { setTimeout(r, ms); });
const home = mkdtempSync("/data/orphan-");
const policy: SandboxPolicy = { mounts: [{ host: home, inside: "/workspace", writable: true }], protectedPaths: [], workingDirectory: "/workspace", home: "/workspace" };
const filter = `${home}/filter`; writeFileSync(filter, syscallFilter());
const command = ["/bin/bash", "-c", "sleep 25"];
function inGroup(): ChildProcess {
  const fd = openSync(filter, "r");
  try { return spawn("bwrap", bubblewrapArguments(policy, command), { stdio: ["ignore", "pipe", "pipe", fd], env: { PATH: process.env.PATH ?? "" }, detached: true }); } finally { closeSync(fd); }
}
const group = (c: ChildProcess) => { try { process.kill(-(c.pid as number), "SIGKILL"); } catch { /* gone */ } };
const childrenFirst = (c: ChildProcess) => { try { for (const pid of readFileSync(`/proc/${c.pid}/task/${c.pid}/children`, "utf8").split(" ").filter(Boolean)) process.kill(Number(pid), "SIGKILL"); } catch { /* gone */ } group(c); };
const ways: [string, () => ChildProcess, (c: ChildProcess) => void][] = [
  ["as today", () => spawnSandboxed(policy, command), (c) => { c.kill("SIGKILL"); }], ["the group", inGroup, group], ["its child and the group", inGroup, childrenFirst],
];
it("O1 what is left of a sandbox that is ended while it begins", async () => {
  console.log("O1", execFileSync("bwrap", ["--version"]).toString().trim());
  for (const [name, start, stop] of ways) {
    const left: string[] = []; let shown = 0;
    for (let i = 0; i < 600; i++) {
      const ms = (i % 300) / 10, child = start(); child.stdout?.resume(); child.stderr?.resume();
      const over = new Promise<true>((r) => { child.once("close", () => r(true)); });
      for (const at = performance.now(); performance.now() - at < ms;) await new Promise<void>((r) => { setImmediate(r); });
      stop(child);
      if (await Promise.race([over, wait(700).then(() => false)])) continue;
      left.push(ms.toFixed(1));
      if (shown++ < 4) console.log(`O1 ${name}, ${ms} ms, bwrap was ${child.pid}, ended by ${child.signalCode}:\n   ${processes().filter((l) => /bwrap|bash|sleep/.test(l)).join("\n   ")}`);
    }
    console.log(`O1 ${name}: ${left.length} of 600 go on. After ${left.join(" ")} ms`);
  }
  expect(true).toBe(true);
}, 600_000);

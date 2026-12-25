import { type ChildProcess, spawn } from "node:child_process";
import { closeSync, mkdtempSync, openSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Writable } from "node:stream";
import { bubblewrapArguments, closeMounts, openMounts, type ProtectedMount, type SandboxPolicy, secretArguments } from "./bubblewrap.ts";
import { syscallFilter } from "./syscall-filter.ts";

let filterFile: string | undefined;
function openFilter(): number {
  if (!filterFile) {
    filterFile = join(mkdtempSync(join(tmpdir(), "nh-filter-")), "filter.bpf");
    writeFileSync(filterFile, syscallFilter(), { mode: 0o400 });
  }
  return openSync(filterFile, "r");
}

export type SandboxStatus = { available: true } | { available: false; reason: string };

/** Starts a confined child with its own input and output, in a group of processes of its own. Every process it starts dies with it, when it is ended with `endSandboxed`. */
export function spawnSandboxed(policy: SandboxPolicy, command: readonly string[], stdin: "pipe" | "ignore" = "ignore"): ChildProcess {
  const filter = openFilter();
  let mounts: ProtectedMount[] = [];
  try {
    mounts = openMounts(policy);
    const secrets = secretArguments(policy);
    const child = spawn("bwrap", bubblewrapArguments(policy, command, mounts), {
      stdio: [stdin, "pipe", "pipe", filter, ...mounts.map((mount) => mount.descriptor), ...(secrets ? ["pipe" as const] : [])],
      env: { PATH: process.env.PATH ?? "/usr/bin:/bin" },
      detached: true,
    });
    // When it could not start, the child itself says so.
    if (secrets) (child.stdio.at(-1) as Writable | null | undefined)?.on("error", () => {}).end(secrets);
    return child;
  } finally {
    closeSync(filter);
    closeMounts(mounts);
  }
}

/**
 * Ends a child of `spawnSandboxed` and all that runs in it, at any moment. `child.kill` is not enough: bubblewrap's own child asks only at the end of its
 * preparations to die with it, so for some milliseconds after a start it would go on alone. That child is the first process of the sandbox, and all others
 * end with it. Before it exists for us, it is in the group; it leaves the group shortly before it asks, so the group alone is not enough either.
 */
export function endSandboxed(child: ChildProcess): void {
  const { pid } = child;
  // Its number can belong to another process by now.
  if (pid === undefined || child.exitCode !== null || child.signalCode !== null) return;
  try {
    for (const inner of readFileSync(`/proc/${pid}/task/${pid}/children`, "utf8").split(" ").filter(Boolean)) process.kill(Number(inner), "SIGKILL");
  } catch { /* It has none any more, or this kernel does not name them. */ }
  try { process.kill(-pid, "SIGKILL"); } catch { child.kill("SIGKILL"); }
}

export type RunResult = { exitCode: number | null; output: string; timedOut: boolean; truncated: boolean };

export function runSandboxed(
  policy: SandboxPolicy,
  command: readonly string[],
  options: { timeoutMs: number; maxBytes?: number; signal?: AbortSignal; onOutput?: (text: string) => void },
): Promise<RunResult> {
  const maxBytes = options.maxBytes ?? 8 * 1024 * 1024;
  return new Promise((resolve) => {
    const child = spawnSandboxed(policy, command);
    const chunks: Buffer[] = [];
    let size = 0;
    let timedOut = false;
    let truncated = false;
    const stop = () => endSandboxed(child);
    const timer = setTimeout(() => { timedOut = true; stop(); }, options.timeoutMs);
    if (options.signal?.aborted) stop();
    options.signal?.addEventListener("abort", stop, { once: true });
    const collect = (chunk: Buffer) => {
      if (size >= maxBytes) { truncated = true; return; }
      chunks.push(chunk);
      size += chunk.length;
      options.onOutput?.(chunk.toString("utf8"));
    };
    child.stdout?.on("data", collect);
    child.stderr?.on("data", collect);
    const finish = (exitCode: number | null, extra = "") => {
      clearTimeout(timer);
      options.signal?.removeEventListener("abort", stop);
      resolve({ exitCode, output: Buffer.concat(chunks).toString("utf8") + extra, timedOut, truncated });
    };
    child.once("error", (error) => finish(null, error.message));
    child.once("close", (code) => finish(code));
  });
}

/** Really starts a sandbox and checks it is confined; a present binary is not evidence. */
export async function checkSandbox(): Promise<SandboxStatus> {
  if (process.platform !== "linux") return { available: false, reason: "The command sandbox runs only on Linux, inside the server container." };
  const home = mkdtempSync(join(tmpdir(), "nh-check-"));
  try {
    const result = await runSandboxed(
      { mounts: [{ host: home, inside: "/workspace", writable: true }], protectedPaths: [], workingDirectory: "/workspace", home: "/workspace" },
      ["/bin/sh", "-c", "test ! -e /etc/passwd && test ! -e /data && echo confined"],
      { timeoutMs: 10_000 },
    );
    if (result.exitCode === 0 && result.output.trim() === "confined") return { available: true };
    return { available: false, reason: `The sandbox could not start on this host: ${result.output.trim().slice(0, 300) || "no output"}` };
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
}

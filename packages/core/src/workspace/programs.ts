import type { ChildProcess } from "node:child_process";
import { mkdirSync } from "node:fs";
import { type Mount, runSandboxed, type SandboxPolicy, spawnSandboxed } from "@newharness/sandbox";

export type ProgramFolders = { home: string; install: string; bundle: string | null; extra: Mount[] };

/** A connector program sees its own home, its install, and what the user granted; nothing else. */
function policyFor(folders: ProgramFolders, environment: Record<string, string>, egressSocket: string | undefined, installing: boolean): SandboxPolicy {
  for (const folder of [folders.home, folders.install]) mkdirSync(folder, { recursive: true, mode: 0o700 });
  return {
    mounts: [
      { host: folders.home, inside: "/home/user", writable: true }, { host: folders.install, inside: "/install", writable: installing },
      ...(folders.bundle ? [{ host: folders.bundle, inside: "/bundle", writable: false }] : []), ...folders.extra,
    ],
    protectedPaths: [], workingDirectory: "/home/user", home: "/home/user", ...(egressSocket ? { egressSocket } : {}),
    environment: { PATH: "/install/node_modules/.bin:/install/bin:/usr/local/bin:/usr/bin:/bin", PYTHONPATH: "/install", ...environment },
  };
}
export function startProgram(folders: ProgramFolders, command: string[], environment: Record<string, string>, egressSocket?: string): ChildProcess {
  return spawnSandboxed(policyFor(folders, environment, egressSocket, false), command, "pipe");
}
export function installPackage(folders: ProgramFolders, command: string[], egressSocket: string, signal: AbortSignal) {
  return runSandboxed(policyFor(folders, { npm_config_cache: "/home/user/.npm", UV_CACHE_DIR: "/home/user/.uv" }, egressSocket, true), command, { timeoutMs: 300_000, signal });
}

export type FolderMount = { host: string; inside: string; writable: boolean };
/** One of the server's own commands on a person's files, run as confined as the model's would be. */
export function runConfined(mounts: FolderMount[], command: string[], options: { timeoutMs: number; environment?: Record<string, string>; egressSocket?: string; signal?: AbortSignal; maxBytes?: number }) {
  return runSandboxed(confined(mounts, options), command, { timeoutMs: options.timeoutMs, ...(options.signal ? { signal: options.signal } : {}), ...(options.maxBytes ? { maxBytes: options.maxBytes } : {}) });
}
/** The same, giving back what it writes as a stream. */
export function streamConfined(mounts: FolderMount[], command: string[]): ChildProcess { return spawnSandboxed(confined(mounts, {}), command); }
function confined(mounts: FolderMount[], options: { environment?: Record<string, string>; egressSocket?: string }): SandboxPolicy {
  return { mounts, protectedPaths: [], workingDirectory: mounts[0]?.inside ?? "/", home: "/tmp", environment: { GIT_CONFIG_GLOBAL: "/dev/null", GIT_OPTIONAL_LOCKS: "0", ...options.environment }, ...(options.egressSocket ? { egressSocket: options.egressSocket } : {}) };
}

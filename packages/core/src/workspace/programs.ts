import type { ChildProcess } from "node:child_process";
import { mkdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { endSandboxed, type Mount, runSandboxed, type SandboxPolicy, spawnSandboxed } from "@newharness/sandbox";

export type ProgramFolders = { home: string; install: string; bundle: string | null; extra: Mount[] };

/** What a program calls its own folder. */
export const programHome = "/home/user";
/** A connector program sees its own home, its install, and what the user granted; nothing else. */
function policyFor(folders: ProgramFolders, secrets: Record<string, string>, egressSocket: string | undefined, installing: boolean): SandboxPolicy {
  for (const folder of [folders.home, folders.install]) mkdirSync(folder, { recursive: true, mode: 0o700 });
  return {
    mounts: [
      { host: folders.home, inside: programHome, writable: true }, { host: folders.install, inside: "/install", writable: installing },
      ...(folders.bundle ? [{ host: folders.bundle, inside: "/bundle", writable: false }] : []), ...folders.extra,
    ],
    protectedPaths: [], workingDirectory: programHome, home: programHome, ...(egressSocket ? { egressSocket } : {}),
    environment: { PATH: "/install/node_modules/.bin:/install/bin:/usr/local/bin:/usr/bin:/bin", PYTHONPATH: "/install" },
    // Keys are among them, so none of them may stand in a command line.
    secrets,
  };
}
export function startProgram(folders: ProgramFolders, command: string[], environment: Record<string, string>, egressSocket?: string): ChildProcess {
  return spawnSandboxed(policyFor(folders, environment, egressSocket, false), command, "pipe");
}
/** Ends it at once, with all that it started. */
export const endProgram = (program: ChildProcess): void => endSandboxed(program);
export function installPackage(folders: ProgramFolders, command: string[], egressSocket: string, signal: AbortSignal) {
  return runSandboxed(policyFor(folders, { npm_config_cache: "/home/user/.npm", UV_CACHE_DIR: "/home/user/.uv" }, egressSocket, true), command, { timeoutMs: 300_000, signal });
}

/** All that can be reached while a package is installed. */
export const packageHosts = ["registry.npmjs.org", "pypi.org", "files.pythonhosted.org"];
export type PackageKind = "npm" | "python";
/** What installs a package into `/install`, once. The programs in it are not run by that. */
export const installCommand = (kind: PackageKind, name: string): string[] => (kind === "npm"
  ? ["npm", "install", "--prefix", "/install", "--ignore-scripts", "--no-audit", "--no-fund", "--no-update-notifier", name]
  : ["uv", "pip", "install", "--python", "/usr/bin/python3", "--target", "/install", "--no-config", name]);
/** The program that an npm package brings, when nobody named one, and the version that was installed. */
export function npmProgram(install: string, spec: string): { program: string; version: string } {
  const name = spec.replace(/(?<=.)@[^/]*$/, "");
  const manifest = JSON.parse(readFileSync(join(install, "node_modules", name, "package.json"), "utf8")) as { bin?: string | Record<string, string>; version: string };
  const short = name.split("/").at(-1) as string;
  return { program: typeof manifest.bin === "string" ? short : ((manifest.bin && (short in manifest.bin ? short : Object.keys(manifest.bin)[0])) ?? short), version: manifest.version };
}

/** One of the server's own commands on a person's files, run as confined as the model's would be. */
export function runConfined(mounts: Mount[], command: string[], options: { timeoutMs: number; environment?: Record<string, string>; egressSocket?: string; signal?: AbortSignal; maxBytes?: number }) {
  return runSandboxed(confined(mounts, options), command, { timeoutMs: options.timeoutMs, ...(options.signal ? { signal: options.signal } : {}), ...(options.maxBytes ? { maxBytes: options.maxBytes } : {}) });
}
function confined(mounts: Mount[], options: { environment?: Record<string, string>; egressSocket?: string }): SandboxPolicy {
  return { mounts, protectedPaths: [], workingDirectory: mounts[0]?.inside ?? "/", home: "/tmp", environment: { GIT_CONFIG_GLOBAL: "/dev/null", GIT_OPTIONAL_LOCKS: "0", ...options.environment }, ...(options.egressSocket ? { egressSocket: options.egressSocket } : {}) };
}

import { closeSync, existsSync } from "node:fs";
import { dirname, join, normalize, relative } from "node:path";
import { openInside } from "./open-inside.ts";

/** One folder a command can see. `inside` is the path the command knows it by. */
export type Mount = { host: string; inside: string; writable: boolean };

export type SandboxPolicy = {
  mounts: Mount[];
  /** Paths, as seen inside, that stay read-only although their mount is writable. */
  protectedPaths: string[];
  /** Paths, as seen inside, that can be written although their mount is read-only. A protected path stays protected. */
  writablePaths?: string[];
  workingDirectory: string;
  /** Must be inside a writable mount. */
  home: string;
  environment?: Record<string, string>;
  /** A socket that speaks HTTP CONNECT to the hosts allowed for this task. Without it there is no network at all. */
  egressSocket?: string;
};

const systemPaths = ["/usr", "/etc/ssl", "/etc/alternatives", "/etc/fonts", "/etc/ld.so.cache", "/etc/ld.so.conf", "/etc/ld.so.conf.d", "/etc/mime.types", "/etc/localtime"];
const proxyPort = 3128;
/** The descriptor the child finds the syscall filter on. */
export const filterDescriptor = 3;

export type ProtectedMount = { path: string; writable: boolean; descriptor: number };

/**
 * Opens each protected path, and the folders above it inside the writable mount. Mounting those folders over
 * themselves pins them: a mount point cannot be renamed, so a command cannot move `.git` away and make its own.
 * Writable paths are opened the same way: what is mounted is what was opened, whatever takes its name afterwards.
 */
export function openProtectedMounts(policy: SandboxPolicy): ProtectedMount[] {
  const mounts = new Map<string, ProtectedMount>();
  const holds = (folder: string, path: string) => path === folder || path.startsWith(`${folder}/`);
  for (const path of (policy.writablePaths ?? []).map((entry) => normalize(entry))) {
    const mount = policy.mounts.find((candidate) => !candidate.writable && candidate.inside !== path && holds(candidate.inside, path));
    if (!mount || mounts.has(path) || policy.protectedPaths.some((entry) => holds(entry, path))) continue;
    const descriptor = openInside(mount.host, join(mount.host, relative(mount.inside, path)));
    if (descriptor !== undefined) mounts.set(path, { path, writable: true, descriptor });
  }
  const own = [...mounts.keys()].sort((a, b) => a.length - b.length);
  for (const path of policy.protectedPaths) {
    const mount = policy.mounts.find((candidate) => candidate.writable && !relative(candidate.inside, path).startsWith("..")) ?? policy.mounts.find((candidate) => holds(candidate.inside, path));
    const top = mount?.writable ? mount.inside : own.find((entry) => holds(entry, path));
    if (!mount || top === undefined) continue;
    const parents: string[] = [];
    for (let folder = dirname(path); folder !== top && folder.startsWith(top); folder = dirname(folder)) parents.unshift(folder);
    for (const [target, writable] of [...parents.map((folder) => [folder, true] as const), [path, false] as const]) {
      if (mounts.has(target)) continue;
      const descriptor = openInside(mount.host, join(mount.host, relative(mount.inside, target)));
      if (descriptor === undefined) break;
      mounts.set(target, { path: target, writable, descriptor });
    }
  }
  return [...mounts.values()].sort((a, b) => a.path.length - b.path.length);
}

export function closeMounts(mounts: readonly ProtectedMount[]): void {
  for (const mount of mounts) closeSync(mount.descriptor);
}

/** Everything is unshared; only what the policy names is mounted. There is no `/proc`: see decision record 0002. */
export function bubblewrapArguments(
  policy: SandboxPolicy, command: readonly string[], protectedMounts: readonly ProtectedMount[] = [],
): string[] {
  const args = [
    "--unshare-all", "--unshare-user", "--die-with-parent", "--new-session", "--cap-drop", "ALL",
    "--seccomp", String(filterDescriptor), "--clearenv",
  ];
  for (const path of systemPaths) args.push("--ro-bind-try", path, path);
  for (const name of ["bin", "sbin", "lib", "lib64"]) {
    if (existsSync(`/${name}`)) args.push("--symlink", `usr/${name}`, `/${name}`);
  }
  args.push("--dev", "/dev", "--tmpfs", "/dev/shm", "--tmpfs", "/tmp", "--tmpfs", "/run", "--dir", "/proc");
  for (const mount of policy.mounts) args.push(mount.writable ? "--bind" : "--ro-bind", mount.host, mount.inside);
  protectedMounts.forEach(({ path, writable }, index) => {
    args.push(writable ? "--bind-fd" : "--ro-bind-fd", String(filterDescriptor + 1 + index), path);
  });
  const environment: Record<string, string> = {
    PATH: "/usr/local/bin:/usr/bin:/bin", HOME: policy.home, LANG: "C.UTF-8", TMPDIR: "/tmp", TERM: "dumb",
    USER: "user", PYTHONDONTWRITEBYTECODE: "1", GIT_TERMINAL_PROMPT: "0", GIT_CONFIG_NOSYSTEM: "1",
    GIT_AUTHOR_NAME: "Assistant", GIT_AUTHOR_EMAIL: "assistant@localhost", GIT_COMMITTER_NAME: "Assistant", GIT_COMMITTER_EMAIL: "assistant@localhost",
    ...policy.environment,
  };
  let inner = [...command];
  if (policy.egressSocket) {
    args.push("--ro-bind", policy.egressSocket, "/run/egress.sock");
    const proxy = `http://127.0.0.1:${proxyPort}`;
    for (const name of ["HTTP_PROXY", "HTTPS_PROXY", "http_proxy", "https_proxy", "ALL_PROXY"]) environment[name] = proxy;
    environment.NODE_USE_ENV_PROXY = "1";
    inner = ["/bin/sh", "-c",
      `socat TCP-LISTEN:${proxyPort},bind=127.0.0.1,fork,reuseaddr UNIX-CONNECT:/run/egress.sock 2>/dev/null & ` +
      `for i in 1 2 3 4 5 6 7 8 9 10; do socat -u /dev/null TCP:127.0.0.1:${proxyPort} 2>/dev/null && break; sleep 0.05; done; exec "$@"`,
      "sh", ...command];
  }
  for (const [name, value] of Object.entries(environment)) args.push("--setenv", name, value);
  args.push("--chdir", policy.workingDirectory, "--remount-ro", "/", "--", ...inner);
  return args;
}

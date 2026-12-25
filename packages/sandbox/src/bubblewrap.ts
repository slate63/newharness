import { closeSync, existsSync } from "node:fs";
import { dirname, join, normalize, relative } from "node:path";
import { openInside } from "./open-inside.ts";

/** One folder a command can see. `inside` is the path the command knows it by. */
export type Mount = {
  host: string; inside: string; writable: boolean;
  /** For a folder whose place others can put something else in. It is opened once, without following a link, and what was opened is mounted. Nothing starts when that fails. */
  noLink?: true;
};

export type SandboxPolicy = {
  mounts: Mount[];
  /** Paths, as seen inside, that stay read-only although their mount is writable. */
  protectedPaths: string[];
  /** Paths, as seen inside, that can be written although their mount is read-only. A protected path stays protected. */
  writablePaths?: string[];
  /** Names of files, such as `.env*`, that a command can neither read nor change, in any case of letters. Kept on a Mac only, see `seatbelt.ts`. */
  unreadable?: string[];
  workingDirectory: string;
  /** Must be inside a writable mount. */
  home: string;
  environment?: Record<string, string>;
  /** More of the environment, with values that no list of processes may show: they reach bubblewrap through a pipe and not as its arguments. */
  secrets?: Record<string, string>;
  /** A socket that speaks HTTP CONNECT to the hosts allowed for this task. Without it there is no network at all. */
  egressSocket?: string;
  /**
   * The core's own socket through which `door.py` in the sandbox joins ports with the core, and the ports of other commands to offer on 127.0.0.1.
   * Without it nothing in the sandbox can be reached, and nothing about the sandbox is different.
   */
  door?: { socket: string; listen: readonly number[] };
};

const systemPaths = ["/usr", "/etc/ssl", "/etc/alternatives", "/etc/fonts", "/etc/ld.so.cache", "/etc/ld.so.conf", "/etc/ld.so.conf.d", "/etc/mime.types", "/etc/localtime"];
/** Where the way out listens inside a sandbox that has one. It is no port of the command. */
export const proxyPort = 3128;
/** Our own programs, as the server and the sandbox both see them. */
const programs = "/usr/local/lib/newharness";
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

/** Opens the folders that must be no link. Fails for one that is, or that is not there: a command must not run without it, or with something else in its place. */
function openFolders(policy: SandboxPolicy): ProtectedMount[] {
  const opened: ProtectedMount[] = [];
  try {
    for (const { host, inside, writable, noLink } of policy.mounts) {
      if (!noLink) continue;
      const descriptor = openInside(host, host);
      if (descriptor === undefined) throw new Error(`The folder for ${inside} is not there, or is a link.`);
      opened.push({ path: inside, writable, descriptor });
    }
    return opened;
  } catch (error) { closeMounts(opened); throw error; }
}
/** Everything that is mounted by its descriptor. The caller closes them. */
export function openMounts(policy: SandboxPolicy): ProtectedMount[] {
  const folders = openFolders(policy);
  try { return [...folders, ...openProtectedMounts(policy)]; } catch (error) { closeMounts(folders); throw error; }
}

export function closeMounts(mounts: readonly ProtectedMount[]): void {
  for (const mount of mounts) closeSync(mount.descriptor);
}

const proxyNames = ["HTTP_PROXY", "HTTPS_PROXY", "http_proxy", "https_proxy", "ALL_PROXY"];
/** What bubblewrap reads from the descriptor after those of the mounts, or nothing when there are no secrets. */
export function secretArguments({ secrets = {}, egressSocket }: SandboxPolicy): Buffer | undefined {
  // The way out is ours to name, as it is for the rest of the environment.
  const entries = Object.entries(secrets).filter(([name]) => !egressSocket || !(proxyNames.includes(name) || name === "NODE_USE_ENV_PROXY"));
  // It would end the value, and what follows would be read as an argument of bubblewrap.
  if (entries.some((entry) => entry.some((part) => part.includes("\0")))) throw new Error("A value of the environment holds a zero character.");
  return entries.length ? Buffer.from(entries.flatMap(([name, value]) => ["--setenv", name, value]).map((part) => `${part}\0`).join("")) : undefined;
}

/** Everything is unshared; only what the policy names is mounted. There is no `/proc`: see decision record 0002. `opened` is what `openMounts` gave, in the order in which the child gets the descriptors. */
export function bubblewrapArguments(
  policy: SandboxPolicy, command: readonly string[], opened: readonly ProtectedMount[] = [],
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
  const left = new Map(opened.map((mount, index) => [mount.path, { ...mount, at: String(filterDescriptor + 1 + index) }]));
  for (const { host, inside, writable, noLink } of policy.mounts) {
    if (!noLink) { args.push(writable ? "--bind" : "--ro-bind", host, inside); continue; }
    const folder = left.get(inside);
    if (!folder) throw new Error(`The folder for ${inside} was not opened.`);
    args.push(writable ? "--bind-fd" : "--ro-bind-fd", folder.at, inside);
    left.delete(inside);
  }
  for (const { path, writable, at } of left.values()) args.push(writable ? "--bind-fd" : "--ro-bind-fd", at, path);
  const environment: Record<string, string> = {
    PATH: "/usr/local/bin:/usr/bin:/bin", HOME: policy.home, LANG: "C.UTF-8", TMPDIR: "/tmp", TERM: "dumb",
    USER: "user", PYTHONDONTWRITEBYTECODE: "1", GIT_TERMINAL_PROMPT: "0", GIT_CONFIG_NOSYSTEM: "1",
    GIT_AUTHOR_NAME: "Assistant", GIT_AUTHOR_EMAIL: "assistant@localhost", GIT_COMMITTER_NAME: "Assistant", GIT_COMMITTER_EMAIL: "assistant@localhost",
    ...policy.environment,
  };
  /** Runs before the command. */
  let first = "";
  if (policy.egressSocket) {
    args.push("--ro-bind", policy.egressSocket, "/run/egress.sock");
    const proxy = `http://127.0.0.1:${proxyPort}`;
    for (const name of proxyNames) environment[name] = proxy;
    environment.NODE_USE_ENV_PROXY = "1";
    first = `socat TCP-LISTEN:${proxyPort},bind=127.0.0.1,fork,reuseaddr UNIX-CONNECT:/run/egress.sock 2>/dev/null & ` +
      `for i in 1 2 3 4 5 6 7 8 9 10; do socat -u /dev/null TCP:127.0.0.1:${proxyPort} 2>/dev/null && break; sleep 0.05; done; `;
  }
  if (policy.door) {
    args.push("--ro-bind", policy.door.socket, "/run/door.sock", "--ro-bind", `${programs}/hosts`, "/etc/hosts");
    // What is asked of this sandbox's own ports does not go to the way out.
    environment.NO_PROXY = environment.no_proxy = "localhost,127.0.0.1,::1";
    first += `/usr/bin/python3 -I ${[`${programs}/door.py`, "/run/door.sock", ...policy.door.listen.map((port) => Math.trunc(port))].join(" ")} </dev/null >/dev/null 2>&1; `;
  }
  const inner = first ? ["/bin/sh", "-c", `${first}exec "$@"`, "sh", ...command] : command;
  for (const [name, value] of Object.entries(environment)) args.push("--setenv", name, value);
  if (secretArguments(policy)) args.push("--args", String(filterDescriptor + 1 + opened.length));
  args.push("--chdir", policy.workingDirectory, "--remount-ro", "/", "--", ...inner);
  return args;
}

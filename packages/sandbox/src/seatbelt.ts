import { type ChildProcess, spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { dirname, join, normalize, relative } from "node:path";
import type { SandboxPolicy } from "./bubblewrap.ts";

/**
 * Confines a command on a Mac with the system's own means, for a program on a person's computer. The server never uses it.
 *
 * Nothing is mounted here, so a command knows each folder by its real path: `inside` and `host` of a mount are the same. Whatever the profile does
 * not name is refused. In a profile the last rule that fits decides, so what is taken away stands below what is given.
 */
const sandboxExec = "/usr/bin/sandbox-exec";

/** The system's programs, only for reading. */
const programs = ["/usr", "/bin", "/sbin", "/System", "/Library/Developer", "/Library/Apple", "/opt/homebrew"];
/** Below them, but no programs: other disks and the person's own files by another name, and the data of installed services such as databases. */
const notPrograms = ["/System/Volumes", "/usr/local/var", "/opt/homebrew/var"];
/** Where part of the system really lies, although it is below the other disks. */
const systemParts = ["/System/Volumes/Preboot/Cryptexes"];
const systemFiles = [
  "/private/etc/ssl", "/private/etc/passwd", "/private/etc/group", "/private/etc/hosts", "/private/etc/protocols", "/private/etc/services", "/private/etc/shells",
  "/private/etc/paths", "/private/etc/paths.d", "/private/etc/profile", "/private/etc/bashrc", "/private/etc/zshenv", "/private/etc/zprofile", "/private/etc/zshrc", "/private/etc/localtime",
  "/private/var/select", "/private/var/db/xcode_select_link", "/private/var/db/timezone", "/private/var/db/dyld",
];
const devices = ["/dev/null", "/dev/zero", "/dev/random", "/dev/urandom", "/dev/dtracehelper"];
/** Facts about the machine. Not among them: the list of processes and their environment, which can hold a person's secrets, and the network. */
const facts = ["hw.", "machdep.", "vm.", "security.mac.lockdown_mode_state", "sysctl.", "user.", "kern.arg", "kern.boot", "kern.hostname", "kern.iossupportversion", "kern.maxfiles", "kern.maxproc", "kern.memorystatus_level", "kern.ngroups", "kern.os", "kern.secure_kernel", "kern.usrstack", "kern.version", "kern.willshutdown"];
const commandLineTools = "/Library/Developer/CommandLineTools";

/** Characters that some disks pass over in a name, or read as the letters s, k, ff, fi, fl, st and ss. */
const readAsOthers = [..."\u017f\u212a\ufb00\ufb01\ufb02\ufb03\ufb04\ufb05\ufb06\u00df\u1e9e\u200c\u200d\u200e\u200f\u202a\u202b\u202c\u202d\u202e\u206a\u206b\u206c\u206d\u206e\u206f\ufeff"].join("|");
/** A pattern for a name in any case of letters. `*` stands for anything within one name. */
const inAnyCase = (name: string) => name.replace(/[a-z]|[^a-z0-9]/gi, (sign) => (sign === "/" ? sign : sign === "*" ? "[^/]*" : /[a-z]/i.test(sign) ? `[${sign.toLowerCase()}${sign.toUpperCase()}]` : /[\w\u0080-\uffff]/.test(sign) ? sign : `\\${sign}`));
const holds = (folder: string, path: string) => path === folder || path.startsWith(`${folder}/`);

/** The profile, and the paths it is about. They are handed over beside it, because a folder's name could otherwise be read as a rule. */
function confinement(policy: SandboxPolicy, helperPort: number | null): { profile: string; parameters: Record<string, string> } {
  if (helperPort !== null && !(Number.isInteger(helperPort) && helperPort > 0 && helperPort < 65536)) throw new Error("The network helper's port is not a port.");
  const parameters: Record<string, string> = {};
  const given = (value: string) => { const name = `P${Object.keys(parameters).length}`; parameters[name] = value; return `(param "${name}")`; };
  const literal = (path: string) => `(literal ${given(path)})`;
  const subpath = (path: string) => `(subpath ${given(path)})`;
  const fixed = (paths: readonly string[]) => paths.map((path) => `(subpath "${path}")`).join(" ");

  for (const { host, inside } of policy.mounts) {
    // The system compares real paths, in the letters the disk has. Rules for any other would hold for nothing.
    if (host !== inside || realpathSync.native(host) !== host) throw new Error("On a Mac a command's folder is named by its real path.");
    if (policy.mounts.some((other) => other.host !== host && holds(other.host, host))) throw new Error("On a Mac a command's folders lie apart.");
  }
  const mountOf = (path: string) => policy.mounts.find(({ host }) => holds(host, path))?.host;
  if (!mountOf(policy.workingDirectory)) throw new Error("A command starts in one of its folders.");
  const writable = [
    ...policy.mounts.filter((mount) => mount.writable).map((mount) => mount.host),
    ...(policy.writablePaths ?? []).map((path) => normalize(path)).filter((path) => mountOf(path) && existsSync(path) && realpathSync.native(path) === path),
  ];
  const parents = new Set<string>();
  for (const { host } of policy.mounts) for (let folder = dirname(host); folder !== "/"; folder = dirname(folder)) parents.add(folder);

  const lines = [
    "(version 1)", "(deny default file-link file-clone)",
    "(allow process-fork)", "(allow signal process-info* (target same-sandbox))",
    `(allow sysctl-read ${facts.map((name) => `(sysctl-name-prefix "${name}")`).join(" ")})`,
    // Whose number a user's is. Every other service of the system stays closed: many of them act for whoever asks.
    '(allow mach-lookup (global-name "com.apple.system.opendirectoryd.libinfo"))',
    `(allow process-exec* file-map-executable ${fixed(programs)})`,
    `(allow file-read* (literal "/") ${fixed([...programs, ...systemFiles])})`,
    `(deny file-read* process-exec* ${fixed(notPrograms)})`,
    `(allow file-read* file-map-executable ${fixed(systemParts)})`,
    `(allow file-read* file-write-data file-ioctl ${devices.map((path) => `(literal "${path}")`).join(" ")})`,
    '(allow file-read-data file-write-data (subpath "/dev/fd"))',
    `(allow file-read-metadata (literal "/etc") (literal "/tmp") (literal "/var") (literal "/dev") ${[...parents].map(literal).join(" ")})`,
    ...policy.mounts.map(({ host }) => `(allow file-read* process-exec* file-map-executable ${subpath(host)})`),
    ...writable.map((path) => `(allow file-write* ${subpath(path)})`),
    // Moved away, the folder would lie where no rule for its protected names fits.
    ...writable.map((path) => `(deny file-write-create file-write-unlink ${literal(path)})`),
  ];
  for (const path of policy.protectedPaths.map((entry) => normalize(entry))) {
    const mount = mountOf(path);
    if (!mount) continue;
    const below = (pattern: string) => `(regex (string-append "^" (regex-quote ${given(mount)}) ${given(pattern)}))`;
    const steps = relative(mount, path).split("/");
    lines.push(`(deny file-write* ${subpath(path)} ${below(`/${inAnyCase(steps.join("/"))}($|/)`)})`);
    for (let count = 0; count < steps.length; count++) {
      const folder = steps.slice(0, count).map((step) => `/${inAnyCase(step)}`).join("");
      if (count) lines.push(`(deny file-write-create file-write-unlink ${below(`${folder}$`)})`);
      lines.push(`(deny file-write-create ${below(`${folder}/[^/]*(${readAsOthers})`)})`);
    }
  }
  if (policy.unreadable?.length) {
    const within = `(require-any ${policy.mounts.map(({ host }) => subpath(host)).join(" ")})`;
    for (const name of policy.unreadable) lines.push(`(deny file-read-data file-read-xattr file-write* process-exec* (require-all ${within} (regex ${given(`/${inAnyCase(name)}$`)})))`);
  }
  // "localhost" is the word the system has for this computer's own address; here it holds for one port only.
  if (helperPort !== null) lines.push(`(allow network-outbound (remote tcp "localhost:${helperPort}"))`);
  return { profile: lines.join("\n"), parameters };
}

/** The rules as the system reads them. Paths stand in them only as the names of parameters. */
export const seatbeltProfile = (policy: SandboxPolicy, helperPort: number | null): string => confinement(policy, helperPort).profile;

/**
 * Starts a confined child in a group of processes of its own. `child.kill` ends only the first of them: `process.kill(-child.pid)` ends the group.
 * With `helperPort` it reaches that port of this computer and nothing else; how to use it stands in the policy's environment.
 */
export function spawnSeatbelt(policy: SandboxPolicy, command: readonly string[], helperPort: number | null, stdin: "pipe" | "ignore" = "ignore"): ChildProcess {
  const { profile, parameters } = confinement(policy, helperPort);
  const certificates = "/etc/ssl/cert.pem";
  return spawn(sandboxExec, ["-p", profile, ...Object.entries(parameters).flatMap(([name, value]) => ["-D", `${name}=${value}`]), "--", ...command], {
    cwd: policy.workingDirectory, stdio: [stdin, "pipe", "pipe"],
    // Without a terminal of the person's to type into.
    detached: true,
    env: {
      PATH: "/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin", HOME: policy.home, TMPDIR: policy.home, LANG: "en_US.UTF-8", TERM: "dumb",
      USER: "user", PYTHONDONTWRITEBYTECODE: "1", GIT_TERMINAL_PROMPT: "0", GIT_CONFIG_NOSYSTEM: "1",
      GIT_AUTHOR_NAME: "Assistant", GIT_AUTHOR_EMAIL: "assistant@localhost", GIT_COMMITTER_NAME: "Assistant", GIT_COMMITTER_EMAIL: "assistant@localhost",
      // The system's own service for certificates stays closed, because it fetches addresses that a certificate names.
      CURL_CA_BUNDLE: certificates, SSL_CERT_FILE: certificates, GIT_SSL_CAINFO: certificates,
      ...(existsSync(commandLineTools) ? { DEVELOPER_DIR: commandLineTools } : {}),
      ...policy.environment,
    },
  });
}

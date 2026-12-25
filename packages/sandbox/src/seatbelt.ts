import { type ChildProcess, spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { dirname, join, normalize } from "node:path";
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
const facts = ["hw.", "machdep.", "vm.", "security.mac.lockdown_mode_state", "sysctl.", "user.", "kern.argmax", "kern.boottime", "kern.hostname", "kern.iossupportversion", "kern.maxfiles", "kern.maxproc", "kern.memorystatus_level", "kern.ngroups", "kern.os", "kern.secure_kernel", "kern.usrstack", "kern.version", "kern.willshutdown"];
const commandLineTools = "/Library/Developer/CommandLineTools";

/** A pattern for a last name. `*` stands for anything within one name. */
const lastName = (name: string) => `/${name.replace(/[^\w\u0080-\uffff]/g, (sign) => (sign === "*" ? "[^/]*" : `\\${sign}`)).replace(/[a-z]/gi, (letter) => `[${letter.toLowerCase()}${letter.toUpperCase()}]`)}$`;
/** Characters that an older kind of disk (HFS+) passes over in a name, so that `.v<one of them>scode` is `.vscode` there. The system does not know that. */
const passedOver = [..."\u200c\u200d\u200e\u200f\u202a\u202b\u202c\u202d\u202e\u206a\u206b\u206c\u206d\u206e\u206f\ufeff"].join("|");
const holds = (folder: string, path: string) => path === folder || path.startsWith(`${folder}/`);

/** The profile, and the paths it is about. They are handed over beside it, because a folder's name could otherwise be read as a rule. */
function confinement(policy: SandboxPolicy, helperPort: number | null): { profile: string; parameters: Record<string, string> } {
  if (helperPort !== null && !(Number.isInteger(helperPort) && helperPort > 0 && helperPort < 65536)) throw new Error("The network helper's port is not a port.");
  const parameters: Record<string, string> = {};
  const given = (value: string) => { const name = `P${Object.keys(parameters).length}`; parameters[name] = value; return `(param "${name}")`; };
  const literal = (path: string) => `(literal ${given(path)})`;
  const subpath = (path: string) => `(subpath ${given(path)})`;
  const fixed = (kind: string, paths: readonly string[]) => paths.map((path) => `(${kind} "${path}")`).join(" ");

  for (const { host, inside } of policy.mounts) {
    // The system compares real paths. Rules for any other would hold for nothing.
    if (host !== inside || realpathSync.native(host) !== host) throw new Error("On a Mac a command's folder is named by its real path.");
    if (policy.mounts.some((other) => other.host !== host && holds(other.host, host))) throw new Error("On a Mac a command's folders lie apart.");
  }
  const mountOf = (path: string) => policy.mounts.find(({ host }) => holds(host, path))?.host;
  if (!mountOf(policy.workingDirectory)) throw new Error("A command starts in one of its folders.");
  const writable = [
    ...policy.mounts.filter((mount) => mount.writable).map((mount) => mount.host),
    ...(policy.writablePaths ?? []).map((path) => normalize(path)).filter((path) => mountOf(path) && existsSync(path) && realpathSync.native(path) === path),
  ];

  const lines = [
    // Version 1 leaves some things open whatever the rules say, the environment of the person's other programs among them.
    "(version 3)", "(deny default file-link file-clone)",
    // What a program asks of the kernel itself. What it may do to files, processes and the network is decided below.
    "(allow syscall* system-fcntl system-fsctl system-mac-syscall mach-bootstrap socket-option*)",
    // Node and other programs that translate while they run end at once without the first of these on Apple's processors.
    "(allow dynamic-code-generation)", "(allow process-fork)", "(allow signal process-info* (target same-sandbox))",
    `(allow sysctl-read ${fixed("sysctl-name-prefix", facts)})`,
    // Whose number a user's is. Every other service of the system stays closed: many of them act for whoever asks.
    '(allow mach-lookup (global-name "com.apple.system.opendirectoryd.libinfo"))',
    `(allow process-exec* file-map-executable ${fixed("subpath", programs)})`,
    `(allow file-read* file-test-existence (literal "/") ${fixed("subpath", [...programs, ...systemFiles])})`,
    `(deny file-read* file-test-existence process-exec* ${fixed("subpath", notPrograms)})`,
    `(allow file-read* file-test-existence file-map-executable ${fixed("subpath", systemParts)})`,
    `(allow file-read* file-test-existence file-write-data file-ioctl ${fixed("literal", devices)})`,
    '(allow file-read-data file-test-existence file-write-data (subpath "/dev/fd"))',
    `(allow file-read-metadata file-test-existence (literal "/dev") ${fixed("path-ancestors", [...programs, ...systemFiles, ...systemParts])} ${policy.mounts.map(({ host }) => `(path-ancestors ${given(host)})`).join(" ")})`,
    // Links of the system that lead to its files. What they lead to is decided above.
    `(allow file-read* file-test-existence ${fixed("literal", ["/etc", "/tmp", "/var"])})`,
    ...policy.mounts.map(({ host }) => `(allow file-read* file-test-existence process-exec* file-map-executable ${subpath(host)})`),
    ...writable.map((path) => `(allow file-write* ${subpath(path)})`),
    // Moved away, the folder would lie where no rule for its protected names fits.
    ...writable.map((path) => `(deny file-write-create file-write-unlink ${literal(path)})`),
  ];
  // The system takes two names for the same where the disk does, so another case or a letter that counts as another one leads nowhere.
  const above = new Set<string>();
  for (const path of policy.protectedPaths.map((entry) => normalize(entry))) {
    const mount = mountOf(path);
    if (!mount || path === mount) continue;
    lines.push(`(deny file-write* ${subpath(path)})`);
    for (let folder = dirname(path); holds(mount, folder); folder = dirname(folder)) above.add(folder);
  }
  for (const folder of above) lines.push(`(deny file-write-create file-write-unlink ${literal(folder)})`, `(deny file-write-create (regex (string-append "^" (regex-quote ${given(folder)}) ${given(`/[^/]*(${passedOver})`)})))`);
  if (policy.unreadable?.length) {
    const within = `(require-any ${policy.mounts.map(({ host }) => subpath(host)).join(" ")})`;
    for (const name of policy.unreadable) lines.push(`(deny file-read-data file-read-xattr file-write* process-exec* (require-all ${within} (regex ${given(lastName(name))})))`);
  }
  // Only the word "localhost" is taken here, no address, and it means every address of this computer. `tcp4` leaves out those of IPv6. No narrower rule works, see record 0002.
  if (helperPort !== null) lines.push(`(allow network-outbound (remote tcp4 "localhost:${helperPort}"))`);
  return { profile: lines.join("\n"), parameters };
}

/** The rules as the system reads them. Paths stand in them only as the names of parameters. */
export const seatbeltProfile = (policy: SandboxPolicy, helperPort: number | null): string => confinement(policy, helperPort).profile;

/**
 * Starts a confined child in a group of processes of its own. `child.kill` ends only the first of them: `process.kill(-child.pid)` ends the group.
 * With `helperPort` it reaches that port and nothing else, but on every IPv4 address of this computer: whoever opens the port sees to it that no other
 * program has it. How to use it stands in the policy's environment.
 */
export function spawnSeatbelt(policy: SandboxPolicy, command: readonly string[], helperPort: number | null, stdin: "pipe" | "ignore" = "ignore"): ChildProcess {
  const { profile, parameters } = confinement(policy, helperPort);
  const certificates = "/private/etc/ssl/cert.pem";
  return spawn(sandboxExec, ["-p", profile, ...Object.entries(parameters).flatMap(([name, value]) => ["-D", `${name}=${value}`]), "--", ...command], {
    cwd: policy.workingDirectory, stdio: [stdin, "pipe", "pipe"],
    // Without a terminal of the person's to type into.
    detached: true,
    env: {
      PATH: "/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin", HOME: policy.home, TMPDIR: policy.home, LANG: "en_US.UTF-8", TERM: "dumb",
      USER: "user", PYTHONDONTWRITEBYTECODE: "1", GIT_TERMINAL_PROMPT: "0", GIT_CONFIG_NOSYSTEM: "1",
      GIT_AUTHOR_NAME: "Assistant", GIT_AUTHOR_EMAIL: "assistant@localhost", GIT_COMMITTER_NAME: "Assistant", GIT_COMMITTER_EMAIL: "assistant@localhost",
      // Git looks for a repository in the folders above too, and gives up when it may not look there.
      GIT_CEILING_DIRECTORIES: policy.mounts.map(({ host }) => dirname(host)).join(":"),
      // The system's own service for certificates stays closed, because it fetches addresses that a certificate names.
      CURL_CA_BUNDLE: certificates, SSL_CERT_FILE: certificates, GIT_SSL_CAINFO: certificates,
      ...(existsSync(commandLineTools) ? { DEVELOPER_DIR: commandLineTools } : {}),
      ...policy.environment, ...policy.secrets,
    },
  });
}

/** What a command that failed at a protected name is told, or undefined. `output` is what it printed. */
export function protectedNote(policy: SandboxPolicy, output: string): string | undefined {
  if (!/Operation not permitted|EPERM/i.test(output)) return undefined;
  const words = new Set(output.toLowerCase().split(/[\s/'":]+/));
  const isNamed = (path: string) => policy.mounts.some(({ inside }) => holds(inside, path) && words.has(path.slice(inside.length + 1).replace(/\/.*/s, "").toLowerCase()));
  return policy.protectedPaths.some(isNamed) ? "[Protected names such as .git/config cannot be made or changed by commands. A repository is made by the person.]" : undefined;
}

function outcome(policy: SandboxPolicy, script: string, helperPort: number): Promise<{ code: number | null; output: string }> {
  return new Promise((resolve) => {
    const child = spawnSeatbelt(policy, ["/bin/bash", "-c", script], helperPort);
    let output = "";
    const timer = setTimeout(() => { try { process.kill(-(child.pid as number), "SIGKILL"); } catch { child.kill("SIGKILL"); } }, 10_000);
    for (const stream of [child.stdout, child.stderr]) stream?.on("data", (part: Buffer) => { output = (output + part.toString("utf8")).slice(-10_000); });
    child.once("error", (error) => { clearTimeout(timer); resolve({ code: null, output: error.message }); });
    child.once("close", (code) => { clearTimeout(timer); resolve({ code, output }); });
  });
}

/** Set aside for examples: no computer has them, so nobody is asked anything should the confinement not hold. */
const [nobody, nobodySix] = ["192.0.2.1", "2001:db8::1"];
/**
 * Really tries to get out. Every attempt must be refused by the system in so many words: a connection that merely fails shows nothing, because the
 * computer can be offline. Those in `silent` give no reason, so there only failing counts.
 */
export async function checkSeatbelt(): Promise<{ available: boolean; reason: string }> {
  if (process.platform !== "darwin") return { available: false, reason: "This confinement exists only on macOS." };
  const sentence = "This version of macOS does not hold commands back as it should.";
  if (!existsSync(sandboxExec)) return { available: false, reason: sentence };
  const top = realpathSync.native(mkdtempSync(join(tmpdir(), "nh-check-")));
  try {
    const [work, home] = [join(top, "work"), join(top, "home")];
    for (const folder of [work, home]) mkdirSync(folder);
    writeFileSync(join(top, "beside"), "beside"); writeFileSync(join(work, ".env"), "secret");
    const policy: SandboxPolicy = { mounts: [work, home].map((host) => ({ host, inside: host, writable: true })), protectedPaths: [join(work, ".vscode")], unreadable: [".env*"], workingDirectory: work, home, environment: { PERSON: homedir(), PATH: "/usr/bin:/bin:/usr/sbin:/sbin" } };
    // Two ports that hardly any computer listens on. The first one stands for the helper's.
    const [open, closed] = [9, 11];
    const refused: Record<string, string> = {
      "http": `curl -sv -m 3 http://${nobody}/`, "http to this computer": `curl -sv -m 3 http://127.0.0.1:${closed}/`, "http over IPv6": `curl -sgv -m 3 'http://[${nobodySix}]/'`, "http to this computer over IPv6": `curl -sgv -m 3 'http://[::1]:${closed}/'`,
      "the helper's port elsewhere": `nc -v -G 3 -w 3 ${nobody} ${open}`, "the helper's port over IPv6": `nc -v -G 3 -w 3 ::1 ${open}`, "another port": `nc -v -G 3 -w 3 127.0.0.1 ${closed}`,
      "a datagram": `echo x | nc -v -u -w 1 ${nobody} 443`, "a datagram to the helper's port": `echo x | nc -v -u -w 1 127.0.0.1 ${open}`,
      "a name by UDP": `dig +time=1 +tries=1 @${nobody} example.invalid`, "a name by TCP": `dig +tcp +time=1 +tries=1 @${nobody} example.invalid`, "the shell": `exec 3<>/dev/tcp/${nobody}/443`, "ping": `ping -c 1 -t 1 ${nobody}`,
      "writing beside the folder": "touch ../made", "reading beside the folder": "cat ../beside", "the home folder": 'ls "$PERSON"', "a protected name": "mkdir .vscode", "a file with a secret": "cat .ENV",
      "another program's environment": `perl -e '$m=pack("i3",1,49,${process.pid});$l=pack("Q",0);exit 0 if syscall(202,$m,3,0,$l,0,0)==0;print "$!";exit 1'`,
    };
    const silent: Record<string, string> = { "the person's keys": 'cat "$PERSON/.ssh/config"', "a socket": "echo x | nc -w 1 -U /private/var/run/mDNSResponder", "another program": "open -g https://example.invalid/" };
    const works = await outcome(policy, `echo made > file && cat file; nc -v -G 3 -w 3 127.0.0.1 ${open} </dev/null`, open);
    if (!works.output.startsWith("made\n") || /not permitted/i.test(works.output)) return { available: false, reason: `${sentence} Nothing could be written in the folder, or the helper could not be reached.` };
    for (const [name, script] of [...Object.entries(refused), ...Object.entries(silent)]) {
      const { code, output } = await outcome(policy, script, open);
      if (code === 0 || (name in refused && !/not permitted/i.test(output))) return { available: false, reason: `${sentence} Not refused: ${name}.` };
    }
    return { available: true, reason: "" };
  } catch (error) {
    return { available: false, reason: `${sentence} ${(error as Error).message}` };
  } finally {
    rmSync(top, { recursive: true, force: true });
  }
}

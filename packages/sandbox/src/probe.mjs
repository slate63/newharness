// TEMPORARY: small profiles that show which rule does what.
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { spawn, spawnSync } from "node:child_process";
import { createServer } from "node:net";
import { homedir } from "node:os";
import { join } from "node:path";
const root = realpathSync.native(mkdtempSync(join(homedir(), "nh-probe-")));
const run = (profile, args, params = {}) => { const r = spawnSync("/usr/bin/sandbox-exec", ["-p", profile, ...Object.entries(params).flatMap(([k, v]) => ["-D", `${k}=${v}`]), ...args], { cwd: root, encoding: "utf8", timeout: 20000 }); return `${r.status} ${(r.stdout + r.stderr).trim().replaceAll("\n", " | ").slice(0, 260)}`; };
const say = (what, result) => console.log(`${what}\n     ${result}`);

// 1. Which sysctl rule opens the environment of another process. The process is no program of Apple's, whose environment the system may leave out itself.
copyFileSync(process.execPath, join(root, "node"));
const other = spawn(join(root, "node"), ["-e", "setTimeout(()=>{},90000)"], { env: { NH_TOKEN: "SECRETVALUE" }, stdio: "ignore" });
await new Promise((r) => setTimeout(r, 1500));
const env = ["/usr/bin/perl", "-e", `my $m=pack("i3",1,49,${other.pid});my $l=pack("Q",262144);my $b="\\0"x262144;my $r=syscall(202,$m,3,$b,$l,0,0);print "r=$r errno=$! env=".($b=~/SECRETVALUE/?1:0)`];
const all = ["/usr/bin/perl", "-e", `my $m=pack("i4",1,14,0,0);my $l=pack("Q",0);my $r=syscall(202,$m,3,0,$l,0,0);print "list r=$r errno=$! bytes=".unpack("Q",$l)`];
const base = "(version 1)(deny default)(allow process-fork process-exec* file-read* file-map-executable)";
const names = ["hw.", "machdep.", "vm.", "security.mac.lockdown_mode_state", "sysctl.", "user.", "kern.arg", "kern.boot", "kern.hostname", "kern.iossupportversion", "kern.maxfiles", "kern.maxproc", "kern.memorystatus_level", "kern.ngroups", "kern.os", "kern.secure_kernel", "kern.usrstack", "kern.version", "kern.willshutdown"];
const pre = (list) => `(allow sysctl-read ${list.map((n) => `(sysctl-name-prefix "${n}")`).join("")})`;
const ps = "(allow process-info* (target same-sandbox))";
const profiles = { "no sysctl": base, "no sysctl, process-info same": base + ps, "exact hw.ncpu": base + '(allow sysctl-read (sysctl-name "hw.ncpu"))', "all prefixes": base + pre(names), "all prefixes, process-info same": base + ps + pre(names),
  "denied by name": base + ps + pre(names) + '(deny sysctl-read (sysctl-name-prefix "kern.procargs"))', "denied to others": base + ps + pre(names) + "(deny process-info* (target others))", "everything but": base + ps + '(allow sysctl-read)(deny sysctl-read (sysctl-name-prefix "kern.proc"))' };
for (const n of names) profiles[`only ${n}`] = base + pre([n]);
say("free: env", spawnSync(env[0], env.slice(1), { encoding: "utf8" }).stdout); say("free: list", spawnSync(all[0], all.slice(1), { encoding: "utf8" }).stdout);
for (const [name, profile] of Object.entries(profiles)) { say(`${name}: env`, run(profile, env)); say(`${name}: list`, run(profile, all)); }
say("all prefixes: net name", run(profiles["all prefixes"], ["/usr/sbin/sysctl", "net.inet.tcp.sendspace"])); say("all prefixes: kern.procargs2 by name", run(profiles["all prefixes"], ["/usr/sbin/sysctl", "kern.bootargs", "kern.ostype"]));

// 2. What the disk takes for the same name, and what a pattern takes for it.
for (const [odd, plain] of [[".v\u017fcode", ".vscode"], [".pro\ufb01le", ".profile"], [".\u200dvscode", ".vscode"], [".vscode\ufeff", ".vscode"], [".\u212aey", ".key"], [".a\u00dfb", ".assb"], [".VSCODE", ".vscode"]]) {
  mkdirSync(join(root, odd)); say(`disk: ${JSON.stringify(odd)} is ${plain}`, existsSync(join(root, plain))); rmSync(join(root, odd), { recursive: true });
  const letters = plain.slice(1).replace(/[a-z]/g, (c) => `[${c}${c.toUpperCase()}]`);
  say(`   pattern in any case refuses it`, run('(version 1)(allow default)(deny file-write-create (regex (param "R")))', ["/bin/mkdir", odd], { R: `/\\.${letters}($|/)` })); rmSync(join(root, odd), { recursive: true, force: true });
  say(`   literal refuses it`, run('(version 1)(allow default)(deny file-write-create (literal (param "R")))', ["/bin/mkdir", odd], { R: join(root, plain) })); rmSync(join(root, odd), { recursive: true, force: true });
}
for (const [pattern, tried] of [["/[^/]*[^ -~][^/]*$", ["plain", "\u00fcber", ".v\u017fcode", ".pro\ufb01le", ".\u200dvscode"]], ["/[^/]*\u017f", ["sub", "tub", "a\u017fb"]], ["/[^/]*\ufb01", ["fine", "fun", "it", "a\ufb01b"]], ["/[^/]*\u200d", ["sub", "a\u200db", "plain"]], ["/[^/]*(\ufb00|\u00df)", ["fun", "ass", "as"]]])
  for (const name of tried) { say(`pattern ${JSON.stringify(pattern)} on ${JSON.stringify(name)}`, run('(version 1)(allow default)(deny file-write-create (regex (param "R")))', ["/bin/mkdir", name], { R: pattern })); rmSync(join(root, name), { recursive: true, force: true }); }

// 3. The address of the port.
const listen = (host, port) => new Promise((r) => { const s = createServer((c) => c.end("ANSWER")).listen(port, host, () => r(s)); s.unref(); });
const four = await listen("127.0.0.1", 0); const port = four.address().port; await listen("::1", port);
const nc = (rule, host) => new Promise((resolve) => { const c = spawn("/usr/bin/sandbox-exec", ["-p", `(version 1)(deny default)(allow process-exec* file-read* sysctl-read)${rule}`, "/usr/bin/nc", "-v", "-w", "3", host, String(port)], { stdio: ["ignore", "pipe", "pipe"] }); let o = ""; c.stdout.on("data", (d) => { o += d; }); c.stderr.on("data", (d) => { o += d; }); c.on("close", (code) => resolve(`${code} ${o.trim().replaceAll("\n", " | ").slice(0, 200)}`)); });
for (const kind of ["tcp", "tcp4", "ip4"]) for (const host of ["localhost", "127.0.0.1"]) for (const to of ["127.0.0.1", "::1", "::ffff:127.0.0.1"]) say(`(remote ${kind} "${host}:PORT") to ${to}`, await nc(`(allow network-outbound (remote ${kind} "${host}:${port}"))`, to));
other.kill(); rmSync(root, { recursive: true, force: true }); process.exit(0);

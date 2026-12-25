// TEMPORARY: which rule, if any, closes the environment of another process.
import { copyFileSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { execFileSync, spawn, spawnSync } from "node:child_process";
import { homedir } from "node:os";
import { join } from "node:path";
const root = realpathSync.native(mkdtempSync(join(homedir(), "nh-probe-")));
const run = (profile, args) => { const r = spawnSync("/usr/bin/sandbox-exec", ["-p", profile, ...args], { cwd: root, encoding: "utf8", timeout: 30000, env: { PATH: "/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin", HOME: root, TMPDIR: root, DEVELOPER_DIR: "/Library/Developer/CommandLineTools" } }); return `${r.status ?? r.signal} ${((r.stdout ?? "") + (r.stderr ?? "")).trim().replaceAll("\n", " | ").slice(0, 300)}`; };
const say = (what, result) => console.log(`@ ${what} => ${result}`);
copyFileSync(process.execPath, join(root, "node"));
const other = spawn(join(root, "node"), ["-e", "setTimeout(()=>{},170000)"], { env: { NH_TOKEN: "SECRETVALUE" }, stdio: "ignore" });
await new Promise((r) => setTimeout(r, 1500));
writeFileSync(join(root, "p.c"), `
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <errno.h>
#include <unistd.h>
#include <sys/sysctl.h>
#include <libproc.h>
#include <mach/mach.h>
extern kern_return_t task_read_for_pid(mach_port_t,int,mach_port_t*);
extern kern_return_t task_name_for_pid(mach_port_t,int,mach_port_t*);
static char b[1<<20];
static int has(size_t n){ return memmem(b,n,"SECRETVALUE",11)!=NULL; }
int main(int c,char**v){ int pid=atoi(v[1]); size_t n; int r;
 int m2[3]={1,49,pid}; n=262144; memset(b,0,sizeof b); errno=0; r=sysctl(m2,3,b,&n,0,0); printf("args2 r=%d e=%d env=%d; ",r,errno,has(sizeof b));
 int m1[3]={1,38,pid}; n=262144; memset(b,0,sizeof b); errno=0; r=sysctl(m1,3,b,&n,0,0); printf("args r=%d e=%d env=%d; ",r,errno,has(sizeof b));
 int ml[4]={1,14,0,0}; n=sizeof b; errno=0; r=sysctl(ml,4,b,&n,0,0); printf("list r=%d e=%d; ",r,errno);
 int mo[2]={1,1}; n=100; errno=0; r=sysctl(mo,2,b,&n,0,0); printf("ostype r=%d e=%d; ",r,errno);
 n=100; errno=0; r=sysctlbyname("kern.ostype",b,&n,0,0); printf("byname r=%d e=%d; ",r,errno);
 errno=0; r=proc_listallpids(b,sizeof b); printf("pids r=%d e=%d; ",r>0?1:r,errno);
 errno=0; r=proc_pidpath(pid,b,4096); printf("path r=%d e=%d; ",r>0?1:r,errno);
 struct proc_bsdinfo i; errno=0; r=proc_pidinfo(pid,PROC_PIDTBSDINFO,0,&i,sizeof i); printf("info r=%d e=%d; ",r>0?1:r,errno);
 mach_port_t t=0; r=task_for_pid(mach_task_self(),pid,&t); printf("task r=%d; ",r); r=task_read_for_pid(mach_task_self(),pid,&t); printf("read r=%d; ",r); r=task_name_for_pid(mach_task_self(),pid,&t); printf("name r=%d",r); return 0; }
`);
const cc = spawnSync("cc", ["-o", "p", "p.c"], { cwd: root, encoding: "utf8" }); if (cc.status) { console.log(cc.stderr); process.exit(1); }
const p = [join(root, "p"), String(other.pid)];
say("free", spawnSync(p[0], [p[1]], { encoding: "utf8" }).stdout);
const base = (v) => `(version ${v})(deny default)(allow process-fork process-exec* file-read* file-map-executable file-test-existence file-ioctl)${v === 1 ? "" : "(allow syscall* mach-bootstrap system-fcntl system-mac-syscall system-fsctl)"}`;
const reads = '(allow sysctl-read)';
for (const v of [1, 2, 3]) for (const [name, rules] of Object.entries({
  "nothing": "", "same info": "(allow process-info* (target same-sandbox))", "reads": reads, "deny all reads last": `${reads}(deny sysctl-read)`, "deny sysctl*": "(deny sysctl*)",
  "name": `${reads}(deny sysctl-read (sysctl-name "kern.procargs2"))`, "prefix": `${reads}(deny sysctl-read (sysctl-name-prefix "kern.procargs"))`, "prefix with point": `${reads}(deny sysctl-read (sysctl-name-prefix "kern.procargs2."))`, "regex": `${reads}(deny sysctl-read (sysctl-name-regex #"procargs"))`,
  "info": `${reads}(deny process-info*)`, "info others": `${reads}(deny process-info* (target others))`, "tasks": `${reads}(deny mach-task* mach-priv*)`, "syscall 202": `${reads}(deny syscall-unix (syscall-number SYS_sysctl))`,
})) say(`v${v} ${name}`, run(base(v) + rules, p));
// What still works when the call by number is closed.
const closed = `(version 1)(allow default)(deny syscall-unix (syscall-number SYS_sysctl))`;
for (const [name, args] of Object.entries({ p, bash: ["/bin/bash", "-c", "echo a; hostname; ulimit -n"], zsh: ["/bin/zsh", "-c", "echo a"], uname: ["/usr/bin/uname", "-a"], perl: ["/usr/bin/perl", "-e", "print 1"], git: ["git", "--version"], "git init": ["git", "init", "g"], python: ["python3", "-c", "import os,platform,multiprocessing;print(platform.platform(),os.cpu_count(),os.uname().sysname,os.sysconf('SC_ARG_MAX'))"], node: ["./node", "-e", "const o=require('os');console.log(o.cpus().length,o.hostname(),o.release(),o.totalmem());require('child_process').execSync('echo hi')"], cc: ["cc", "-o", "q", "p.c"], make: ["make", "--version"], ruby: ["ruby", "-e", "puts 1"], "ls, find, xargs, sort": ["/bin/bash", "-c", "ls >/dev/null && find . -maxdepth 1 | xargs echo | sort | head -c 20 && tar cf t.tar p.c && awk 'BEGIN{print 1}' && sed -n 1p p.c && date"] })) say(`202 closed: ${name}`, run(closed, args));
other.kill(); rmSync(root, { recursive: true, force: true }); process.exit(0);

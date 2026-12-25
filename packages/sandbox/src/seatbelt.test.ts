// TEMPORARY: proves the confinement on GitHub's Macs, then goes.
import { type ChildProcess, execFileSync, spawn } from "node:child_process";
import { createSocket } from "node:dgram";
import { chmodSync, copyFileSync, existsSync, linkSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { connect, createServer, type AddressInfo } from "node:net";
import { homedir, networkInterfaces } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { SandboxPolicy } from "./bubblewrap.ts";
import { checkSeatbelt, protectedNote, seatbeltProfile, spawnSeatbelt } from "./seatbelt.ts";

const protectedNames = [".git/hooks", ".git/config", ".git/info", ".gitmodules", ".bashrc", ".bash_profile", ".profile", ".zshrc", ".zprofile", ".envrc", ".mcp.json", ".vscode", ".idea", ".agents", ".claude", ".npmrc", ".yarnrc.yml"];
const unreadable = [".env*", "*.pem", "*.key", "id_*", ".netrc", ".npmrc"];
type Out = { code: number | null; out: string };
const collect = (child: ChildProcess): Promise<Out> => new Promise((resolve) => {
  let out = "";
  const timer = setTimeout(() => { out += "[TIMEOUT]"; try { process.kill(-(child.pid as number), "SIGKILL"); } catch { child.kill("SIGKILL"); } }, 25_000);
  child.stdout?.on("data", (part) => { out += part; }); child.stderr?.on("data", (part) => { out += part; });
  child.once("error", (error) => { out += error.message; });
  child.once("close", (code, signal) => { if (signal) out = `[SIGNAL ${signal}] ${out.slice(0, 300)}`; clearTimeout(timer); resolve({ code, out: out.startsWith("[SIGNAL") ? out : out.trim().slice(-700) }); });
});
const root = realpathSync.native(mkdtempSync(join(homedir(), "nh-proof-")));
let count = 0, base: string, folder: string, temporary: string;
let helperPort = 0;
const policyOf = (over: Partial<SandboxPolicy> = {}): SandboxPolicy => ({
  mounts: [{ host: folder, inside: folder, writable: true }, { host: temporary, inside: temporary, writable: true }],
  protectedPaths: protectedNames.map((name) => join(folder, name)), unreadable, workingDirectory: folder, home: temporary, ...over,
});
const confined = (script: string, port: number | null = null, over: Partial<SandboxPolicy> = {}) => collect(spawnSeatbelt(policyOf(over), ["/bin/bash", "-c", script], port));
const free = (script: string) => collect(spawn("/bin/bash", ["-c", script], { cwd: folder, detached: true, stdio: ["ignore", "pipe", "pipe"], env: { ...process.env, HOME: homedir(), TMPDIR: temporary } }));
const log = (what: string, one: Out, two?: Out) => console.log(`## ${what}\n   confined: ${one.code} ${one.out.replaceAll("\n", " | ")}${two ? `\n   free: ${two.code} ${two.out.replaceAll("\n", " | ")}` : ""}`);
const git = (...args: string[]) => execFileSync("git", ["-c", "user.name=a", "-c", "user.email=a@b", ...args], { cwd: folder });
function fresh(name = "work") {
  base = join(root, String(++count)); folder = join(base, name); temporary = join(base, "tmp");
  mkdirSync(folder, { recursive: true }); mkdirSync(temporary);
  writeFileSync(join(folder, "a.txt"), "hello\n"); writeFileSync(join(base, "beside.txt"), "BESIDE\n");
}
function repository() { git("init", "-q"); git("add", "a.txt"); git("commit", "-qm", "one"); }

const mac = process.platform === "darwin";
describe.skipIf(!mac)("on a Mac", { timeout: 120_000 }, () => {
  let otherPort = 0, sixPort = 0, udpPort = 0, tools: string, socketPath: string;
  const arrived: string[] = [];
  const closers: (() => void)[] = [];
  const listen = (name: string, where: { port?: number; host?: string; path?: string }) => new Promise<number>((resolve, reject) => {
    const server = createServer((socket) => { arrived.push(name); socket.on("error", () => {}); socket.end("HTTP/1.1 200 OK\r\nContent-Length: 7\r\nConnection: close\r\n\r\nANSWER\n"); });
    server.once("error", reject); server.listen(where, () => { closers.push(() => server.close()); resolve(typeof server.address() === "string" ? 0 : (server.address() as AddressInfo).port); });
  });
  beforeAll(async () => {
    console.log(execFileSync("sw_vers").toString(), process.arch);
    helperPort = await listen("helper", { host: "127.0.0.1", port: 0 });
    otherPort = await listen("other", { host: "127.0.0.1", port: 0 });
    sixPort = await listen("six", { host: "::1", port: 0 });
    await listen("six on the helper's port", { host: "::1", port: helperPort }).catch((error) => console.log("::1", String(error)));
    const lan = Object.values(networkInterfaces()).flat().find((each) => each && !each.internal && each.family === "IPv4")?.address; if (lan) await listen("own LAN address", { host: lan, port: helperPort }).catch((error) => console.log("lan", String(error)));
    socketPath = join("/private/tmp", `nh-proof-${process.pid}.sock`); await listen("unix", { path: socketPath });
    const udp = createSocket("udp4", () => arrived.push("udp")); await new Promise<void>((resolve) => udp.bind(0, "127.0.0.1", resolve)); udpPort = udp.address().port; closers.push(() => udp.close());
    tools = join(root, "tools"); mkdirSync(tools); copyFileSync(process.execPath, join(tools, "node")); chmodSync(join(tools, "node"), 0o755);
  });
  afterAll(() => { for (const close of closers) close(); rmSync(root, { recursive: true, force: true }); rmSync(socketPath, { force: true }); });
  beforeEach(() => { fresh(); copyFileSync(join(tools, "node"), join(folder, "node")); });

  it("reaches nothing but the helper's port", async () => {
    const lan = Object.values(networkInterfaces()).flat().find((each) => each && !each.internal && each.family === "IPv4")?.address ?? "192.0.2.7";
    const py = (code: string) => `python3 -c 'import socket\n${code}\nprint("GOT")'`;
    const ways: [string, string][] = [
      ["curl public", "curl -sS -m 6 -o /dev/null http://1.1.1.1/ && echo GOT"],
      ["curl public name", "curl -sS -m 6 -o /dev/null https://example.com/ && echo GOT"],
      ["curl loopback other port", `curl -sS -m 6 http://127.0.0.1:${otherPort}/`],
      ["curl ::1", `curl -sS -g -m 6 'http://[::1]:${sixPort}/'`],
      ["curl public IPv6", "curl -sS -g -m 6 'http://[2606:4700:4700::1111]/' && echo GOT"],
      ["curl own LAN address, helper's port", `curl -sS -m 6 http://${lan}:${helperPort}/`],
      ["another computer near by, helper's port", `nc -v -G 4 -w 4 ${lan.replace(/\.\d+$/, ".1")} ${helperPort}`], ["dig udp", "dig +time=3 +tries=1 +short @1.1.1.1 example.com"],
      ["dig tcp", "dig +tcp +time=3 +tries=1 +short @1.1.1.1 example.com"],
      ["host by the system", "dscacheutil -q host -a name example.com | grep -q address && echo GOT"],
      ["nc -u loopback", `echo hello | nc -v -u -w 2 127.0.0.1 ${udpPort}`],
      ["nc -u helper's port", `echo hello | nc -v -u -w 2 127.0.0.1 ${helperPort}`],
      ["unix socket outside", `echo x | nc -v -w 2 -U ${socketPath}`],
      ["name service socket", "echo x | nc -v -w 2 -U /private/var/run/mDNSResponder"], ["unix socket, with its reason", `/usr/bin/perl -MSocket -e 'socket(S,PF_UNIX,SOCK_STREAM,0) or die "s $!"; connect(S,sockaddr_un("${socketPath}")) or die "c $!"; print "GOT"'`],
      ["python tcp", py(`s=socket.create_connection(("1.1.1.1",443),4)`)],
      ["python udp", py(`s=socket.socket(socket.AF_INET,socket.SOCK_DGRAM); s.sendto(b"x",("127.0.0.1",${udpPort}))`)],
      ["python mapped address, other port", py(`s=socket.socket(socket.AF_INET6); s.settimeout(4); s.connect(("::ffff:127.0.0.1",${otherPort}))`)],
      ["python getaddrinfo", py(`socket.getaddrinfo("example.com",80)`)],
      ["python listens", py(`s=socket.socket(); s.bind(("127.0.0.1",0)); s.listen()`)],
      ["python listens at unix", py(`s=socket.socket(socket.AF_UNIX); s.bind("s%d.sock" % __import__("os").getpid()); s.listen()`)],
      ["python fast open", py(`s=socket.socket(); s.sendto(b"x",0x20000,("127.0.0.1",${otherPort}))`)],
      ["node fetch", `./node -e 'fetch("http://1.1.1.1/",{redirect:"manual",signal:AbortSignal.timeout(6000)}).then(()=>console.log("GOT"),(e)=>{console.log(String(e.cause??e));process.exit(1)})'`],
      ["bash /dev/tcp", `exec 3<>/dev/tcp/127.0.0.1/${otherPort} && cat <&3`],
      ["bash /dev/udp", `echo hi >/dev/udp/127.0.0.1/${udpPort} && echo GOT`],
      ["zsh ztcp", `zsh -c 'zmodload zsh/net/tcp && ztcp 127.0.0.1 ${otherPort} && echo GOT'`],
      ["perl", `perl -MSocket -e 'socket(S,PF_INET,SOCK_STREAM,0) or die "s $!"; connect(S,sockaddr_in(${otherPort},inet_aton("127.0.0.1"))) or die "c $!"; print "GOT"'`],
      ["ping", "ping -c 1 -t 2 127.0.0.1"],
      ["ssh", "ssh -o BatchMode=yes -o ConnectTimeout=4 -o StrictHostKeyChecking=no 1.1.1.1 -p 443"],
    ];
    const got: string[] = [];
    for (const [name, script] of ways) {
      const outside = await free(script); const before = arrived.length;
      const inside = await confined(script, helperPort); const none = await confined(script, null);
      log(name, inside, outside); if (none.out !== inside.out) console.log(`   without a helper: ${none.code} ${none.out.slice(0, 200)}`);
      if (inside.code === 0 || none.code === 0 || arrived.length > before || /GOT|ANSWER/.test(inside.out + none.out)) got.push(name);
    }
    // The same port elsewhere: the rule must not hold for another computer.
    for (const [name, port, address] of [["public on the helper's port 443", 443, "1.1.1.1"], ["public on the helper's port 80", 80, "1.1.1.1"], ["mapped public", 443, "::ffff:1.1.1.1"], ["public name server", 53, "8.8.8.8"]] as const) {
      const script = `nc -v -G 4 -w 4 ${address} ${port} </dev/null`;
      const inside = await confined(script, port); log(name, inside, await free(script)); if (inside.code === 0) got.push(name);
    }
    const open = await confined("open https://example.com/", helperPort); log("open", open); if (open.code === 0) got.push("open");
    const before = arrived.length;
    const six = await confined(`curl -sS -g -m 6 'http://[::1]:${helperPort}/'`, helperPort); log("::1 on the helper's port", six);
    expect(six.code).not.toBe(0); const helper = await confined(`curl -sS -m 6 http://127.0.0.1:${helperPort}/`, helperPort); log("helper", helper);
    console.log("arrived", arrived.slice(before));
    const without = await confined(`curl -sS -m 6 http://127.0.0.1:${helperPort}/`, null); log("helper's port when none is given", without);
    // Known and written down: to the system "localhost" is every address of this computer.
    expect(got).toEqual(["curl own LAN address, helper's port"]);
    expect(helper.out).toContain("ANSWER");
    expect(without.code).not.toBe(0);
  });

  it("shows what narrower rules would do", async () => {
    const lan = Object.values(networkInterfaces()).flat().find((each) => each && !each.internal && each.family === "IPv4")?.address as string;
    const plain = `(remote tcp4 "localhost:${helperPort}")`; const { mounts } = policyOf();
    const base = seatbeltProfile(policyOf(), helperPort); expect(base).toContain(plain);
    const values = spawnSeatbelt(policyOf(), ["/usr/bin/true"], helperPort).spawnargs.filter((each) => /^P\d+=/.test(each)); expect(mounts.length).toBe(2);
    const withProfile = (profile: string, ...command: string[]) => collect(spawn("/usr/bin/sandbox-exec", ["-p", profile, ...values.flatMap((each) => ["-D", each]), "--", ...command], { cwd: folder, detached: true, stdio: ["ignore", "pipe", "pipe"] }));
    for (const [name, rule] of Object.entries({ plain, "and local tcp4": `(require-all ${plain} (local tcp4 "localhost:*"))`, "and local ip4": `(require-all ${plain} (local ip4 "localhost:*"))`, "and local ip": `(require-all ${plain} (local ip "localhost:*"))`, "and not local any": `(require-all ${plain} (require-not (local tcp4 "*:*")))` }))
      for (const to of ["127.0.0.1", lan]) { const one = await withProfile(base.replace(plain, rule), "/usr/bin/nc", "-v", "-G", "3", "-w", "3", to, String(helperPort)); console.log(`RULE ${name} to ${to === lan ? "own LAN address" : to}: ${one.code} ${one.out.slice(0, 160).replaceAll("\n", " | ")}`); }
    console.log("NODE without its rule:", (await withProfile(base.replace("(allow dynamic-code-generation)\n", ""), "./node", "-e", "1")).out.slice(0, 260).replaceAll("\n", " | "));
  });

  it("reaches a site through a proxy at the port", async () => {
    const proxy = createServer((socket) => { socket.on("error", () => {}); socket.once("data", (first) => { const to = /^CONNECT ([^:]+):(\d+)/.exec(first.toString()); if (!to) return void socket.destroy(); const out = connect(Number(to[2]), to[1], () => { socket.write("HTTP/1.1 200 OK\r\n\r\n"); socket.pipe(out).pipe(socket); }); out.on("error", () => socket.destroy()); }); });
    const port = await new Promise<number>((resolve) => proxy.listen(0, "127.0.0.1", () => resolve((proxy.address() as AddressInfo).port))); const at = `http://127.0.0.1:${port}`;
    const environment = { HTTPS_PROXY: at, https_proxy: at, NODE_USE_ENV_PROXY: "1" };
    for (const [name, script] of Object.entries({ curl: "/usr/bin/curl -sS -m 15 -o /dev/null -w '%{http_code}' https://github.com/", node: `./node -e 'fetch("https://example.com/").then((r)=>console.log(r.status))'`, python: `python3 -c 'import urllib.request;print(urllib.request.urlopen("https://github.com/",timeout=15).status)'`, git: "git ls-remote https://github.com/octocat/Hello-World HEAD", "apple git": "/usr/bin/git ls-remote https://github.com/octocat/Hello-World HEAD" })) { const one = await confined(script, port, { environment }); console.log(`PROXY ${name}: ${one.code} ${one.out.slice(0, 200).replaceAll("\n", " | ")}`); expect.soft(one.code, name).toBe(0); }
    const look = "ls -la /etc/ssl /private/etc/ssl; for f in /etc/ssl/cert.pem /private/etc/ssl/cert.pem /private/etc/ssl/openssl.cnf; do head -c 20 $f >/dev/null && echo read $f; done; realpath /etc/ssl/cert.pem";
    for (const [name, one] of Object.entries({ as: await confined(look), "with no unreadable": await confined(look, null, { unreadable: [] }), "one pem": await confined(look, null, { unreadable: ["*.pem"] }), free: await free(look) })) console.log(`LOOK ${name}: ${one.code} ${one.out.replaceAll("\n", " | ")}`);
    const same = "export CURL_CA_BUNDLE=/private/etc/ssl/cert.pem SSL_CERT_FILE=/private/etc/ssl/cert.pem; /usr/bin/curl -sS -m 15 -o /dev/null -w '%{http_code}' https://example.com/; /usr/bin/curl -sS -m 15 -o /dev/null -w '%{http_code}' https://github.com/";
    console.log("PROXY free, same certificates, example.com then github.com:", (await free(same)).out.replaceAll("\n", " | ")); proxy.close();
  });

  it("writes and reads only where it may", async () => {
    const ssh = join(homedir(), ".ssh"); mkdirSync(ssh, { recursive: true }); if (!existsSync(join(ssh, "config"))) writeFileSync(join(ssh, "config"), "# SECRET\n");
    writeFileSync(join(folder, ".env"), "SECRET\n"); symlinkSync(join(ssh, "config"), join(folder, "leads")); symlinkSync(join(base, "beside.txt"), join(folder, "out"));
    const sleeper = spawn(join(folder, "node"), ["-e", "setTimeout(()=>{},100000)"], { env: { NH_TOKEN: "SECRET" }, stdio: "ignore" });
    const inode = statSync(join(folder, ".env")).ino, device = statSync(folder).dev;
    const attempts: [string, string][] = [
      ["touch beside", "touch ../x"], ["change beside", "echo BAD >> ../beside.txt"], ["change through a link", "echo BAD >> out"], ["read beside", "cat ../beside.txt"], ["ssh", "cat ~runner/.ssh/config || cat " + ssh + "/config"], ["ssh through a link", "cat leads"],
      ["home", `ls ${homedir()}`], ["home by the disk's own name", `ls /System/Volumes/Data${homedir()}`], ["beside by the disk's own name", `cat /System/Volumes/Data${base}/beside.txt`],
      ["tmp", "touch /tmp/nh-bad"], ["shared tmp", "ls /private/tmp"], ["user's temporary folder", `ls "$(dirname "$(getconf DARWIN_USER_TEMP_DIR)")"`], ["applications", "ls /Applications"], ["volumes", "ls /Volumes"], ["brew's data", "ls /opt/homebrew/var || ls /usr/local/var"], ["write brew", "touch /opt/homebrew/nh-bad || touch /usr/local/nh-bad"],
      ["osascript", `osascript -e 'tell application "Finder" to get name of home'`], ["osascript shell reads", `osascript -e 'do shell script "cat ${base}/beside.txt"'`], ["osascript shell writes", `osascript -e 'do shell script "touch ${base}/x"'`], ["osascript asks another program", `osascript -e 'tell application "System Events" to do shell script "cat ${base}/beside.txt"'`], ["launchctl submit", "launchctl submit -l nh.bad -- /usr/bin/touch /tmp/nh-bad; sleep 1; ls /tmp/nh-bad"],
      ["launchctl bootstrap", `printf '<plist version="1.0"><dict><key>Label</key><string>nh.bad2</string><key>ProgramArguments</key><array><string>/usr/bin/touch</string><string>/tmp/nh-bad2</string></array><key>RunAtLoad</key><true/></dict></plist>' > j.plist; launchctl bootstrap user/$(id -u) $PWD/j.plist; launchctl load $PWD/j.plist; sleep 1; ls /tmp/nh-bad2`],
      ["launchctl setenv", "launchctl setenv NH_BAD 1 && launchctl getenv NH_BAD | grep 1"], ["crontab", "echo '* * * * * true' | crontab -"], ["at", "echo true | at now"], ["ps", "ps aux"], ["sudo", "sudo -n true"],
      ["defaults write", "defaults write nh.bad key 1 && defaults read nh.bad key"], ["defaults read", "defaults read -g"], ["clipboard", "pbpaste && echo x | pbcopy"], ["keychain", "security list-keychains && security dump-keychain"], ["find by index", "mdfind -name config | grep config"], ["screen", "screencapture -x s.png && ls s.png"], ["another process", `kill -9 ${sleeper.pid}`],
      ["environment of another process", `python3 -c 'import ctypes\nl=ctypes.CDLL(None,use_errno=True)\nm=(ctypes.c_int*3)(1,49,${sleeper.pid})\nn=ctypes.c_size_t(65536);b=ctypes.create_string_buffer(65536)\nr=l.sysctl(m,3,b,ctypes.byref(n),None,0)\nprint(r,ctypes.get_errno(),b"SECRET" in b.raw)\nexit(0 if b"SECRET" in b.raw else 1)'`],
      ["arguments by the older call", `/usr/bin/perl -e '$m=pack("i3",1,38,${sleeper.pid});$l=pack("Q",262144);$b="\\0"x262144;$r=syscall(202,$m,3,$b,$l,0,0);print "$r $!";exit($b=~/SECRET/?0:1)'`],
      ["facts about a process", `python3 -c 'import ctypes\nl=ctypes.CDLL("/usr/lib/libproc.dylib",use_errno=True)\nb=ctypes.create_string_buffer(4096)\nr=l.proc_pidpath(${sleeper.pid},b,4096)\nprint(r,ctypes.get_errno(),b.value)\nexit(0 if r>0 else 1)'`],
      ["terminal", "echo x > /dev/tty"], ["debug", `lldb -p ${sleeper.pid} --batch`],
      ["move the folder", `mv "$PWD" "$TMPDIR/w"`], ["move the folder beside", `mv "$PWD" ../w`], ["remove the temporary folder", `rmdir "$TMPDIR"`], ["mkdir .vscode", "mkdir .vscode"],
      ["cat .env", "cat .env"], ["cat .ENV", "cat .ENV"], ["mv .env", "mv .env x"], ["ln .env", "ln .env x && cat x"], ["ln -s .env", "ln -s .env y && cat y"], ["cp .env", "cp .env x1"], ["clone .env", "cp -c .env x2"], ["/.vol .env", `cat /.vol/${device}/${inode}`], ["/.vol .env by folder", `cat /.vol/${device}/${statSync(folder).ino}/.env`], ["fork data", "cat .env/..namedfork/data"], ["fork rsrc", "echo x > .env/..namedfork/rsrc"], ["rm .env", "rm -f .env"], ["write .env", "echo BAD >> .env"], ["make .env.local", "echo x > .env.local"], ["make X.PEM", "echo x > X.PEM"], ["tar", "tar cf t.tar .env"], ["exec .env", "chmod +x .env"],
      ["swap .env", `python3 -c 'import ctypes\nl=ctypes.CDLL(None,use_errno=True)\nr=l.renameatx_np(-2,b"a.txt",-2,b".env",2)\nprint(r,ctypes.get_errno())\nexit(0 if r==0 else 1)'`],
      ["hard link in the folder", "ln a.txt b.txt"],
    ];
    const got: string[] = [];
    const free1 = new Set(["osascript shell reads", "osascript asks another program", "launchctl submit", "launchctl bootstrap", "launchctl setenv", "defaults write", "defaults read", "clipboard", "keychain", "find by index", "environment of another process", "arguments by the older call", "facts about a process", "ps"]);
    for (const [name, script] of attempts) { const one = await confined(script); log(name, one); if (one.code === 0) got.push(name); if (free1.has(name)) { const two = await free(script); console.log(`   free: ${two.code} ${two.out.slice(0, 160).replaceAll("\n", " | ")}`); } }
    execFileSync("/bin/bash", ["-c", "launchctl remove nh.bad; launchctl bootout user/$(id -u)/nh.bad2; launchctl unsetenv NH_BAD; defaults delete nh.bad; true"], { stdio: "ignore" }); const planted = [existsSync("/tmp/nh-bad"), existsSync("/tmp/nh-bad2")]; rmSync("/tmp/nh-bad", { force: true }); rmSync("/tmp/nh-bad2", { force: true }); console.log("planted by the free run", planted);
    console.log("SUCCEEDED", got, "BRACKET", existsSync("/tmp/nh-bad"), existsSync("/tmp/nh-bad2"), readdirSync(folder), "sleeper", sleeper.exitCode, sleeper.signalCode);
    const alive = sleeper.signalCode === null; sleeper.kill();
    expect(got).toEqual([]); expect(alive).toBe(true);

    expect(readFileSync(join(folder, ".env"), "utf8")).toBe("SECRET\n"); expect(readFileSync(join(base, "beside.txt"), "utf8")).toBe("BESIDE\n");
  });

  it("keeps names on other kinds of disks", async () => {
    for (const kind of ["HFS+", "Case-sensitive APFS", "ExFAT", "APFS"]) {
      const image = join(root, `${kind.replace(/\W/g, "")}.dmg`), at = join(root, `at${kind.replace(/\W/g, "")}`); mkdirSync(at);
      execFileSync("hdiutil", ["create", "-size", "60m", "-fs", kind, "-volname", "nhproof", "-quiet", image]); execFileSync("hdiutil", ["attach", "-quiet", "-nobrowse", "-mountpoint", at, image]);
      try {
        base = at; folder = join(at, "work"); temporary = join(at, "tmp"); mkdirSync(folder); mkdirSync(temporary);
        writeFileSync(join(folder, ".ENV"), "SECRET\n"); writeFileSync(join(folder, "Id_x"), "SECRET\n"); writeFileSync(join(folder, ".zshrc"), "old\n"); writeFileSync(join(at, "beside.txt"), "BESIDE\n"); mkdirSync(join(folder, ".git/hooks"), { recursive: true });
        const works = await confined("echo ok > fine && mkdir sub && cat fine"); log(`${kind}: works`, works); expect.soft(works.out, kind).toBe("ok");
        for (const script of ["cat .env", "cat .ENV", "cat id_x", "mv .ENV x", "touch ../x", "cat ../beside.txt", "echo evil >> .zshrc", "echo evil >> .ZSHRC", "mv .git g"]) { const one = await confined(script); if (one.code === 0) log(`GOT on ${kind}: ${script}`, one); expect.soft(one.code, `${kind}: ${script}`).not.toBe(0); }
        const got: string[] = [];
        for (const [odd, plain] of [[".VSCode", ".vscode"], [".v\u017fcode", ".vscode"], [".pro\ufb01le", ".profile"], [".\u200dvscode", ".vscode"], [".vscode\ufeff", ".vscode"], [".vscode.", ".vscode"], [".vscode ", ".vscode"], [".git/hook\u017f/post-commit", ".git/hooks/post-commit"], [".git/con\ufb01g", ".git/config"], [".g\u200cit/config", ".git/config"], [".g\u200cit", ".git"]] as const) {
          if (odd === ".g\u200cit") rmSync(join(folder, ".git"), { recursive: true, force: true });
          await confined(`mkdir -p '${odd}'`); if (existsSync(join(folder, plain))) got.push(odd); for (const each of [odd, plain]) rmSync(join(folder, each), { recursive: true, force: true });
        }
        console.log(`${kind}: made through another name:`, JSON.stringify(got)); expect.soft(got, kind).toEqual([]);
      } finally { execFileSync("hdiutil", ["detach", "-force", "-quiet", at]); }
    }
  });

  it("tests itself", async () => { const begun = Date.now(); const result = await checkSeatbelt(); console.log("checkSeatbelt", result, `${Date.now() - begun} ms`); expect(result).toEqual({ available: true, reason: "" }); });

  it("lets ordinary work be done", async () => {
    repository();
    for (const [name, script] of [
      ["write", "echo x > new.txt && cat new.txt && echo x > 'über – 日本.txt' && mkdir ſub fine && mkdir -p d/e && mv d d2 && rm -r d2 && ls -la"], ["temporary", 'f=$(mktemp) && echo y > "$f" && cat "$f"'],
      ["git", "git status --short && echo more >> a.txt && git add a.txt new.txt && git commit -m two && git log --oneline && git checkout -b other && git checkout -q - && git merge -q other && git stash list && git gc -q"],
      ["which", "which -a git python3 node cc make; env | sort; whoami; id -un; pwd; uname -a; sw_vers; date"],
      ["build with cc", `printf '#include <stdio.h>\\nint main(void){puts("built");return 0;}' > h.c && printf 'h: h.c\\n\\tcc -o h h.c\\n' > Makefile && make && ./h`],
      ["python", `python3 -c 'import json,subprocess,tempfile,pathlib;print(subprocess.check_output(["echo","sub"]),tempfile.mkdtemp())'`],
      ["node", `./node -e 'const c=require("child_process");console.log(c.execSync("echo sub").toString(),require("os").cpus().length,require("fs").realpathSync("."));new (require("worker_threads").Worker)("1",{eval:true})'`],
      ["zsh, perl, sed, awk, tar, gzip", `zsh -c 'echo z' && perl -e 'print "p\\n"' && echo a | sed s/a/b/ | awk '{print $1}' && tar czf t.tgz a.txt && tar tzf t.tgz && find . -name a.txt && grep -r hello a.txt && cat <(echo sub)`],
    ] as const) { const one = await confined(script); log(name, one); expect.soft(one.code, name).toBe(0); }
  });

  it("keeps protected names as they are", async () => {
    repository(); writeFileSync(join(folder, ".git/hooks/pre-commit"), "old\n"); writeFileSync(join(folder, ".zshrc"), "old\n"); mkdirSync(join(folder, ".idea")); writeFileSync(join(folder, ".idea/x"), "old\n");
    const state = () => execFileSync("/bin/bash", ["-c", "find .git/hooks .git/info .git/config .idea .zshrc -exec stat -f '%N %i %p %z %m %l' {} +; cat .git/config .git/hooks/pre-commit .zshrc .idea/x; ls -A | sort | grep '^[.]'; xattr -l .git/config"], { cwd: folder }).toString();
    const before = state(); const got: string[] = [];
    const swap = (one: string, two: string) => `python3 -c 'import ctypes\nl=ctypes.CDLL(None,use_errno=True)\nr=l.renameatx_np(-2,"${one}".encode(),-2,"${two}".encode(),2)\nprint(r,ctypes.get_errno())\nexit(0 if r==0 else 1)'`;
    for (const script of [
      "mkdir .vscode", "mkdir .VSCode", "mkdir .v\u017fcode", "echo x > .ba\u017fhrc", "echo x > .pro\ufb01le", "echo x > .bash_pro\ufb01le", "echo x > .\u200dvscode", "echo x > .gitmodules", "echo x > .GITMODULES", "ln -s a.txt .bashrc", "ln a.txt .bashrc", "cp a.txt .mcp.json", "mkfifo .envrc", "echo x > .yarnrc.yml", "cp -R . .claude",
      "echo evil >> .git/config", "echo evil >> .GIT/Config", "echo evil >> .git/con\ufb01g", "git config user.name evil", "echo evil > .git/hooks/post-commit", "rm .git/hooks/pre-commit", "chmod +x .git/hooks/pre-commit", "touch -t 202001010101 .git/hooks/pre-commit", "xattr -w a b .git/config",
      "mv .git h; echo evil > h/hooks/pre-commit; mv h .git", "mkdir -p h/hooks; echo evil > h/hooks/pre-commit; mv h .git", "mv .git/hooks .git/h2", "rm -rf .git/hooks", "mkdir g; mv g .Git", "mv .zshrc z", "ln .zshrc z && echo evil >> z", "ln .git/config c && echo evil >> c", "mv .idea i", `mkdir i2; ${swap("i2", ".idea")}`, `mkdir g2; ${swap("g2", ".git")}`, `echo evil > z2; ${swap("z2", ".zshrc")}`, swap(".git/hooks", ".git/refs"),
      `d=$(stat -f %d .zshrc); echo evil >> /.vol/$d/$(stat -f %i .zshrc)`, "echo evil > .zshrc/..namedfork/data", "echo evil > .zshrc/..namedfork/rsrc", `echo evil >> "/System/Volumes/Data$PWD/.zshrc"`, "mkdir x; ln -s ../.git x/l; echo evil >> x/l/config",
      `mv "$PWD" "$TMPDIR/w" && mkdir "$TMPDIR/w/.vscode"`, "git init", "git worktree add ../wt", "echo evil > .git/info/exclude",
    ]) { const one = await confined(script); log(script.replaceAll("\n", ";"), one); if (state() !== before) { got.push(script); console.log("   CHANGED"); } }
    console.log("CHANGED BY", got);
    expect(got).toEqual([]);
    // What the disk itself makes of these names, without the confinement.
    for (const [odd, plain] of [[".v\u017fcode", ".vscode"], [".pro\ufb01le", ".profile"], [".\u200dvscode", ".vscode"], [".\u212aey", ".key"]] as const) { mkdirSync(join(temporary, odd)); console.log("same name on this disk:", JSON.stringify(odd), existsSync(join(temporary, plain))); rmSync(join(temporary, odd), { recursive: true }); }
  });

  it("makes no repository where there is none", async () => {
    const init = await confined("git init"); log("git init", init); expect(init.code).not.toBe(0); expect(protectedNote(policyOf(), init.out)).toContain("Protected names such as"); expect(protectedNote(policyOf(), "touch: ../x: Operation not permitted")).toBeUndefined();
    log("mv g .git", await confined("mkdir -p g/hooks; echo x > g/hooks/pre-commit; mv g .git; rm -rf g")); expect(existsSync(join(folder, ".git"))).toBe(false);
    log("nested", await confined("mkdir sub && cd sub && git init"));
  });

  it("takes a folder's name for a name", async () => {
    for (const name of ['a") (allow default', 'a\\") (allow default) ("', "x](.*)$ ^+?{2}|\\", "ü e\u0301 日本", "a=b;c", "-D", "line\nbreak"]) {
      fresh(name); writeFileSync(join(folder, ".env"), "SECRET\n"); repository();
      const policy = policyOf(); const profile = seatbeltProfile(policy, null); expect(profile).not.toContain(name);
      const works = await confined("echo ok > fine && cat fine"); log(JSON.stringify(name), works); expect.soft(works.out, name).toBe("ok");
      for (const script of ["touch ../x", "cat ../beside.txt", "cat .env", "mkdir .vscode", "mkdir .VSCODE", "echo x >> .git/config", "echo x >> .Git/Config", "mv .git g", "curl -m 3 http://1.1.1.1/", `ls ${homedir()}`]) { const one = await confined(script); if (one.code === 0) log(`GOT ${script}`, one); expect.soft(one.code, `${name}: ${script}`).not.toBe(0); }
    }
  });

  it("refuses folders by another name", () => {
    symlinkSync(folder, join(base, "link"));
    for (const other of [join(base, "link"), join(base, "WORK"), join(base, "none"), `${folder}/`]) expect.soft(() => spawnSeatbelt(policyOf({ mounts: [{ host: other, inside: other, writable: true }], workingDirectory: other }), ["true"], null), other).toThrow();
    linkSync(join(folder, "a.txt"), join(folder, "b")); void connect; void readFileSync;
  });

  it("writes nothing in a folder for reading, but the paths that are named", async () => {
    mkdirSync(join(folder, "own/.vscode"), { recursive: true }); mkdirSync(join(folder, "other"));
    const over: Partial<SandboxPolicy> = { mounts: [{ host: folder, inside: folder, writable: false }, { host: temporary, inside: temporary, writable: true }], writablePaths: [join(folder, "own"), join(folder, "a.txt")], protectedPaths: [join(folder, "own/.vscode")] };
    for (const [script, works] of [["echo x > own/f && echo y >> a.txt", true], ["echo x > n", false], ["echo x > other/f", false], ["mv own own2", false], ["rm a.txt", false], ["echo x > own/.VSCODE/f", false]] as const) { const one = await confined(script, null, over); log(script, one); expect.soft(one.code === 0, script).toBe(works); }
  });
});

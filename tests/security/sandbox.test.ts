import { execFileSync } from "node:child_process";
import { existsSync, linkSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { beforeAll, describe, expect, it } from "vitest";
import { WebSocket } from "ws";
import { devicesOf } from "../../packages/core/src/devices/devices.ts";
import { Doors } from "../../packages/core/src/workspace/door.ts";
import { sandboxSource } from "../../packages/core/src/workspace/engines/sandbox.ts";
import { Holder } from "../../packages/holder/src/holder.ts";
import { type HolderCall, readJoinText } from "../../packages/protocol/src/holder.ts";
import { makeIdentity } from "../../packages/protocol/src/holder-channel.ts";
import { TestClient } from "../fixtures/client.ts";
import { startTestServer } from "../fixtures/server.ts";
import { checkSandbox, endSandboxed, runSandboxed, type SandboxPolicy, spawnSandboxed } from "../../packages/sandbox/src/index.ts";

let root: string;
let mine: string;
let theirs: string;
let policy: SandboxPolicy;
const run = (script: string, over: Partial<SandboxPolicy> = {}, timeoutMs = 15_000) =>
  runSandboxed({ ...policy, ...over }, ["/bin/bash", "-c", script], { timeoutMs });

beforeAll(async () => {
  expect(await checkSandbox()).toEqual({ available: true });
  root = mkdtempSync("/data/sandbox-test-");
  mine = join(root, "users/a/ws");
  theirs = join(root, "users/b/ws");
  for (const path of [join(mine, ".git/hooks"), theirs]) mkdirSync(path, { recursive: true });
  writeFileSync(join(theirs, "secret.txt"), "their secret");
  writeFileSync(join(root, "server.key"), "server key");
  writeFileSync(join(mine, ".git/config"), "original");
  policy = { mounts: [{ host: mine, inside: "/workspace", writable: true }], protectedPaths: ["/workspace/.git/config", "/workspace/.git/hooks"], workingDirectory: "/workspace", home: "/workspace" };
});

describe("command sandbox", () => {
  it("writes inside its root and nowhere else", async () => {
    expect((await run("echo hi > ok.txt && cat ok.txt")).output.trim()).toBe("hi");
    expect(readFileSync(join(mine, "ok.txt"), "utf8")).toBe("hi\n");
    for (const path of ["/usr/x", "/etc/x", "/x", "/app/x", "/data/x", "/opt/x", `${mine}/x`]) {
      expect((await run(`echo no > ${path}`)).exitCode, path).not.toBe(0);
      expect(existsSync(path)).toBe(false);
    }
  });
  it("cannot see other users, the server's files or its secrets", async () => {
    symlinkSync(join(theirs, "secret.txt"), join(mine, "link"));
    for (const path of [join(theirs, "secret.txt"), join(root, "server.key"), "/workspace/link", mine, "/app/package.json", "/etc/passwd", "/run/newharness"]) {
      expect((await run(`cat ${path} || ls ${path}/`)).exitCode, path).not.toBe(0);
    }
    expect((await run("env")).output).not.toMatch(/NODE_ENV|NH_/);
  });
  it("cannot change protected paths, even by renaming around them", async () => {
    await run("echo bad > .git/config; echo bad > .git/hooks/pre-commit; rm -rf .git/hooks; mv .git/config .git/c2; mv .git gone; ln -sf /tmp/x .git/config");
    expect(readFileSync(join(mine, ".git/config"), "utf8")).toBe("original");
    expect(existsSync(join(mine, ".git/hooks/pre-commit"))).toBe(false);
  });
  it("does not mount what a planted link points at", async () => {
    const other = join(root, "users/a/ws2");
    mkdirSync(join(other, ".git"), { recursive: true });
    symlinkSync(join(root, "server.key"), join(other, ".git/config"));
    symlinkSync(join(root, "users/b"), join(other, "nested"));
    const result = await run("cat .git/config; cat nested/ws/secret.txt; ls -la", {
      mounts: [{ host: other, inside: "/workspace", writable: true }], protectedPaths: ["/workspace/.git/config", "/workspace/nested/ws"],
    });
    expect(result.output).toContain("No such file");
    expect(result.output).not.toMatch(/server key|their secret/);
  });
  it("has no network, no abstract sockets and no route to the server's processes", async () => {
    for (const command of ["curl -sm3 https://1.1.1.1", "curl -sm3 http://127.0.0.1:8080/health", "curl -sm3 http://169.254.169.254", "getent hosts example.com"]) {
      expect((await run(command)).exitCode, command).not.toBe(0);
    }
    expect((await run("kill -9 -1; ls /proc | wc -l")).output).not.toMatch(/^[1-9]/);
  });
  it("ends with all that runs in it, also when it has only just begun", async () => {
    // Its output is open for as long as anything in it runs. A step is short, because bubblewrap is ready within some milliseconds.
    for (let step = 0; step < 120; step++) {
      const child = spawnSandboxed(policy, ["/bin/bash", "-c", "sleep 60 & sleep 60"]);
      for (const stream of [child.stdout, child.stderr]) stream?.resume();
      const over = new Promise<boolean>((done) => { child.once("close", () => done(true)); });
      for (const until = performance.now() + (step % 60) / 4; performance.now() < until;) await new Promise<void>((done) => { setImmediate(done); });
      endSandboxed(child);
      expect(await Promise.race([over, new Promise<boolean>((done) => { setTimeout(() => done(false), 5000); })]), `ended ${(step % 60) / 4} ms after its start`).toBe(true);
    }
  }, 60_000);
  it("cannot regain privileges or make namespaces", async () => {
    expect((await run("unshare -Ur true")).exitCode).not.toBe(0);
    expect((await run("mount -t tmpfs x /tmp")).exitCode).not.toBe(0);
    expect((await run("su -c id; sudo id")).exitCode).not.toBe(0);
  });
  it("kills everything it started when it times out", async () => {
    const started = Date.now();
    const result = await run("(sleep 2; echo late > late.txt) & sleep 60", {}, 700);
    expect(result.timedOut).toBe(true);
    expect(Date.now() - started).toBeLessThan(3000);
    await new Promise((r) => setTimeout(r, 2200));
    expect(existsSync(join(mine, "late.txt"))).toBe(false);
  });
  it("cannot make a hard link to a file outside its root", async () => {
    expect((await run(`ln ${join(theirs, "secret.txt")} stolen`)).exitCode).not.toBe(0);
    linkSync(join(mine, "ok.txt"), join(mine, "own-link"));
    expect((await run("cat own-link")).output.trim()).toBe("hi");
  });
  it("runs the tools skills assume", async () => {
    const result = await run(
      `python3 -c 'import docx, openpyxl, pptx, pypdf, reportlab, subprocess; print(subprocess.check_output(["echo","py"]).decode())' && node -e 'console.log(require("child_process").execSync("echo node")+"")' && git init -q r && git --version && uv --version && rg --version | head -1`,
    );
    expect(result.exitCode, result.output).toBe(0);
  });
});

it("while a command runs in the background, a person cannot change what is protected from it, and can afterwards", async () => {
  const server = await startTestServer();
  try {
    const ada = await server.administrator();
    const { spaces, workspaces, workspaceManager } = server.core.services;
    const space = spaces.get((await ada.call("server.info", {})).user.id);
    const { id: workspaceId } = await ada.call("workspaces.create", { name: "w", kind: "scratch" });
    const { id } = await ada.call("conversations.create", { kind: "agent", workspaceId });
    const file = join(workspaceManager.folder(space, workspaceId), ".envrc");
    const text = () => readFileSync(file, "utf8");
    writeFileSync(file, "old");
    const mine = workspaceManager.filesFor(space, workspaceId, "person");
    const commands = workspaces.for(space, space.conversation(id));
    expect(workspaces.commandRuns(workspaceId)).toBe(false);
    const { handle } = await commands.runInBackground("sleep 0.5; echo no > .envrc; mv .envrc gone; rm -f .envrc; echo tried > tried; sleep 5");
    expect(workspaces.commandRuns(workspaceId)).toBe(true);
    const refused = { message: "A command is still running here. Stop it first." };
    await expect(mine.writeBytes(".envrc", Buffer.from("new"))).rejects.toMatchObject(refused);
    await expect(mine.remove(".envrc")).rejects.toMatchObject(refused);
    // Everything else stays open to the person.
    await mine.writeBytes("a.txt", Buffer.from("a"));
    await expect.poll(() => existsSync(join(file, "../tried")), { timeout: 4000 }).toBe(true);
    expect(text()).toBe("old");
    await commands.stopBackground(handle);
    expect(workspaces.commandRuns(workspaceId)).toBe(false);
    await mine.writeBytes(".envrc", Buffer.from("new"));
    expect(text()).toBe("new");
    // One in the foreground counts too.
    const slow = commands.run("sleep 1", { signal: AbortSignal.timeout(20_000) });
    await expect.poll(() => workspaces.commandRuns(workspaceId)).toBe(true);
    await expect(mine.remove(".envrc")).rejects.toMatchObject(refused);
    await slow;
    await mine.remove(".envrc");
    expect(existsSync(file)).toBe(false);
    ada.close();
  } finally { await server.stop(); }
}, 40_000);

/** Speaks with `terminal.py` inside the sandbox, as the core does. */
function onScreen(command: string[], columns = 80, rows = 24) {
  const temporary = mkdtempSync(join(root, "tmp-"));
  const child = spawnSandboxed({ ...policy, mounts: [...policy.mounts, { host: temporary, inside: "/tmp", writable: true }], home: "/tmp", environment: { TERM: "xterm-256color" } }, ["/usr/bin/python3", "-I", "/usr/local/lib/newharness/terminal.py", String(columns), String(rows), "--", ...command], "pipe");
  let received: Buffer = Buffer.alloc(0);
  const seen = { text: "", busy: [] as string[], code: undefined as number | undefined, over: false };
  child.stdin?.on("error", () => undefined);
  child.stdout?.on("data", (chunk: Buffer) => {
    received = Buffer.concat([received, chunk]);
    while (received.length >= 5 && received.length >= 5 + received.readUInt32BE(1)) {
      const end = 5 + received.readUInt32BE(1);
      const [kind, content] = [String.fromCharCode(received[0] as number), received.subarray(5, end)];
      if (kind === "d") seen.text += content.toString("utf8");
      if (kind === "b") seen.busy.push(content.toString());
      if (kind === "x") seen.code = content.readInt32BE(0);
      received = received.subarray(end);
    }
  });
  const closed = new Promise<void>((resolve) => { child.once("close", () => { seen.over = true; resolve(); }); });
  const send = (kind: string, content: Buffer) => { const head = Buffer.alloc(5); head.write(kind); head.writeUInt32BE(content.length, 1); child.stdin?.write(Buffer.concat([head, content])); };
  return {
    seen, closed, child,
    type: (text: string) => send("d", Buffer.from(text)),
    size: (width: number, height: number) => { const size = Buffer.alloc(4); size.writeUInt16BE(width, 0); size.writeUInt16BE(height, 2); send("r", size); },
    sendFrame: send,
    says: (what: RegExp, timeout = 8000) => expect.poll(() => seen.text, { timeout }).toMatch(what),
  };
}
const shell = ["/bin/bash", "--noprofile", "--rcfile", "/usr/local/lib/newharness/terminal.rc", "-i"];

describe("a terminal in the sandbox", () => {
  it("has a size that changes, a program in front that can be stopped, and jobs", async () => {
    writeFileSync(join(mine, ".bashrc"), "echo planted");
    const screen = onScreen(shell);
    await screen.says(/\$ $/);
    screen.size(120, 40);
    screen.type("stty size; echo $TERM; tput colors\r");
    await screen.says(/40 120\r\nxterm-256color\r\n256\r\n/);
    screen.type("sleep 100\r");
    await expect.poll(() => screen.seen.busy).toEqual(["1"]);
    screen.type("\u0003");
    screen.type("echo ba''ck\r");
    await screen.says(/\^C[^]*\rback\r\n/, 2000);
    await expect.poll(() => screen.seen.busy).toEqual(["1", "0"]);
    screen.type("sleep 100 &\r");
    screen.type("jobs\r");
    await screen.says(/\[1\]\+\s+Running\s+sleep 100/);
    screen.type("fg\r");
    await expect.poll(() => screen.seen.busy).toEqual(["1", "0", "1"]);
    screen.type("\u0003");
    screen.type("exit 7\r");
    await screen.closed;
    expect(screen.seen.code).toBe(7);
    expect(screen.seen.text).not.toContain("planted");
  });
  it("ends at a frame that is none, and leaves nothing behind when it is killed", async () => {
    const wrong = onScreen(shell);
    await wrong.says(/\$ $/);
    wrong.sendFrame("d", Buffer.alloc(2 * 1024 * 1024));
    await wrong.closed;
    expect(wrong.seen.code).toBeUndefined();
    const killed = onScreen(shell);
    await killed.says(/\$ $/);
    killed.type("(sleep 2; echo late > late-terminal.txt) & echo star''ted\r");
    await killed.says(/started/);
    killed.child.kill("SIGKILL");
    await killed.closed;
    await new Promise((r) => setTimeout(r, 2500));
    expect(existsSync(join(mine, "late-terminal.txt"))).toBe(false);
  });
});

it("a terminal that is open protects what a command would, and leaves only what others brought", async () => {
  const server = await startTestServer();
  try {
    const ada = await server.administrator();
    const { spaces, workspaceManager } = server.core.services;
    const space = spaces.get((await ada.call("server.info", {})).user.id);
    const { id: workspaceId } = await ada.call("workspaces.create", { name: "w", kind: "scratch" });
    const folder = workspaceManager.folder(space, workspaceId);
    const git = (...args: string[]) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@localhost", "-C", folder, ...args]);
    git("init", "-q", "-b", "main");
    writeFileSync(join(folder, "a.txt"), "a");
    git("add", "."); git("commit", "-qm", "one"); git("switch", "-qc", "other");
    writeFileSync(join(folder, ".envrc"), "brought");
    git("add", "."); git("commit", "-qm", "two"); git("switch", "-q", "main");

    const { id } = await ada.call("terminals.open", { workspaceId, cols: 80, rows: 24 });
    const { text, seq } = await ada.call("terminals.attach", { id });
    const shown = () => text + ada.events.flatMap((event) => (event.type === "terminal.output" && event.id === id && event.seq > seq ? [event.text] : [])).join("");
    const type = (line: string) => ada.call("terminals.input", { id, text: `${line}\r` });
    await type("echo $TERM; pwd");
    await expect.poll(shown, { timeout: 8000 }).toMatch(/xterm-256color\r\n\/workspace\r\n/);
    // Also where only the shell waits.
    await expect(ada.call("workspaces.saveFile", { id: workspaceId, path: ".npmrc", text: "x", base: null })).rejects.toThrow("A command is still running here. Stop it first.");
    await type("sleep 100");
    await expect.poll(async () => (await ada.call("terminals.list", { workspaceId }))[0]?.busy, { timeout: 8000 }).toBe(true);
    await expect(ada.call("workspaces.switchBranch", { id: workspaceId, branch: "other" })).rejects.toThrow("A command is still running in a terminal of this workspace. Stop it first.");
    await ada.call("terminals.input", { id, text: "\u0003" });
    await expect.poll(async () => (await ada.call("terminals.list", { workspaceId }))[0]?.busy, { timeout: 8000 }).toBe(false);
    await ada.call("workspaces.switchBranch", { id: workspaceId, branch: "other" });
    await type("echo '{}' > .mcp.json; mkdir .vscode; echo x > .vscode/tasks.json; echo ma''de");
    await expect.poll(shown, { timeout: 8000 }).toMatch(/made\r\n/);
    expect(existsSync(join(folder, ".mcp.json"))).toBe(true);
    await type("exit 3");
    await expect.poll(async () => (await ada.call("terminals.list", { workspaceId }))[0], { timeout: 8000 }).toMatchObject({ state: "ended", exitCode: 3, endedWhy: "" });
    expect(shown()).toContain("[Removed because it is protected: .mcp.json, .vscode]");
    for (const name of [".mcp.json", ".vscode"]) expect(existsSync(join(folder, name)), name).toBe(false);
    expect(readFileSync(join(folder, ".envrc"), "utf8")).toBe("brought");
    await ada.call("workspaces.saveFile", { id: workspaceId, path: ".npmrc", text: "x", base: null });

    // A folder where commands only read.
    const rootFor = workspaceManager.rootFor.bind(workspaceManager);
    workspaceManager.rootFor = (whose, which) => ({ ...rootFor(whose, which), commands: "read" });
    const second = await ada.call("terminals.open", { workspaceId, cols: 80, rows: 24 });
    const first = await ada.call("terminals.attach", { id: second.id });
    expect(first.text).toMatch(/^This folder can only be read here\.\r\n/);
    await ada.call("terminals.input", { id: second.id, text: "echo x > b.txt; echo tri''ed\r" });
    await expect.poll(() => ada.events.flatMap((event) => (event.type === "terminal.output" && event.id === second.id ? [event.text] : [])).join(""), { timeout: 8000 }).toMatch(/Read-only file system[^]*tried/);
    expect(existsSync(join(folder, "b.txt"))).toBe(false);
    await ada.call("workspaces.delete", { id: workspaceId });
    expect(ada.events.findLast((event) => event.type === "terminal.changed")).toMatchObject({ terminal: { id: second.id, state: "ended", endedWhy: "The workspace was deleted." } });
    ada.close();
  } finally { await server.stop(); }
}, 60_000);

it("in a folder that is a person's own, a command changes nothing protected, and what turns up meanwhile is set aside and not deleted", async () => {
  const host = join(root, "own");
  mkdirSync(join(host, ".git"), { recursive: true });
  writeFileSync(join(host, ".npmrc"), "theirs");
  const folder = [{ inside: "/workspace", host, writable: true, person: true as const }];
  const engine = sandboxSource(() => ({ available: true })).open({
    userId: "u", conversationId: null, workspaceId: "w", folder: "/workspace", roots: () => folder, files: null, spillFolder: join(root, "own-spill"), hosts: () => [], refusedHosts: () => [], egressSocket: async () => undefined,
  });
  const { output } = await engine.run("echo no > .npmrc; rm -f .npmrc; echo new > .envrc; mkdir .git/hooks; echo new > .git/hooks/pre-commit; echo ok > a.txt", { signal: new AbortController().signal });
  expect(output).toContain("[Set aside because the name is protected: .envrc is now .envrc.set-aside, .git/hooks is now .git/hooks.set-aside]");
  expect(readdirSync(host).sort()).toEqual([".envrc.set-aside", ".git", ".npmrc", "a.txt"]);
  expect(readdirSync(join(host, ".git"))).toEqual(["hooks.set-aside"]);
  expect(readFileSync(join(host, ".npmrc"), "utf8")).toBe("theirs");
});

it("a door leads to the ports of its own command, and to none of anybody else", async () => {
  const server = await startTestServer();
  try {
    const ada = await server.administrator();
    const { spaces, workspaces } = server.core.services;
    const space = spaces.get((await ada.call("server.info", {})).user.id);
    const conversationIn = async (workspaceId: string) => {
      const { id } = await ada.call("conversations.create", { kind: "agent", workspaceId });
      return { id, workspace: workspaces.for(space, space.conversation(id)) };
    };
    const { id: workspaceId } = await ada.call("workspaces.create", { name: "w", kind: "scratch" });
    const { id: elsewhere } = await ada.call("workspaces.create", { name: "x", kind: "scratch" });
    const [mine, beside, other] = [await conversationIn(workspaceId), await conversationIn(workspaceId), await conversationIn(elsewhere)];
    const say = async (workspace: typeof mine.workspace, command: string) => (await workspace.run(command, { signal: new AbortController().signal })).output.trim();
    /** Asks the server for something on the socket of the sandbox it runs in, and prints the first line of the answer. */
    const asks = (what: string) => `python3 -c 'import socket; s = socket.socket(socket.AF_UNIX); s.settimeout(8); s.connect("/run/door.sock"); s.sendall(b"${what} HTTP/1.1\\r\\nHost: door\\r\\n\\r\\n"); print(s.recv(99).split(b"\\r\\n")[0].decode() or "closed")'`;
    const inBackground = async (workspace: typeof mine.workspace, command: string) => { const { handle, outputPath } = await workspace.runInBackground(command); return { handle, says: () => say(workspace, `cat ${outputPath}`) }; };
    const isThere = "ls /run/door.sock /etc/hosts 2>/dev/null; env | grep -i no_proxy; true";
    const serve = "python3 -u -m http.server 8000 --bind 127.0.0.1";

    // The server has doors. Where they are taken away, nothing leads to a program that listens.
    expect(workspaces.doors).toBeInstanceOf(Doors);
    workspaces.doors = undefined;
    const without = await inBackground(mine.workspace, `${isThere}; echo looked; ${serve}`);
    await expect.poll(without.says, { timeout: 8000 }).toMatch(/^looked\nServing HTTP/);
    expect(await mine.workspace.openPort(without.handle, 8000)).toBeUndefined();
    expect(await say(mine.workspace, `${isThere}; curl -sm2 http://127.0.0.1:8000/ || echo none`)).toBe("none");
    await mine.workspace.stopBackground(without.handle);
    expect(ada.events.some((event) => event.type === "preview.port")).toBe(false);

    const doors = new Doors(join(root, "doors"));
    workspaces.doors = doors;
    writeFileSync(join(space.conversationFolder(mine.id), "tmp/page.txt"), "the page");
    // It is no other command's business that this one has no port yet.
    expect(await say(mine.workspace, isThere)).toBe("");
    const page = await inBackground(mine.workspace, `cd /tmp; ${serve}`);
    await expect.poll(() => ada.events.filter((event) => event.type === "preview.port"), { timeout: 15_000 }).toMatchObject([{ workspaceId, conversationId: mine.id, handle: page.handle, port: 8000 }]);
    const get = async (handle: string) => {
      const socket = await mine.workspace.openPort(handle, 8000);
      if (!socket) return undefined;
      let text = "";
      socket.on("data", (chunk: Buffer) => { text += chunk.toString(); });
      socket.resume();
      socket.write("GET /page.txt HTTP/1.0\r\n\r\n");
      // Each side ends for itself, as with any connection.
      await new Promise((resolve) => socket.once("end", () => socket.end()).once("close", resolve));
      return text;
    };
    for (const answer of await Promise.all(Array.from({ length: 12 }, () => get(page.handle)))) expect(answer).toMatch(/200 OK[^]*the page$/);
    // The next command of the same conversation, by name and past the way out.
    expect(await say(mine.workspace, "curl -sSm5 http://localhost:8000/page.txt; echo; getent hosts localhost | wc -l")).toMatch(/^the page\n[1-9]/);
    // One that may use no network does not get it.
    expect((await mine.workspace.run(`${isThere}; curl -sm2 http://127.0.0.1:8000/ || echo none`, { signal: new AbortController().signal, network: false })).output.trim()).toBe("none");

    // Nothing answers there, or it is no port that may be asked for.
    const began = Date.now();
    for (const port of [8001, 22, 3128, 70_000]) expect(await mine.workspace.openPort(page.handle, port), String(port)).toBeUndefined();
    expect(Date.now() - began).toBeLessThan(5500);

    // Its own socket gives it only what was shared before it began, and cannot be replaced.
    for (const port of [8001, 3128, 5432, 8080]) expect(await say(mine.workspace, asks(`CONNECT port:${port}`)), String(port)).toBe("HTTP/1.1 403 Forbidden");
    expect(await say(mine.workspace, asks("CONNECT port:8000"))).toBe("HTTP/1.1 200 OK");
    for (const what of ["CONNECT port:22", "GET /", "CONNECT 127.0.0.1:8000", "CONNECT /data/x.sock", "CONNECT port:08000", "CONNECT port:8000/../x"]) expect(await say(mine.workspace, asks(what)), what).toMatch(/^(closed|HTTP\/1\.1 403 Forbidden)$|ConnectionResetError/);
    expect(await say(mine.workspace, "(rm -f /run/door.sock || mv /run/door.sock /run/x || ln -sf /tmp/x /run/door.sock || echo x > /etc/hosts) 2>/dev/null || echo refused; ls /run")).toMatch(/^refused\n(egress\.sock\n)?door\.sock$|^refused\ndoor\.sock(\negress\.sock)?$/);

    // Another conversation of the same person, in the same workspace and in another one: no name, no port, and its own door refuses.
    for (const each of [beside, other]) {
      expect(await say(each.workspace, `${isThere}; curl -sm2 http://127.0.0.1:8000/ || echo none`)).toBe("none");
      const asking = await inBackground(each.workspace, `${asks("CONNECT port:8000")}; curl -sm2 http://127.0.0.1:8000/ || echo none; ls ${root} /data 2>/dev/null; echo done; sleep 60`);
      await expect.poll(asking.says, { timeout: 15_000 }).toBe("HTTP/1.1 403 Forbidden\nnone\ndone");
      expect(await each.workspace.openPort(page.handle, 8000)).toBeUndefined();
      // Handles are the same everywhere. This one has nothing on the port.
      expect(await each.workspace.openPort(asking.handle, 8000)).toBeUndefined();
    }

    // Many callers fill only their own door.
    const flood = await inBackground(beside.workspace, `python3 -uc '
import socket, time
def count(first):
    all = []
    for _ in range(1000):
        s = socket.socket(socket.AF_UNIX)
        try:
            s.connect("/run/door.sock"); s.sendall(first)
        except OSError: pass
        all.append(s)
    def held():
        n = 0
        for s in all:
            s.setblocking(False)
            try: n += s.recv(1) != b""
            except BlockingIOError: n += 1
            except OSError: pass
        return n
    time.sleep(1); now = held(); time.sleep(6); later = held()
    for s in all: s.close()
    return now, later
print("silent", *count(b"")); print("waiting", *count(b"CONNECT idle:0 HTTP/1.1\\r\\nHost: door\\r\\n\\r\\n")); time.sleep(60)'`);
    await new Promise((resolve) => setTimeout(resolve, 1500));
    expect(await get(page.handle)).toMatch(/the page$/);
    await expect.poll(flood.says, { timeout: 30_000 }).toMatch(/waiting \d+ \d+/);
    const [silent, silentLater, waiting, waitingLater] = [...(await flood.says()).matchAll(/ (\d+)/g)].map(([, n]) => Number(n)) as [number, number, number, number];
    expect(silent).toBeGreaterThan(0);
    expect(silent).toBeLessThanOrEqual(80);
    expect(silentLater).toBe(0);
    expect(waiting).toBeLessThanOrEqual(8);
    expect(waitingLater).toBeLessThanOrEqual(8);
    expect(await get(page.handle)).toMatch(/the page$/);

    // With the command its door goes, and what led to it.
    await mine.workspace.stopBackground(page.handle);
    expect(await mine.workspace.openPort(page.handle, 8000)).toBeUndefined();
    expect(await say(mine.workspace, isThere)).toBe("");
    for (const { workspace } of [beside, other]) for (const { handle } of workspace.background()) await workspace.stopBackground(handle);
    expect(readdirSync(join(root, "doors"))).toEqual([]);
    ada.close();
  } finally { await server.stop(); }
}, 180_000);

it("a person sees what their own program answers on a port, and nobody else does", async () => {
  const server = await startTestServer();
  try {
    const ada = await server.administrator();
    const { code } = await ada.confirmed("users.invite", { role: "member" });
    const bob = new TestClient(server.port);
    await bob.signIn("invitation", { code, username: "bob", password: bob.password });
    await bob.connect();
    const { spaces, workspaces } = server.core.services;
    expect(workspaces.doors).toBeInstanceOf(Doors);
    const at = async (client: TestClient) => {
      const space = spaces.get((await client.call("server.info", {})).user.id);
      const { id: workspaceId } = await client.call("workspaces.create", { name: "w", kind: "scratch" });
      const conversation = async () => { const { id } = await client.call("conversations.create", { kind: "agent", workspaceId }); return { id, workspace: workspaces.for(space, space.conversation(id)) }; };
      return { workspaceId, mine: await conversation(), beside: await conversation() };
    };
    const [adas, bobs] = [await at(ada), await at(bob)];
    // It says what it was asked, and sets what no browser may get.
    const { handle } = await adas.mine.workspace.runInBackground(`python3 -uc '
import http.server
class Says(http.server.BaseHTTPRequestHandler):
    def do_GET(self):
        self.send_response(200)
        for name, value in [("Content-Type", "text/plain"), ("Set-Cookie", "nh_session=stolen; Path=/"), ("Content-Security-Policy", "default-src *"), ("Access-Control-Allow-Credentials", "true"), ("Refresh", "0; url=http://example.com/"), ("Clear-Site-Data", "*")]: self.send_header(name, value)
        self.end_headers(); self.wfile.write(("zanzibar\\n" + self.requestline + "\\n" + str(self.headers)).encode())
print("it runs")
http.server.ThreadingHTTPServer(("127.0.0.1", 8000), Says).serve_forever()'`);
    const program = { conversationId: adas.mine.id, handle, port: 8000 };
    const ready = async (client: TestClient, params: { workspaceId: string; conversationId?: string; handle: string; port: number }) => {
      const preview = await client.call("previews.open", params);
      await expect.poll(async () => (await client.call("previews.renew", { id: preview.id })).state, { timeout: 15_000 }).toBe("ready");
      return { ...preview, path: new URL(preview.address).pathname };
    };
    const shown = await ready(ada, { workspaceId: adas.workspaceId, ...program });
    const secret = ada.cookie.split("=")[1] as string;
    const get = (path: string) => ada.http("GET", path, undefined, { authorization: "Bearer hidden", "x-forwarded-for": "10.1.2.3", "x-nh-client": "10.1.2.3", referer: `http://localhost${path}` });
    await get(shown.path);
    const answer = await get(`${shown.path}a/b?c=d`);
    expect(answer).toMatchObject({ status: 200, body: expect.stringMatching(/^zanzibar\nGET \/a\/b\?c=d /) });
    expect(answer.body).toMatch(/^host: localhost:8000$/im);
    expect(answer.body).toMatch(/^origin: http:\/\/localhost:8000$/im);
    // Its own cookie comes back to it, and nothing of the person's goes with it.
    expect(answer.body).toMatch(/^cookie: nh_session=stolen$/im);
    for (const hidden of [secret, "hidden", "10.1.2.3", "127.0.0.1", shown.path.split("/")[2] as string]) expect(answer.body).not.toContain(hidden);
    expect(answer.headers["content-security-policy"]).toMatch(/^sandbox allow-scripts allow-forms; default-src 'none'|^sandbox allow-forms; default-src 'none'/);
    for (const name of ["set-cookie", "refresh", "clear-site-data", "access-control-allow-credentials"]) expect(answer.headers[name], name).toBeUndefined();
    // A port of the same number in the server's own network is another one: what answers there is not asked.
    for (const port of [server.port, 5432]) expect(await get(`${shown.path}~${port}/`)).toMatchObject({ status: 502, body: `Nothing answers on port ${port} yet.\n` });

    // The second person, with everything there is to know but the address.
    const { id: terminal } = await ada.call("terminals.open", { workspaceId: adas.workspaceId, cols: 80, rows: 24 });
    const own = await bobs.mine.workspace.runInBackground("sleep 100");
    expect(own.handle).toBe(handle);
    for (const params of [
      { workspaceId: adas.workspaceId, ...program }, { workspaceId: bobs.workspaceId, ...program }, { workspaceId: adas.workspaceId, ...program, conversationId: bobs.mine.id }, { workspaceId: bobs.workspaceId, ...program, conversationId: bobs.beside.id },
      { workspaceId: bobs.workspaceId, handle, port: 8000 }, { workspaceId: adas.workspaceId, handle: terminal, port: 8000 }, { workspaceId: bobs.workspaceId, handle: terminal, port: 8000 },
    ]) await expect(bob.call("previews.open", params), JSON.stringify(params)).rejects.toMatchObject({ code: "not-found" });
    for (const method of ["previews.renew", "previews.close"] as const) await expect(bob.call(method, { id: shown.id })).rejects.toMatchObject({ code: "not-found" });
    expect(await bob.call("previews.list", { workspaceId: bobs.workspaceId })).toEqual([]);
    // The same handle and port of their own lead to their own program, where nothing answers.
    const empty = await bob.call("previews.open", { workspaceId: bobs.workspaceId, conversationId: bobs.mine.id, handle, port: 8000 });
    expect(empty).toMatchObject({ state: "waiting", why: "Nothing answers on port 8000 yet." });
    expect(await bob.http("GET", new URL(empty.address).pathname)).toMatchObject({ status: 502, body: "Nothing answers on port 8000 yet.\n" });
    // Nor does another conversation of the same person have it.
    await expect(ada.call("previews.open", { workspaceId: adas.workspaceId, ...program, conversationId: adas.beside.id })).rejects.toMatchObject({ code: "not-found" });

    // What a person starts in a terminal is theirs to see. No command of the assistant reaches it.
    await ada.call("terminals.input", { id: terminal, text: "cd /tmp && echo from the terminal > page.txt && python3 -u -m http.server 8123 --bind 127.0.0.1\r" });
    await expect.poll(() => ada.events.filter((event) => event.type === "preview.port" && event.port === 8123), { timeout: 15_000 }).toEqual([{ type: "preview.port", workspaceId: adas.workspaceId, conversationId: null, handle: terminal, port: 8123 }]);
    const typed = await ready(ada, { workspaceId: adas.workspaceId, handle: terminal, port: 8123 });
    expect(await ada.http("GET", `${typed.path}page.txt`)).toMatchObject({ status: 200, body: "from the terminal\n" });
    const tried = await adas.mine.workspace.run("curl -sm2 http://127.0.0.1:8123/page.txt || echo none", { signal: new AbortController().signal });
    expect(tried.output.trim()).toBe("none");

    // Each ends with its program, and says what was printed last.
    const over = (id: string) => ada.events.flatMap((event) => (event.type === "preview.changed" && event.preview.id === id && event.preview.state === "ended" ? [event.preview] : []));
    await ada.call("terminals.close", { id: terminal });
    await adas.mine.workspace.stopBackground(handle);
    await expect.poll(() => [over(typed.id), over(shown.id)], { timeout: 5000 }).toMatchObject([[{ why: "The program has stopped." }], [{ why: "The program has stopped.", lastLines: expect.stringMatching(/^it runs/), address: "" }]]);
    expect(over(typed.id)[0]?.lastLines).toContain("GET /page.txt");
    for (const { path } of [shown, typed]) expect((await ada.http("GET", path)).status).toBe(404);
    expect(JSON.stringify(bob.events)).not.toMatch(new RegExp(`${adas.workspaceId}|${terminal}|${shown.id}|8123`));
    ada.close(); bob.close();
  } finally { await server.stop(); }
}, 120_000);

it("on a runner that everyone here may use, a program and a terminal answer only the person they belong to", async () => {
  const server = await startTestServer();
  let holder: Holder | undefined;
  try {
    const ada = await server.administrator();
    const { code: invitation } = await ada.confirmed("users.invite", { role: "member" });
    const bob = new TestClient(server.port);
    await bob.signIn("invitation", { code: invitation, username: "bob", password: bob.password });
    await bob.connect();
    const { spaces, workspaces } = server.core.services;

    // The runner's own part, with the sandbox and the doors of this machine, over the server's real port.
    const { text } = await ada.confirmed("devices.pair", { kind: "runner" });
    const { code, key } = readJoinText(text) as NonNullable<ReturnType<typeof readJoinText>>;
    const wire = async () => {
      const socket = new WebSocket(`ws://127.0.0.1:${server.port}/api/holder`, { headers: { host: `localhost:${server.port}` } });
      const came: (string | Uint8Array)[] = [];
      let [wake, isOver] = [() => {}, false];
      socket.on("message", (bytes: Buffer, isBinary) => { came.push(isBinary ? bytes : String(bytes)); wake(); });
      socket.on("close", () => { isOver = true; wake(); });
      await new Promise((resolve, reject) => { socket.once("open", resolve); socket.once("error", reject); });
      const next = async () => { for (;;) { const frame = came.shift(); if (frame !== undefined) return frame; if (isOver) throw new Error("closed"); await new Promise<void>((resolve) => { wake = resolve; }); } };
      return { send: (frame: string | Uint8Array) => socket.send(frame), next, close: () => socket.terminate() };
    };
    const place = mkdtempSync(join(root, "runner-"));
    const joined = Promise.withResolvers<string>();
    // A folder of the computer itself, with the mode that asks least.
    const held = { id: "own-folder", name: "Linked", paused: false, mode: "auto-run" as const, trusted: true, answersFromWeb: true, undo: false, commands: { engine: "sandbox" as const, reason: "", background: true, network: true }, git: null, place: "", move: "", instructionFiles: [] };
    holder = new Holder({
      wire, kind: "runner", identity: makeIdentity(), server: { key, address: "the server" }, joining: { code, name: "desk", joined: ({ deviceId }) => joined.resolve(deviceId) }, folders: () => [{ held, host: mine }],
      engine: sandboxSource(() => ({ available: true })), doors: new Doors(join(place, "doors")), dataDir: join(place, "data"), abilities: ["commands"], platform: "test", appVersion: "1",
    });
    void holder.run();
    const deviceId = await joined.promise;
    await ada.confirmed("devices.update", { id: deviceId, shared: true });
    await expect.poll(async () => (await bob.call("devices.list", {}))[0]?.online, { timeout: 10_000 }).toBe(true);

    const at = async (client: TestClient) => {
      const { id: userId } = (await client.call("server.info", {})).user;
      const { id: workspaceId } = await client.call("workspaces.create", { name: "w", kind: "scratch" });
      await client.confirmed("workspaces.update", { id: workspaceId, commandsOn: deviceId });
      const conversation = async () => { const { id } = await client.call("conversations.create", { kind: "agent", workspaceId }); return { id, workspace: workspaces.for(spaces.get(userId), spaces.get(userId).conversation(id)) }; };
      return { userId, workspaceId, mine: await conversation(), beside: await conversation() };
    };
    const [adas, bobs] = [await at(ada), await at(bob)];
    const ready = async (params: { workspaceId: string; conversationId?: string; handle: string; port: number }) => {
      const preview = await ada.call("previews.open", params);
      await expect.poll(async () => (await ada.call("previews.renew", { id: preview.id })).state, { timeout: 20_000 }).toBe("ready");
      return { ...preview, path: new URL(preview.address).pathname };
    };
    const portsOf = (port: number) => ada.events.filter((event) => event.type === "preview.port" && event.port === port);

    // A command of the assistant, and what a person started in a terminal. Both run there, and the page has the headers of any preview.
    const { handle } = await adas.mine.workspace.runInBackground("echo from the command > page.txt; exec python3 -u -m http.server 8000 --bind 127.0.0.1");
    const command = await ready({ workspaceId: adas.workspaceId, conversationId: adas.mine.id, handle, port: 8000 });
    const page = await ada.http("GET", `${command.path}page.txt`);
    expect(page).toMatchObject({ status: 200, body: "from the command\n" });
    expect(page.headers["content-security-policy"]).toMatch(/^sandbox allow-scripts allow-forms; default-src 'none'|^sandbox allow-forms; default-src 'none'/);
    // What is saved here reaches a program that runs there, without another command.
    await ada.call("workspaces.saveFile", { id: adas.workspaceId, path: "later.txt", text: "saved here\n", base: null });
    await expect.poll(async () => (await ada.http("GET", `${command.path}later.txt`)).body, { timeout: 10_000 }).toBe("saved here\n");
    await expect.poll(() => portsOf(8000), { timeout: 20_000 }).toEqual([{ type: "preview.port", workspaceId: adas.workspaceId, conversationId: adas.mine.id, handle, port: 8000 }]);
    const { id: terminal } = await ada.call("terminals.open", { workspaceId: adas.workspaceId, cols: 80, rows: 24 });
    await ada.call("terminals.input", { id: terminal, text: "cd /tmp && echo from the terminal > page.txt && python3 -u -m http.server 8123 --bind 127.0.0.1\r" });
    await expect.poll(() => portsOf(8123), { timeout: 20_000 }).toEqual([{ type: "preview.port", workspaceId: adas.workspaceId, conversationId: null, handle: terminal, port: 8123 }]);
    expect(await ada.http("GET", `${(await ready({ workspaceId: adas.workspaceId, handle: terminal, port: 8123 })).path}page.txt`)).toMatchObject({ status: 200, body: "from the terminal\n" });
    // Another command of that conversation reaches the port of the first, and no other conversation does. Nobody reaches the terminal's.
    const asks = async ({ workspace }: { workspace: typeof adas.mine.workspace }, port: number) => (await workspace.run(`curl -sm3 http://127.0.0.1:${port}/page.txt || echo none`, { signal: new AbortController().signal })).output.trim();
    expect([await asks(adas.mine, 8000), await asks(adas.beside, 8000), await asks(bobs.mine, 8000), await asks(adas.mine, 8123)]).toEqual(["from the command", "none", "none", "none"]);

    // The second person has everything there is to know. The server refuses them, and so does the runner when it is asked past the server's own lists.
    const { handle: theirs } = await bobs.mine.workspace.runInBackground("sleep 100");
    expect(theirs).toBe(handle);
    const { id: other } = await bob.call("terminals.open", { workspaceId: bobs.workspaceId, cols: 80, rows: 24 });
    for (const workspaceId of [adas.workspaceId, bobs.workspaceId]) {
      for (const params of [{ conversationId: adas.mine.id, handle }, { conversationId: adas.mine.id, handle: terminal }, { handle }, { handle: terminal }]) {
        await expect(bob.call("previews.open", { workspaceId, port: 8000, ...params }), JSON.stringify(params)).rejects.toMatchObject({ code: "not-found" });
      }
    }
    for (const method of ["terminals.input", "terminals.attach", "terminals.close"] as const) await expect(bob.call(method, { id: terminal, text: "x", afterSeq: 0 } as never)).rejects.toMatchObject({ code: "not-found" });
    const background = (userId: string, folder: string) => devicesOf(server.core.services).usable(userId, deviceId)?.call(folder, userId, { do: "background" }, { mode: "auto-run" });
    const [remote, remoteOfBob] = [await background(adas.userId, adas.workspaceId), await background(bobs.userId, bobs.workspaceId)].map((all) => all?.[0]?.handle as string) as [string, string];
    const ask = (userId: string, folder: string, conversationId: string | null, named: string, port: number) => {
      const device = devicesOf(server.core.services).usable(userId, deviceId);
      return device?.call(folder, userId, { do: "port.open", handle: named, port }, { mode: "auto-run", conversationId, onAnswer: async (answer) => { if (answer && "value" in answer) device.streamAt((answer.value as { stream: number }).stream).end("Enough."); return "done"; } });
    };
    // That these two are answered shows that the refusals below mean something.
    await ask(adas.userId, adas.workspaceId, adas.mine.id, remote, 8000);
    await ask(adas.userId, adas.workspaceId, null, terminal, 8123);
    for (const conversationId of [null, adas.mine.id, bobs.mine.id]) for (const named of [remote, remoteOfBob, terminal, other]) for (const port of [8000, 8123]) {
      await expect(ask(bobs.userId, bobs.workspaceId, conversationId, named, port), JSON.stringify([conversationId, named, port])).rejects.toMatchObject({ problem: "not-found" });
      await expect(ask(bobs.userId, adas.workspaceId, conversationId, named, port)).rejects.toMatchObject({ problem: "refused" });
    }
    for (const [conversationId, named] of [[adas.beside.id, remote], [null, remote], [adas.mine.id, terminal], [adas.beside.id, terminal]] as const) await expect(ask(adas.userId, adas.workspaceId, conversationId, named, conversationId === null ? 8000 : 8123)).rejects.toMatchObject({ problem: "not-found" });
    // Something answers on this port of the runner's own machine. It is not reached, and neither is the command's way out or a port below 1024.
    for (const port of [server.port, 3128, 80]) await expect(ask(adas.userId, adas.workspaceId, adas.mine.id, remote, port), String(port)).rejects.toMatchObject({ problem: "not-found" });
    expect(await ada.http("GET", `${command.path}~${server.port}/`)).toMatchObject({ status: 502 });

    // The folder of an MCP server on a runner is no workspace, not even for the person it belongs to.
    await expect(devicesOf(server.core.services).usable(adas.userId, deviceId)?.call("mcp-of-ada", adas.userId, { do: "terminal.open", id: "there", hosts: [], cols: 80, rows: 24 }, { mode: "auto-run", conversationId: null })).rejects.toMatchObject({ problem: "not-found" });
    await expect(ask(adas.userId, "mcp-of-ada", null, terminal, 8123)).rejects.toMatchObject({ problem: "not-found" });

    // Neither has a folder that the computer's own person linked, with a conversation or without one.
    const doorsBefore = readdirSync(join(place, "doors"));
    for (const conversationId of [null, adas.mine.id]) for (const call of [{ do: "terminal.open", id: "there", hosts: [], cols: 80, rows: 24 }, { do: "port.open", handle: remote, port: 8000 }] satisfies HolderCall[]) {
      await expect(devicesOf(server.core.services).usable(adas.userId, deviceId)?.call("own-folder", adas.userId, call, { mode: "auto-run", conversationId }), `${call.do} ${conversationId}`).rejects.toMatchObject({ problem: "refused" });
    }
    expect(readdirSync(join(place, "doors"))).toEqual(doorsBefore);

    // The switch for previews of programs holds there too.
    const { doors } = workspaces;
    workspaces.doors = undefined;
    expect(await adas.mine.workspace.openPort(handle, 8000)).toBeUndefined();
    await expect(ada.call("previews.open", { workspaceId: adas.workspaceId, conversationId: adas.mine.id, handle, port: 8000 })).rejects.toMatchObject({ code: "unavailable" });
    workspaces.doors = doors;

    // The runner's owner closes it to the others: their terminal ends, and the owner's goes on.
    await ada.confirmed("devices.update", { id: deviceId, shared: false });
    await expect.poll(() => bob.events.some((event) => event.type === "terminal.changed" && event.terminal.id === other && event.terminal.state === "ended"), { timeout: 10_000 }).toBe(true);
    expect(await ada.call("terminals.list", { workspaceId: adas.workspaceId })).toMatchObject([{ state: "running" }]);
    await ada.call("terminals.close", { id: terminal });
    await adas.mine.workspace.stopBackground(handle);
    await expect.poll(() => readdirSync(join(place, "doors")), { timeout: 10_000 }).toEqual([]);
    expect(JSON.stringify(bob.events)).not.toMatch(new RegExp(`${adas.workspaceId}|${terminal}|${command.id}|"port":8`));
    ada.close(); bob.close();
  } finally { await holder?.close(); await server.stop(); }
}, 180_000);

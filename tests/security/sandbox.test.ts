import { execFileSync } from "node:child_process";
import { existsSync, linkSync, mkdirSync, mkdtempSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { beforeAll, describe, expect, it } from "vitest";
import { startTestServer } from "../fixtures/server.ts";
import { checkSandbox, runSandboxed, type SandboxPolicy, spawnSandboxed } from "../../packages/sandbox/src/index.ts";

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

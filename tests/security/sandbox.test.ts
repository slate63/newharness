import { existsSync, linkSync, mkdirSync, mkdtempSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { beforeAll, describe, expect, it } from "vitest";
import { startTestServer } from "../fixtures/server.ts";
import { checkSandbox, runSandboxed, type SandboxPolicy } from "../../packages/sandbox/src/index.ts";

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

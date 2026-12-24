import { spawn, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { confinedCommand, withoutNetwork } from "../../apps/server/src/confine.ts";
import { encodeMessage, FromEngine, MessageStream } from "../../packages/protocol/src/engine.ts";
import { closed, waysInto } from "./look-inside.ts";

const starter = "/usr/local/lib/newharness/engine-start";
const program = join(import.meta.dirname, "look-inside.ts");
function look(what: string, confine: (command: string[]) => string[]): unknown {
  const [command = "", ...args] = confine([process.execPath, program, what]);
  const { stdout, stderr } = spawnSync(command, args, { encoding: "utf8", timeout: 50_000 });
  try { return JSON.parse(stdout); } catch { throw new Error(stdout + stderr); }
}

describe("another process of the same user cannot open the memory, the environment or the files", () => {
  const works = { file: "written", ran: "ok\nwritten" };
  it("of the core, which can still open files and start the sandbox", () => {
    expect(look("core", confinedCommand)).toEqual({ works, ways: closed });
    expect(look("core", withoutNetwork)).toMatchObject({ ways: closed });
  });
  it("which is open without the protection, so that this means something", () => {
    expect(look("open", confinedCommand)).toMatchObject({ works, ways: { environ: "open", fd: "open" } });
  });
  it.each([
    ["with a name", (command: string[]) => command],
    ["without one, as the owner of a NAS folder", (command: string[]) => ["bwrap", "--unshare-user", "--uid", "12345", "--gid", "12345", "--dev-bind", "/", "/", "--die-with-parent", "--", ...command]],
  ])("of the database, run by a user %s", (_, confine) => {
    const found = look("database", confine) as { works: boolean; ways: object[] };
    expect(found, JSON.stringify(found)).toMatchObject({ works: true });
    expect(found.ways.length).toBeGreaterThan(3);
    expect(found.ways).toEqual(found.ways.map(() => closed));
  });
  it("of the built-in shell, which works in the image", async () => {
    const folder = "/usr/local/lib/newharness/engine";
    const flags = ["--no-prompt", "--no-config", "--no-lock", "--no-remote", "--no-npm", "--cached-only", "--no-code-cache", `--allow-read=${folder}`];
    const child = spawn(starter, ["deno", "run", ...flags, join(folder, "engine.js"), "shell"], { cwd: folder, env: { PATH: process.env.PATH ?? "", DENO_NO_UPDATE_CHECK: "1" }, stdio: ["pipe", "pipe", "pipe"] });
    let errors = "";
    child.stderr.on("data", (some: Buffer) => { errors += some.toString(); });
    const messages = new MessageStream(FromEngine);
    const done = await new Promise((resolve) => {
      child.once("close", () => { resolve(errors); });
      child.stdout.on("data", (some: Buffer) => {
        for (const { message } of messages.push(some)) {
          if (message.type === "ready") {
            const ways = waysInto(child.pid ?? 0);
            if (JSON.stringify(ways) !== JSON.stringify(closed)) resolve(ways);
            child.stdin.write(encodeMessage({ type: "start", role: "shell", command: "echo $((6 * 7)) | tr 4 5", folder: "/", environment: {}, limits: { timeMs: 10_000, outputBytes: 1000, fileBytes: 1000, steps: 100 } }));
          } else if (message.type === "done") resolve(message);
          else resolve(message);
        }
      });
    });
    child.kill("SIGKILL");
    expect(done).toMatchObject({ type: "done", exitCode: 0, output: "52\n" });
    expect(errors.split("\n")[0]).toBe("engine-start: filter on");
  });
});

describe("a program that the starter begins", () => {
  const python = `import os, subprocess, threading
file = open("a", "r+")
def forked():
    if os.fork() == 0: os._exit(0)
tries = {
  "rename": lambda: os.rename("a", "x"), "rename at": lambda: os.rename("b", "y", src_dir_fd=os.open(".", os.O_RDONLY)), "link": lambda: os.link("c", "z"), "symlink": lambda: os.symlink("c", "s"),
  "unlink": lambda: os.unlink("c"), "rmdir": lambda: os.rmdir("folder"), "mkdir": lambda: os.mkdir("new"), "mknod": lambda: os.mkfifo("pipe"),
  "truncate": lambda: os.truncate(file.fileno(), 0), "truncate by name": lambda: os.truncate("d", 0),
  "chmod": lambda: os.chmod(".", 0o700), "fchmod": lambda: os.fchmod(file.fileno(), 0o600), "chown": lambda: os.chown(".", -1, -1), "fchown": lambda: os.fchown(file.fileno(), -1, -1),
  "fork": forked, "a program": lambda: subprocess.run(["true"], check=True),
}
for name, act in tries.items():
    try: act(); print("OPEN", name)
    except PermissionError: print("refused", name)
said = []
thread = threading.Thread(target=lambda: said.append("a thread")); thread.start(); thread.join()
print(said[0], os.nice(0), open("/proc/self/oom_score_adj").read().strip(), os.getpgid(0) == os.getpid())`;
  const run = (...options: string[]) => {
    const cwd = mkdtempSync(join(tmpdir(), "starter-"));
    for (const name of ["a", "b", "c", "d"]) writeFileSync(join(cwd, name), "text");
    mkdirSync(join(cwd, "folder"));
    const { stdout, stderr } = spawnSync(starter, [...options, "python3", "-c", python], { cwd, encoding: "utf8", timeout: 30_000 });
    const lines = stdout.trim().split("\n");
    return { stderr, said: stderr.split("\n")[0], last: lines.pop(), tries: lines };
  };
  it("cannot move, link, remove, shorten or open up a file, and cannot start a process", () => {
    const { said, last, tries, stderr } = run();
    expect(said).toBe("engine-start: filter on");
    expect(tries, stderr).toHaveLength(16);
    expect(tries.filter((line) => !line.startsWith("refused "))).toEqual([]);
    expect(last).toBe("a thread 10 1000 True");
  });
  it("could without the filter, so that this means something", () => {
    const { said, last, tries } = run("--no-filter");
    expect(said).toBe("engine-start: filter off (not asked for)");
    expect(tries.filter((line) => !line.startsWith("OPEN "))).toEqual([]);
    expect(last).toBe("a thread 10 1000 True");
  });
});

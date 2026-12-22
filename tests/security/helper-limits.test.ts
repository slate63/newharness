import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { beforeEach, describe, expect, it } from "vitest";
import { sandboxSource } from "../../packages/core/src/workspace/engines/sandbox.ts";
import { LocalWorkspace } from "../../packages/core/src/workspace/local.ts";
import { startTestServer } from "../fixtures/server.ts";

let base: string;
let ws: string;
const at = (path: string) => join(ws, path);
const text = (path: string) => readFileSync(at(path), "utf8");
const helper = (files: string[] | null, name = "one") => {
  const [temp, spill] = [join(base, `tmp-${name}`), join(base, `spill-${name}`)];
  for (const path of [temp, spill]) mkdirSync(path, { recursive: true });
  return new LocalWorkspace({
    files, spillFolder: spill, commands: sandboxSource(() => ({ available: true })),
    roots: () => [{ inside: "/tmp", host: temp, writable: true }, { inside: "/workspace", host: ws, writable: true }, { inside: "/spill", host: spill, writable: false }],
  });
};
const run = (workspace: LocalWorkspace, command: string) => workspace.run(command, { timeoutMs: 20_000, signal: new AbortController().signal });
/** Every file and what it holds, to show that nothing else changed. */
const picture = () => execFileSync("bash", ["-c", "find . -path ./own -prune -o -printf '%y %p %l ' -type f -exec md5sum {} \\; -o -printf '\\n' | sort"], { cwd: ws, encoding: "utf8" });

beforeEach(() => {
  base = mkdtempSync("/data/helper-test-");
  ws = join(base, "ws");
  for (const path of ["own/deep", "other", "src/x/made", ".vscode"]) mkdirSync(at(path), { recursive: true });
  for (const path of ["own/a.txt", "own/deep/b.txt", "other/c.txt", "src/one.ts", "src/two.css", "src/x/made/d.txt", "file.txt", "[id].ts"]) writeFileSync(at(path), `${path}\n`);
  execFileSync("bash", ["-c", "git init -q && git add -A && git -c user.name=a -c user.email=a@b commit -qm first"], { cwd: ws });
});

describe("commands of a helper with files of its own", () => {
  it("write there and in the private temporary folder, and nowhere else", async () => {
    const before = picture();
    const mine = helper(["own"]);
    expect((await run(mine, "echo new > own/a.txt && echo x > own/deep/n && mkdir own/sub && rm own/deep/b.txt && mv own/deep own/moved && echo t > /tmp/t && cat other/c.txt")).output.trim()).toBe("other/c.txt");
    expect(text("own/a.txt")).toBe("new\n");
    expect(existsSync(at("own/moved/n"))).toBe(true);
    for (const command of [
      "echo no > other/c.txt", "echo no > new.txt", "rm other/c.txt", "mv other gone", "mv own gone", "rmdir other", "mkdir made", "touch file.txt", "chmod 777 file.txt", "chmod 777 other",
      "echo no > own/../other/c.txt", "cd own && echo no > ../file.txt", "ln other/c.txt own/hard && echo no > own/hard", "mv other/c.txt own/", "truncate -s0 file.txt",
      "python3 -c 'open(\"/workspace/other/c.txt\",\"w\")'", "echo no > OTHER/c.txt; false", "mount -o remount,rw /workspace", "umount /workspace/own",
    ]) expect((await run(mine, command)).exitCode, command).not.toBe(0);
    expect(picture()).toBe(before);
    expect((await run(helper(["other"], "two"), "cat /tmp/t")).exitCode).not.toBe(0);
  });
  it("cannot get out through links in either direction", async () => {
    symlinkSync("own", at("alias"));
    symlinkSync("../other", at("own/out"));
    symlinkSync("other/c.txt", at("named"));
    const before = picture();
    const mine = helper(["own", "named"]);
    const { output } = await run(mine, "echo no > own/out/c.txt; echo no > named; ln -s /workspace/file.txt own/f; echo no > own/f; rm named; ln -s /workspace own/all; echo no > own/all/new; echo in > alias/through; true");
    expect(output).toMatch(/Read-only/);
    expect(picture()).toBe(before);
    expect(text("own/through")).toBe("in\n");
    await expect(mine.writeText("own/f", "no")).rejects.toThrow();
    await expect(mine.writeText("own/out/c.txt", "no")).rejects.toThrow();
  });
  it("lose a file or folder that is replaced by a link", async () => {
    const mine = helper(["own/deep", "file.txt"]);
    rmSync(at("own/deep"), { recursive: true });
    symlinkSync("../other", at("own/deep"));
    renameSync(at("file.txt"), at("kept.txt"));
    symlinkSync("kept.txt", at("file.txt"));
    await run(mine, "echo no > own/deep/c.txt; echo no > file.txt; echo no > own/deep/new");
    expect([text("other/c.txt"), text("kept.txt"), existsSync(at("other/new"))]).toEqual(["other/c.txt\n", "file.txt\n", false]);
  });
  it("get exactly the files a pattern names", async () => {
    const before = picture();
    const mine = helper(["src/*.ts", "src/*/made/**", "[id].ts"]);
    expect((await run(mine, "echo 1 > src/one.ts && echo 1 > src/x/made/d.txt && echo 1 > src/x/made/e.txt && echo 1 > '[id].ts'")).exitCode).toBe(0);
    for (const command of ["echo no > src/two.css", "echo no > src/new.ts", "rm src/one.ts", "mv src/one.ts src/q.ts", "echo no > src/x/new", "mv src/x src/y", "echo no > i.ts"]) expect((await run(mine, command)).exitCode, command).not.toBe(0);
    await run(helper(null), "git checkout -q . && rm src/x/made/e.txt");
    expect(picture().replaceAll(/\.\/\.git.*\n/g, "")).toBe(before.replaceAll(/\.\/\.git.*\n/g, ""));
  });
  it("cannot commit, stash or check out, nor touch what is protected", async () => {
    const before = picture();
    const mine = helper(["own", ".git", ".git/**", ".vscode", ".GIT/hooks", "**/hooks/*"]);
    expect((await run(mine, "echo z > own/a.txt; git status --short")).output).toContain("own/a.txt");
    for (const command of [
      "git add own", "git commit -qam x", "git stash", "git checkout -- .", "git clean -fdq && false", "git config a.b c", "git worktree add /workspace/w", "git branch b", "echo x > .git/hooks/post-commit", "echo x > .vscode/tasks.json", "echo x > .envrc",
      "git --git-dir=/tmp/g init -q && git --git-dir=/tmp/g --work-tree=/workspace add -A && git --git-dir=/tmp/g --work-tree=/workspace commit -qm x && git --git-dir=/tmp/g --work-tree=/workspace rm -qf other/c.txt",
    ]) expect((await run(mine, command)).exitCode, command).not.toBe(0);
    expect(picture()).toBe(before);
    expect(existsSync(at(".vscode/tasks.json"))).toBe(false);
  });
  it("stop with the helper, in the background too", async () => {
    const mine = helper(["own"]);
    await mine.runInBackground("(setsid sh -c 'sleep 1.5; echo late > /workspace/own/late' &) ; echo no > other/c.txt; echo on > own/started; sleep 60");
    for (let i = 0; i < 50 && !existsSync(at("own/started")); i++) await new Promise((r) => setTimeout(r, 100));
    await mine.close();
    await new Promise((r) => setTimeout(r, 2000));
    expect([existsSync(at("own/started")), existsSync(at("own/late")), text("other/c.txt")]).toEqual([true, false, "other/c.txt\n"]);
  });
  it("leave alone what somebody else makes meanwhile", async () => {
    const slow = run(helper(["own"]), "sleep 1");
    await new Promise((r) => setTimeout(r, 300));
    writeFileSync(at(".envrc"), "theirs");
    await slow;
    expect(text(".envrc")).toBe("theirs");
  });
  it("say which files are allowed when a command is refused", async () => {
    expect((await run(helper(["own"]), "echo no > file.txt")).output).toContain("You may change only: /workspace/own.");
  });
});

describe("commands of a helper that changes nothing", () => {
  it("see the project read-only, and can test a copy", async () => {
    const before = picture();
    const own = text("own/a.txt");
    const checker = helper([]);
    expect((await run(checker, "echo no > own/a.txt")).output).toContain("You may change nothing in /workspace");
    expect((await run(checker, "mkdir dist")).exitCode).not.toBe(0);
    expect((await run(checker, "cp -a /workspace /tmp/copy && cd /tmp/copy && echo built > out && cat out own/a.txt")).output).toBe(`built\n${own}`);
    expect((await run(checker, "python3 -m unittest discover -s own 2>&1; git status --short | wc -l")).output.trim()).toMatch(/0$/);
    expect([picture(), text("own/a.txt")]).toEqual([before, own]);
  });
});

describe("a helper given out by the model", () => {
  it("is held to its files and tools by the server", async () => {
    const server = await startTestServer();
    try {
      const client = await server.administrator();
      const workspace = await client.call("workspaces.create", { name: "w", kind: "scratch" });
      const { id } = await client.call("conversations.create", { kind: "agent", workspaceId: workspace.id, mode: "accept-edits", effort: "off" });
      const play = async (turns: { text?: string; calls?: { name: string; args: unknown }[] }[]) => {
        let turn = 0;
        const from = server.model.requests.length;
        server.model.script = () => turns[turn++] ?? { text: "Done." };
        await client.call("conversations.send", { id, text: `go ${turns.length} ${from}` });
        for (let i = 0; i < 300; i++) {
          const view = await client.call("conversations.open", { id });
          for (const request of view.pending) await client.call("conversations.answer", { id, requestId: request.id, answer: { kind: "permission", allow: true } });
          if (view.conversation.activity === "idle") break;
          await new Promise((r) => setTimeout(r, 50));
        }
        return server.model.requests.slice(from);
      };
      const files = () => server.core.services.workspaceManager.folder(server.core.services.spaces.get(server.core.services.accounts.users()[0]?.id as string), workspace.id);
      const requests = await play([
        { calls: [{ name: "delegate", args: { tasks: [{ id: "part", task: "build", helper: "builder", files: ["mine"] }] } }] },
        { calls: [{ name: "write", args: { path: "mine/a", content: "a" } }] }, { calls: [{ name: "run", args: { command: "echo b > mine/b; echo c > c" } }] }, { text: "built" },
      ]);
      expect(JSON.stringify(requests.at(-2)?.messages.at(-1))).toMatch(/may change only: \/workspace\/mine/);
      expect([existsSync(join(files(), "mine/a")), existsSync(join(files(), "mine/b")), existsSync(join(files(), "c"))]).toEqual([true, true, false]);
      const scout = await play([{ calls: [{ name: "delegate", args: { tasks: [{ id: "part", task: "look", helper: "scout" }] } }] }, { calls: [{ name: "run", args: { command: "echo c > c" } }] }, { text: "seen" }]);
      expect(scout[1]?.tools?.map((tool) => tool.function.name).sort()).toEqual(["find", "read", "search"]);
      expect(existsSync(join(files(), "c"))).toBe(false);
      client.close();
    } finally { await server.stop(); }
  });
});

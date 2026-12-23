import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { beforeEach, describe, expect, it } from "vitest";
import { sandboxSource } from "./engines/sandbox.ts";
import { LocalWorkspace } from "./local.ts";

let base: string;
let workspace: LocalWorkspace;
beforeEach(() => {
  base = realpathSync(mkdtempSync(join(tmpdir(), "nh-ws-")));
  for (const name of ["ws", "spill", "attachments"]) mkdirSync(join(base, name));
  writeFileSync(join(base, "secret"), "secret");
  workspace = new LocalWorkspace({
    spillFolder: join(base, "spill"), commands: sandboxSource(() => ({ available: false, reason: "test" })),
    roots: () => [{ inside: "/workspace", host: join(base, "ws"), writable: true }, { inside: "/spill", host: join(base, "spill"), writable: false }],
  });
});

describe("file tools", () => {
  it("read and write inside the workspace, making folders", async () => {
    expect(await workspace.writeText("a/b/c.txt", "one\ntwo\n")).toEqual({ created: true });
    expect(await workspace.readText("/workspace/a/b/c.txt")).toMatchObject({ lines: 2, path: "/workspace/a/b/c.txt" });
    expect(await workspace.writeText("a/b/c.txt", "x")).toEqual({ created: false });
  });
  it.each(["../secret", "/etc/passwd", "/workspace/../secret", "/workspacex/a", "/spill/../secret", "/"])("refuse %s", async (path) => {
    await expect(workspace.readText(path)).rejects.toThrow(/outside|not/);
    await expect(workspace.writeText(path, "x")).rejects.toThrow();
  });
  it("never follow links, at the end or in the middle", async () => {
    symlinkSync(join(base, "secret"), join(base, "ws/link"));
    symlinkSync(base, join(base, "ws/up"));
    symlinkSync(join(base, "new-file"), join(base, "ws/dangling"));
    for (const path of ["link", "up/secret"]) await expect(workspace.readText(path)).rejects.toThrow(/link/);
    for (const path of ["link", "up/secret", "up/made", "dangling"]) await expect(workspace.writeText(path, "changed"), path).rejects.toThrow();
    expect(readFileSync(join(base, "secret"), "utf8")).toBe("secret");
  });
  it.each([".git/hooks/pre-commit", ".git/config", "sub/.git/config", ".bashrc", ".mcp.json", ".claude/skills/x/SKILL.md"])("refuse to write %s", async (path) => {
    await expect(workspace.writeText(path, "x")).rejects.toThrow(/protected/);
  });
  it("name a content, and move and remove one file", async () => {
    await workspace.writeText("a.txt", "one");
    const hash = createHash("sha256").update("one").digest("hex");
    expect([await workspace.hash("/workspace/a.txt"), await workspace.hash("none")]).toEqual([hash, null]);
    await workspace.writeText("sub/b.txt", "two");
    await expect(workspace.move("a.txt", "/workspace/sub/b.txt")).rejects.toThrow("/workspace/sub/b.txt exists already.");
    await workspace.move("a.txt", "sub/a.txt");
    expect(await workspace.hash("sub/a.txt")).toBe(hash);
    for (const work of [workspace.remove("sub"), workspace.move("sub", "other")]) await expect(work).rejects.toThrow("/workspace/sub is a folder.");
    for (const work of [workspace.move("sub/a.txt", ".envrc"), workspace.move("sub/a.txt", "/spill/a.txt"), workspace.move("sub/a.txt", "../a"), workspace.remove(".git/HEAD"), workspace.remove("/spill/x")]) await expect(work).rejects.toThrow(/protected|outside/);
    await workspace.move("sub/a.txt", "new/deep/a.txt");
    await workspace.move("new/deep/a.txt", "sub/a.txt");
    await expect(workspace.remove("sub/a.txt", { base: "0".repeat(64) })).rejects.toThrow("/workspace/sub/a.txt has changed since. Nothing was changed.");
    await workspace.remove("sub/a.txt", { base: hash as string });
    expect(await workspace.hash("sub/a.txt")).toBe(null);
    await expect(workspace.remove("sub/a.txt")).rejects.toThrow("/workspace/sub/a.txt does not exist.");
  });
  it("remove nothing in a folder that is not the server's own", async () => {
    await workspace.writeText("a.txt", "one");
    const offered = new LocalWorkspace({ spillFolder: join(base, "spill"), commands: sandboxSource(() => ({ available: false, reason: "test" })), roots: () => [{ inside: "/workspace", host: join(base, "ws"), writable: true, commands: "read" }] });
    await expect(offered.remove("a.txt")).rejects.toThrow("there is no undo yet");
    expect(readFileSync(join(base, "ws/a.txt"), "utf8")).toBe("one");
  });
  it("do not hang on a pipe, and say what a folder holds", async () => {
    execFileSync("mkfifo", [join(base, "ws/pipe")]);
    await expect(workspace.readText("pipe")).rejects.toThrow(/regular/);
    await expect(workspace.readText(".")).rejects.toThrow(/folder.*pipe/);
  });
  it("read the end of a file that is too large to read whole", async () => {
    writeFileSync(join(base, "spill/out.txt"), "0123456789");
    await expect(workspace.readBytes("/spill/out.txt", 4)).rejects.toThrow(/too large/);
    expect(await workspace.readEnd("/spill/out.txt", 4)).toEqual({ bytes: Buffer.from("6789"), more: true });
    expect(await workspace.readEnd("/spill/out.txt", 10)).toEqual({ bytes: Buffer.from("0123456789"), more: false });
    symlinkSync(join(base, "secret"), join(base, "spill/link"));
    for (const path of ["/spill/link", "/spill/../secret"]) await expect(workspace.readEnd(path, 4)).rejects.toThrow();
  });
  it("refuse read-only roots and binary files", async () => {
    await expect(workspace.writeText("/spill/x", "x")).rejects.toThrow(/protected/);
    writeFileSync(join(base, "ws/bin"), Buffer.from([1, 0, 2]));
    await expect(workspace.readText("bin")).rejects.toThrow(/text/);
  });
  it("search names and contents", async () => {
    await workspace.writeText("src/app.ts", "const a = 1;\nexport { a };\n");
    await workspace.writeText("readme.md", "about a");
    const signal = AbortSignal.timeout(5000);
    expect((await workspace.search("names", "*.ts", undefined, 50, signal)).hits).toEqual(["src/app.ts"]);
    expect((await workspace.search("names", "read", undefined, 50, signal)).hits).toEqual(["readme.md"]);
    expect((await workspace.search("content", "const \\w", undefined, 50, signal)).hits).toEqual(["src/app.ts:1:const a = 1;"]);
    expect(await workspace.search("content", "a", undefined, 1, signal)).toMatchObject({ more: true });
  });
  it("refuse commands without a sandbox", async () => {
    await expect(workspace.run("id", { timeoutMs: 1000, signal: AbortSignal.timeout(1000) })).rejects.toThrow(/cannot run/);
    await expect(workspace.runInBackground("id")).rejects.toThrow(/cannot run/);
  });
});

describe("a helper's limits", () => {
  const limited = (files: string[] | null) => new LocalWorkspace({
    files, spillFolder: join(base, "spill"), commands: sandboxSource(() => ({ available: false, reason: "test" })),
    roots: () => [{ inside: "/workspace", host: join(base, "ws"), writable: true }, { inside: "/tmp", host: join(base, "spill"), writable: true }],
  });
  it("refuse a file that is not its own, and say which are", async () => {
    const helper = limited(["src/mine.ts", "pages/**"]);
    expect(await helper.writeText("src/mine.ts", "x")).toEqual({ created: true });
    expect(await helper.writeText("pages/new/a.ts", "x")).toEqual({ created: true });
    expect(await helper.writeText("/tmp/scratch", "x")).toEqual({ created: true });
    for (const path of ["src/other.ts", "src/Mine.ts", "pages/../src/other.ts", "/workspace/pages2/a", "readme.md"]) {
      await expect(helper.writeText(path, "x"), path).rejects.toThrow(/may change only: \/workspace\/src\/mine\.ts, \/workspace\/pages/);
      expect(helper.resolve(path).writable).toBe(false);
    }
  });
  it("point to the brief when the list is too long to repeat", async () => {
    await expect(limited(Array.from({ length: 25 }, (_, i) => `f${i}`)).writeText("x", "x")).rejects.toThrow(/f19, and 5 more that your instructions name\./);
  });
  it("change nothing without files, and everything with a list that covers all", async () => {
    await expect(limited([]).writeText("a", "x")).rejects.toThrow(/may change nothing/);
    expect(await limited(["**"]).writeText("a", "x")).toEqual({ created: true });
    expect(await limited(null).writeText("b", "x")).toEqual({ created: true });
  });
  it("never reach protected files, in any case", async () => {
    for (const path of [".git/config", ".GIT/config", ".Git/hooks/x", ".mcp.json", ".MCP.json", ".Claude/x"]) await expect(limited([path, ".git/**", "**"]).writeText(path, "x"), path).rejects.toThrow(/protected/);
  });
  it("do not follow a link out of its files, or one that took a file's place", async () => {
    const helper = limited(["pages/**", "mine.ts"]);
    mkdirSync(join(base, "ws/pages"));
    writeFileSync(join(base, "ws/other.ts"), "other");
    symlinkSync("../other.ts", join(base, "ws/pages/link.ts"));
    symlinkSync("..", join(base, "ws/pages/up"));
    symlinkSync("other.ts", join(base, "ws/mine.ts"));
    for (const path of ["pages/link.ts", "pages/up/other.ts", "mine.ts"]) await expect(helper.writeText(path, "changed"), path).rejects.toThrow();
    expect(readFileSync(join(base, "ws/other.ts"), "utf8")).toBe("other");
  });
});

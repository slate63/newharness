import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { beforeEach, describe, expect, it } from "vitest";
import { LocalWorkspace } from "./local.ts";

let base: string;
let workspace: LocalWorkspace;
beforeEach(() => {
  base = realpathSync(mkdtempSync(join(tmpdir(), "nh-ws-")));
  for (const name of ["ws", "spill", "attachments"]) mkdirSync(join(base, name));
  writeFileSync(join(base, "secret"), "secret");
  workspace = new LocalWorkspace({
    spillFolder: join(base, "spill"), sandbox: { available: false, reason: "test" },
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
  it("do not hang on a pipe, and say what a folder holds", async () => {
    execFileSync("mkfifo", [join(base, "ws/pipe")]);
    await expect(workspace.readText("pipe")).rejects.toThrow(/regular/);
    await expect(workspace.readText(".")).rejects.toThrow(/folder.*pipe/);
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

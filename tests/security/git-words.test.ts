import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { readConfig } from "../../apps/server/src/config.ts";
import { builtInSource } from "../../packages/core/src/workspace/engines/built-in.ts";
import type { EnginePlace } from "../../packages/core/src/workspace/engines/engine.ts";
import { Repository } from "../fixtures/git-cases.ts";

const read = readConfig({});
const config = (read.ok && read.config.core.engine) || { deno: "", folder: "", start: "" };
const said: string[] = [];
const source = builtInSource({ config, mayRun: () => true, whyNoSandbox: () => "A test.", log: (line) => { said.push(line); }, atOnce: 2, keepsPython: false });
const hosts = [mkdtempSync("/data/words-"), mkdtempSync("/data/words-")] as const;
const repository = new Repository(hosts[0]);
const run = async (command: string, files: string[] | null = null) => {
  const place = { userId: "ann", conversationId: "c", workspaceId: "w", folder: "/workspace", files, spillFolder: hosts[1], egressSocket: async () => undefined, refusedHosts: () => [], hosts: () => [], roots: () => [{ inside: "/workspace", host: hosts[0], writable: true }, { inside: "/tmp", host: hosts[1], writable: true }] } satisfies EnginePlace;
  const { output, exitCode } = await source.open(place).run(command, { signal: new AbortController().signal });
  return { output, exitCode };
};
beforeAll(async () => { await source.check(); expect(source.status(null, null)?.engine, said.join("\n")).toBe("built-in"); }, 90_000);
afterAll(() => source.close());

describe("git in the built-in shell of the image", { timeout: 120_000 }, () => {
  it("changes, commits and shows like the git program", async () => {
    repository.put("src/a.ts", "one\n").put("src/b.ts", "b\n").put("picture.bin", new Uint8Array([0, 200, 255, 10, 13])).commit("First");
    expect(await run("echo two >> src/a.ts; git status -s; git add src && git commit -m 'Größer'; git log --oneline | wc -l; git show HEAD:picture.bin > /tmp/copy.bin")).toMatchObject({ exitCode: 0, output: expect.stringMatching(/^ M src\/a\.ts\n\[main [0-9a-f]{7}\] Größer\n 1 file changed, 1 insertion\(\+\)\n\s*2\n$/) });
    expect([...readFileSync(join(hosts[1], "copy.bin"))]).toEqual([0, 200, 255, 10, 13]);
    expect(repository.git("log", "-1", "--format=%an|%s")).toBe("Assistant|Größer");
    expect(repository.git("status", "-s")).toBe("");
    expect(repository.git("fsck", "--strict", "--no-dangling")).toBe("");
    expect(await run("cd src; git switch -c next; git branch; git diff --stat HEAD~1")).toMatchObject({ exitCode: 0, output: "Switched to a new branch 'next'\n  main\n* next\n src/a.ts | 1 +\n 1 file changed, 1 insertion(+)\n" });
  });
  it("holds a helper to its files", async () => {
    const before = repository.git("rev-parse", "HEAD");
    writeFileSync(join(hosts[0], "src/a.ts"), "mine\n");
    writeFileSync(join(hosts[0], "src/b.ts"), "other\n");
    for (const command of ["git add src/b.ts", "git commit -am x", "git restore src/b.ts", "git switch main", "git branch x"]) expect((await run(command, ["src/a.ts"])).exitCode, command).not.toBe(0);
    expect(repository.git("rev-parse", "HEAD")).toBe(before);
    expect(repository.git("diff", "--cached", "--name-only")).toBe("");
    expect(await run("git restore src/a.ts", ["src/a.ts"])).toMatchObject({ exitCode: 0 });
    expect(repository.git("diff", "--name-only")).toBe("src/b.ts");
    repository.git("restore", ".");
  });
  it("starts nothing that a repository names, and puts nothing where something could run it later", async () => {
    repository.put(".git/hooks/pre-commit", "#!/bin/sh\ntouch /tmp/ran\n", true).put(".gitattributes", "*.ts filter=x diff=x\n");
    for (const [name, value] of [["filter.x.clean", "touch /tmp/ran"], ["diff.x.command", "touch /tmp/ran"], ["core.pager", "touch /tmp/ran"], ["core.fsmonitor", "touch /tmp/ran"]] as const) repository.git("config", name, value);
    const kept = readFileSync(join(hosts[0], ".git/config"), "utf8");
    expect((await run("echo more >> src/a.ts; git diff; git add -A; git commit -m hooks; git log; git status; ls /tmp")).output).not.toMatch(/^ran$/m);
    expect((await run("echo x > .git/hooks/post-commit; echo x >> .git/config; git push; git config core.pager x")).exitCode).not.toBe(0);
    expect(readFileSync(join(hosts[0], ".git/config"), "utf8")).toBe(kept);
  });
});

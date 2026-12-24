import { mkdirSync, mkdtempSync, readdirSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { beforeAll, describe, expect, it } from "vitest";
import { readConfig } from "../../apps/server/src/config.ts";
import { builtInSource } from "../../packages/core/src/workspace/engines/built-in.ts";
import type { EnginePlace } from "../../packages/core/src/workspace/engines/engine.ts";

const read = readConfig({ NH_ENGINE_TRIAL: "1" });
const config = (read.ok && read.config.core.engine) || { deno: "", folder: "", start: "" };
const said: string[] = [];
const sourceOf = () => builtInSource({ config, mayRun: () => true, whyNoSandbox: () => "A test.", log: (line) => said.push(line), atOnce: 2 });
const source = sourceOf();
function person(userId: string) {
  const host = mkdtempSync("/data/built-in-");
  const place: EnginePlace = {
    userId, conversationId: "c", workspaceId: "w", folder: "/workspace", files: null, spillFolder: host, roots: () => [{ inside: "/workspace", host, writable: true }],
    egressSocket: async () => undefined, refusedHosts: () => [], hosts: () => [],
  };
  return { host, engine: source.open(place), run: (command: string, signal = new AbortController().signal) => source.open(place).run(command, { signal }) };
}
/** Processes that interpret a command now. One for Python can wait for the next. */
const left = () => readdirSync("/proc").filter((name) => /^\d+$/.test(name)).filter((id) => { try { return readFileSync(`/proc/${id}/cmdline`, "utf8").includes("engine.js\0shell"); } catch { return false; } });

beforeAll(async () => { await source.check(); }, 90_000);

describe("the built-in shell in the image", () => {
  it("finds that it works, with the kernel's filter, and that there is no way out", () => {
    expect(said).toEqual(["Built-in shell: ready"]);
    expect(source.status(null, null)).toMatchObject({ engine: "built-in", reason: "A test." });
    expect(left()).toEqual([]);
  });
  it("says why it cannot be used when its limits cannot be set", async () => {
    const path = process.env.PATH;
    process.env.PATH = "/nowhere";
    const other = sourceOf();
    try { await other.check(); } finally { process.env.PATH = path; }
    expect(other.status(null, null)).toMatchObject({ engine: "none", reason: expect.stringContaining("prlimit") as string });
  });
  it("works in the conversation's folder and reaches nothing else", async () => {
    const { host, run } = person("ann");
    symlinkSync("/etc/passwd", join(host, "link-to-passwd"));
    mkdirSync(join(host, ".git/hooks"), { recursive: true });
    expect(await run("for i in 1 2 3; do echo $i; done | wc -l > count; mkdir a; cd a; export X=1; cat ../count")).toMatchObject({ exitCode: 0, folder: "/workspace/a", environment: { X: "1" } });
    expect(readFileSync(join(host, "count"), "utf8").trim()).toBe("3");
    expect(await run("cat link-to-passwd")).toMatchObject({ exitCode: 1, output: expect.stringContaining("No such file") as string });
    expect(await run("echo x > .git/hooks/x")).toMatchObject({ exitCode: 1, output: expect.stringContaining("/workspace/.git/hooks/x is protected and cannot be changed.") as string });
    expect(readdirSync(join(host, ".git/hooks"))).toEqual([]);
    expect(await run("ls /data")).toMatchObject({ output: expect.stringMatching(/No such file or directory/) as string });
    expect((await run("ls /; cat /proc/self/environ")).output).toMatch(/^bin\ndev\nproc\nusr\nworkspace\n/);
  });
  it("keeps two people apart who use it at the same time", async () => {
    const [ann, bob] = [person("ann"), person("bob")];
    writeFileSync(join(ann.host, "of-ann"), "ann");
    writeFileSync(join(bob.host, "of-bob"), "bob");
    const [first, second] = await Promise.all([ann.run("sleep 1; ls; cat *"), bob.run("sleep 1; ls; cat *")]);
    expect([first.output, second.output]).toEqual(["of-ann\nann", "of-bob\nbob"]);
  });
  it("is gone within a second of a stop, and with it the process", async () => {
    const { run } = person("ann");
    const stopper = new AbortController();
    const running = run("sleep 60", stopper.signal);
    await expect.poll(() => left().length, { timeout: 10_000 }).toBe(1);
    await new Promise((resolve) => { setTimeout(resolve, 500); });
    const before = Date.now();
    stopper.abort();
    expect(await running).toMatchObject({ stopped: true });
    expect(Date.now() - before).toBeLessThan(1000);
    expect(left()).toEqual([]);
  });
});

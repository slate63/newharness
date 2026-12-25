import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { stripVTControlCharacters } from "node:util";
import { beforeAll, describe, expect, it } from "vitest";
import { readConfig } from "../../apps/server/src/config.ts";
import { enginesOf } from "../../packages/core/src/workspace/engines/engines.ts";
import { builtInSource } from "../../packages/core/src/workspace/engines/built-in.ts";
import type { EnginePlace } from "../../packages/core/src/workspace/engines/engine.ts";
import { startTestServer } from "../fixtures/server.ts";

const read = readConfig({});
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

it("a terminal takes one line at a time in the built-in shell, stops one, and reaches no more than a command", async () => {
  const server = await startTestServer();
  try {
    const ada = await server.administrator();
    const { spaces, workspaceManager } = server.core.services;
    // This image has a sandbox, which would come first.
    enginesOf({ spaces }).set("sandbox", { status: () => undefined, open: () => { throw new Error("There is none."); } });
    enginesOf({ spaces }).set("built-in", source);
    const space = spaces.get((await ada.call("server.info", {})).user.id);
    const { id: workspaceId } = await ada.call("workspaces.create", { name: "w", kind: "scratch" });
    const folder = workspaceManager.folder(space, workspaceId);
    mkdirSync(join(folder, "src"));
    const open = async () => {
      const { id, kind } = await ada.call("terminals.open", { workspaceId, cols: 80, rows: 24 });
      expect(kind).toBe("lines");
      const { text, seq } = await ada.call("terminals.attach", { id });
      const shown = () => stripVTControlCharacters(text + ada.events.flatMap((event) => (event.type === "terminal.output" && event.id === id && event.seq > seq ? [event.text] : [])).join(""));
      const now = async () => (await ada.call("terminals.list", { workspaceId })).find((each) => each.id === id);
      const type = (line: string) => ada.call("terminals.input", { id, text: line });
      /** Runs a line and gives what is shown from it on, with the prompt that follows. */
      const line = async (text: string) => {
        const before = shown().length;
        await type(text);
        await expect.poll(async () => (await now())?.busy, { timeout: 60_000 }).toBe(false);
        await expect.poll(() => shown().slice(before), { timeout: 5000 }).toMatch(/\$ $/);
        return shown().slice(before);
      };
      return { id, shown, now, type, line };
    };
    const { shown, now, type, line } = await open();
    await expect.poll(shown).toBe("/workspace $ ");
    expect(await line("cd src")).toBe("cd src\r\n/workspace/src $ ");
    expect(await line("pwd; export A=1")).toBe("pwd; export A=1\r\n/workspace/src\r\n/workspace/src $ ");
    expect(await line("echo $A > a.txt; cat a.txt; cd ..; cd ..; pwd; ls /data")).toMatch(/\r\n1\r\n\/\r\n[^]*No such file[^]*\r\n\/workspace \$ $/);
    expect(await line("echo x > .mcp.json")).toContain("is protected and cannot be changed");
    expect(existsSync(join(folder, ".mcp.json"))).toBe(false);
    expect(readFileSync(join(folder, "src/a.txt"), "utf8")).toBe("1\n");
    await type("sleep 60");
    await expect(type("pwd")).rejects.toThrow("Wait until this line is done, or stop it.");
    await expect.poll(() => left().length, { timeout: 10_000 }).toBe(1);
    const before = Date.now();
    await type("\u0003");
    await expect.poll(async () => (await now())?.busy).toBe(false);
    expect(Date.now() - before).toBeLessThan(1500);
    expect(left()).toEqual([]);
    // What went before the stopped line still holds.
    expect(await line("echo $A")).toContain("\r\n1\r\n");
    await type("exit 3");
    await expect.poll(now).toMatchObject({ state: "ended", exitCode: 3, endedWhy: "" });

    const rootFor = workspaceManager.rootFor.bind(workspaceManager);
    workspaceManager.rootFor = (whose, which) => ({ ...rootFor(whose, which), commands: "read" });
    const reading = await open();
    expect(await reading.line("echo x > b.txt; cat src/a.txt")).toMatch(/b\.txt cannot be changed: this folder can only be read here\.[^]*\r\n1\r\n|\r\n1\r\n[^]*b\.txt cannot be changed: this folder can only be read here\./);
    expect(reading.shown()).toMatch(/^This folder can only be read here\.\r\n/);
    expect(existsSync(join(folder, "b.txt"))).toBe(false);
    // With its workspace it ends, also while a line runs.
    await reading.type("sleep 60");
    await ada.call("workspaces.delete", { id: workspaceId });
    expect(ada.events.findLast((event) => event.type === "terminal.changed")).toMatchObject({ terminal: { id: reading.id, state: "ended", endedWhy: "The workspace was deleted." } });
    expect(left()).toEqual([]);
    ada.close();
  } finally { await server.stop(); }
}, 180_000);

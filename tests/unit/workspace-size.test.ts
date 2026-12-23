import { spawn } from "node:child_process";
import { chmodSync, linkSync, mkdirSync, mkdtempSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { folderBytes } from "../../packages/core/src/server/upkeep.ts";
import type { TestClient } from "../fixtures/client.ts";
import { startTestServer, type TestServer } from "../fixtures/server.ts";

/** The same on every machine: without the command sandbox. */
vi.mock(import("../../packages/core/src/workspace/sandbox-status.ts"), async (original) => ({ ...await original(), checkSandbox: async () => ({ available: false, reason: "The sandbox is off in this test." }) }));

let server: TestServer;
let ada: TestClient;
beforeAll(async () => {
  server = await startTestServer();
  ada = await server.administrator();
  const { limits } = await ada.call("server.settings", {});
  await ada.confirmed("server.updateSettings", { limits: { ...limits, workspaceBytes: 1e6 } });
}, 60_000);
afterAll(() => server.stop());
afterEach(() => { vi.restoreAllMocks(); });

const manager = () => server.core.services.workspaceManager;
const space = () => server.core.services.spaces.get(server.core.services.accounts.users()[0]?.id as string);
const made = async () => {
  const { id } = await ada.call("workspaces.create", { name: "w", kind: "scratch" });
  return { id, folder: manager().folder(space(), id), shown: async () => (await ada.call("workspaces.list", {})).find((each) => each.id === id) };
};
const overLimit = expect.stringMatching(/^This workspace holds .* over its limit of .* Delete something in it\.$/);

describe("the size of a workspace without the command sandbox", () => {
  it("counts every file, also a hidden one", async () => {
    const { id, folder, shown } = await made();
    mkdirSync(join(folder, "in"));
    for (const name of ["a", "b", "in/c"]) writeFileSync(join(folder, name), Buffer.alloc(1000));
    writeFileSync(join(folder, ".hidden"), Buffer.alloc(10));
    expect(await manager().measure(space(), id)).toBe(3010);
    expect(await shown()).toMatchObject({ bytes: 3010, problem: "" });
  });
  it("counts a file with several names once, and nothing that a link leads to", async () => {
    const { id, folder } = await made();
    writeFileSync(join(folder, "a"), Buffer.alloc(1000));
    linkSync(join(folder, "a"), join(folder, "b"));
    symlinkSync(server.dir, join(folder, "away"));
    expect(await manager().measure(space(), id)).toBe(1000);
  });
  it("says when it is over its limit, and no longer once it is below again", async () => {
    const { id, folder, shown } = await made();
    writeFileSync(join(folder, "big"), Buffer.alloc(1_200_000));
    await manager().measure(space(), id);
    expect(await shown()).toMatchObject({ bytes: 1_200_000, problem: overLimit });
    rmSync(join(folder, "big"));
    await manager().measure(space(), id);
    expect(await shown()).toMatchObject({ bytes: 0, problem: "" });
  });
  it("leaves another problem of the workspace where it is", async () => {
    const { id, shown } = await made();
    space().db.run("UPDATE workspaces SET body = ? WHERE id = ?", JSON.stringify({ ...JSON.parse(String(space().db.get("SELECT body FROM workspaces WHERE id = ?", id)?.body)), problem: "Git said: no" }), id);
    await manager().measure(space(), id);
    expect(await shown()).toMatchObject({ problem: "Git said: no" });
  });
  it("is counted after agent work, and again a minute later when there was more of it", async () => {
    // The minutes of this test pass when it says so.
    const minutes: (() => void)[] = [];
    const real = globalThis.setTimeout;
    vi.spyOn(globalThis, "setTimeout").mockImplementation(((run: (...given: unknown[]) => void, ms?: number, ...given: unknown[]) => {
      if (ms !== 60_000) return real(() => run(...given), ms);
      minutes.push(run);
      return real(() => undefined, 0);
    }) as typeof setTimeout);
    const { id, folder, shown } = await made();
    const measure = vi.spyOn(manager(), "measure");
    const counts = () => measure.mock.calls.filter(([, workspace]) => workspace === id).length;
    const conversation = await ada.call("conversations.create", { kind: "agent", workspaceId: id });
    writeFileSync(join(folder, "big"), Buffer.alloc(1_200_000));
    await ada.say(conversation.id, "one");
    await expect.poll(async () => (await shown())?.problem).toEqual(overLimit);
    await expect.poll(() => minutes.length).toBeGreaterThan(0);
    rmSync(join(folder, "big"));
    await ada.say(conversation.id, "two");
    await ada.say(conversation.id, "three");
    expect(counts()).toBe(1);
    for (const pass of minutes.splice(0)) pass();
    await expect.poll(shown).toMatchObject({ bytes: 0, problem: "" });
    expect(counts()).toBe(2);
    // Without more work nothing is counted.
    await expect.poll(() => minutes.length).toBeGreaterThan(0);
    for (const pass of minutes.splice(0)) pass();
    await new Promise((resolve) => real(resolve, 50));
    expect(counts()).toBe(2);
  });
});

describe("counting a folder that a command is changing", () => {
  it("never follows a link that takes a folder's place, and changes no rights behind it", async () => {
    const base = mkdtempSync(join(tmpdir(), "nh-size-"));
    const [root, outside] = [join(base, "root"), join(base, "outside")];
    for (const folder of [root, outside, join(root, "d")]) mkdirSync(folder);
    for (let i = 0; i < 40; i++) mkdirSync(join(root, `n${i}`));
    writeFileSync(join(root, "d/own"), "own");
    writeFileSync(join(outside, "secret"), Buffer.alloc(1000));
    symlinkSync(outside, join(base, "link"));
    const swapping = spawn(process.execPath, ["-e", `const { renameSync: move } = require("node:fs"); process.chdir(${JSON.stringify(base)}); console.log("on");
      const rest = () => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 1);
      for (;;) { move("root/d", "aside"); move("link", "root/d"); rest(); move("root/d", "link"); move("aside", "root/d"); rest(); }`], { stdio: ["ignore", "pipe", "inherit"] });
    try {
      await new Promise((resolve) => { swapping.stdout.once("data", resolve); });
      for (const rights of [0, 0o700]) {
        chmodSync(outside, rights);
        for (let run = 0; run < 200; run++) {
          expect([0, 3]).toContain((await folderBytes(root)).bytes);
          expect(statSync(outside).mode & 0o777).toBe(rights);
        }
      }
    } finally {
      const ended = new Promise((resolve) => { swapping.once("exit", resolve); });
      swapping.kill("SIGKILL");
      await ended;
      chmodSync(outside, 0o700);
      rmSync(base, { recursive: true, force: true });
    }
  });
  it("says that the count is not whole when folders are nested too deep, and closes what it opened", async () => {
    const root = mkdtempSync(join(tmpdir(), "nh-deep-"));
    writeFileSync(join(root, "a"), "own");
    // Deeper than a path can say, as a command does it: step by step.
    const deep = spawn(process.execPath, ["-e", `const { mkdirSync } = require("node:fs"); process.chdir(${JSON.stringify(root)}); for (let i = 0; i < 25; i++) { mkdirSync("${"x".repeat(200)}"); process.chdir("${"x".repeat(200)}"); }`], { stdio: "inherit" });
    await new Promise((resolve) => { deep.once("exit", resolve); });
    try { expect(await folderBytes(root)).toEqual({ bytes: 3, whole: false }); } finally { rmSync(root, { recursive: true, force: true }); }
  });
});

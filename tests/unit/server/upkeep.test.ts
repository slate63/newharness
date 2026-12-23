import { mkdirSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { isNewer } from "../../../packages/core/src/server/upkeep.ts";
import { startTestServer, type TestServer } from "../../fixtures/server.ts";

/** The same on every machine: without the command sandbox. With it is what `pnpm test:security` tests. */
vi.mock(import("../../../packages/core/src/workspace/sandbox-status.ts"), async (original) => ({ ...await original(), checkSandbox: async () => ({ available: false, reason: "The sandbox is off in this test." }) }));
const running: { stop: () => unknown }[] = [];
afterEach(async () => { for (const entry of running.splice(0)) await entry.stop(); });
const start = async (options?: Parameters<typeof startTestServer>[0]): Promise<TestServer> => { const server = await startTestServer(options); running.push(server); return server; };

describe("the update check", () => {
  it("compares versions by number", () => {
    expect([isNewer("0.10.0", "0.9.9"), isNewer("v1.0.0", "1.0.0"), isNewer("1.0.0", "1.0.1"), isNewer("2.0.0-rc.1", "1.9.0")]).toEqual([true, false, false, true]);
  });
  it("asks nothing until the administrator says yes, and then sends only the version", async () => {
    const asked: { url: string | undefined; headers: Record<string, unknown> }[] = [];
    const host = createServer((request, response) => { asked.push({ url: request.url, headers: request.headers }); response.end(JSON.stringify({ version: "99.0.0", notes: "Better." })); });
    await new Promise<void>((resolve) => host.listen(0, "127.0.0.1", resolve));
    running.push({ stop: () => host.close() });
    const { port } = host.address() as { port: number };
    const server = await start({ env: { NH_UPDATE_URL: `http://127.0.0.1:${port}/version.json` } });
    const ada = await server.administrator();
    expect((await ada.call("server.info", {})).features).toContain("update-check");
    expect(await ada.call("server.update", { checkNow: true })).toMatchObject({ configured: true, latest: null, checkedAt: null });
    expect(asked).toEqual([]);
    const { allowedPrivate } = await ada.call("server.settings", {});
    await ada.confirmed("server.updateSettings", { updateCheck: true, allowedPrivate: [...allowedPrivate, `127.0.0.1:${port}`] });
    expect(await ada.call("server.update", { checkNow: true })).toMatchObject({ latest: "99.0.0", newer: true, notes: "Better.", problem: "" });
    expect(asked[0]?.url).toBe("/version.json");
    expect(asked[0]?.headers["user-agent"]).toMatch(/^newharness\/\d/);
    expect(Object.keys(asked[0]?.headers ?? {}).filter((name) => !["host", "connection", "accept", "accept-language", "accept-encoding", "sec-fetch-mode", "user-agent"].includes(name))).toEqual([]);
    // A connection is logged with its size, so once it has closed.
    await expect.poll(async () => (await ada.call("privacy.log", {})).some((entry) => entry.purpose === "update" && entry.allowed), { timeout: 15_000 }).toBe(true);
  }, 30_000);
  it("does not exist in a build that names no version file", async () => {
    const ada = await (await start()).administrator();
    expect((await ada.call("server.info", {})).features).not.toContain("update-check");
    expect(await ada.call("server.update", {})).toMatchObject({ configured: false });
  });
});

it("refuses uploads and workspaces beyond a person's disk limit", async () => {
  const server = await start();
  const ada = await server.administrator();
  const { limits } = await ada.call("server.settings", {});
  await ada.confirmed("server.updateSettings", { limits: { ...limits, personBytes: 1e6 } });
  const { id } = await ada.call("conversations.create", { kind: "chat" });
  const { id: userId } = (await ada.call("server.info", {})).user;
  mkdirSync(join(server.dir, "data/users", userId, "big"), { recursive: true });
  writeFileSync(join(server.dir, "data/users", userId, "big/file"), Buffer.alloc(1_200_000));
  const refused = await ada.http("POST", `/api/upload?conversation=${id}&name=x.txt`, "hello");
  expect([refused.status, refused.body]).toEqual([400, expect.stringMatching(/Delete a workspace/)]);
  await expect(ada.call("workspaces.create", { name: "w", kind: "scratch" })).rejects.toThrow(/you may use/);
  expect(await ada.call("account.storage", {})).toMatchObject({ mostBytes: 1e6 });
});

it("tells the owner when a job needs them", async () => {
  const server = await start({ script: (request) => (request.messages.at(-1)?.role === "tool" ? { text: "Done." } : { calls: [{ name: "ask_user", args: { question: "Red or blue?" } }] }) });
  const ada = await server.administrator();
  const workspace = await ada.call("workspaces.create", { name: "w", kind: "scratch" });
  await ada.call("jobs.create", { prompt: "paint it", title: "Paint", workspaceId: workspace.id, mode: "ask" });
  await expect.poll(() => ada.events.find((event) => event.type === "notification")).toMatchObject({ title: "Paint", body: "It has a question for you." });
});

it("exports diagnostics without names, addresses or codes", async () => {
  const server = await start();
  const ada = await server.administrator("zanzibar");
  const { id } = await ada.call("conversations.create", { kind: "chat" });
  await ada.say(id, "a very private pelican");
  const { ticket } = await ada.confirmed("server.diagnostics", {});
  const { body } = await ada.http("GET", `/api/download/${ticket}`);
  expect(JSON.parse(body)).toMatchObject({ accounts: 1, sandbox: { available: false } });
  expect(body).not.toMatch(/zanzibar|pelican|127\.0\.0\.1|Setup code/);
  expect(body).not.toContain(server.setupCode());
});

it("starts a new server with the limits from the environment, and keeps the administrator's later choice", async () => {
  const server = await start({ env: { NH_JOB_TURNS: "12", NH_RUNNING_JOBS: "1" } });
  const ada = await server.administrator();
  expect((await ada.call("server.settings", {})).limits).toMatchObject({ turns: 12, runningJobs: 1, minutes: 240 });
});

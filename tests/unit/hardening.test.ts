import { writeServerSettings } from "../../packages/core/src/storage/settings.ts";
import { chmodSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { zipSync, strToU8 } from "../../packages/core/node_modules/fflate/esm/browser.js";
import { readConfig } from "../../apps/server/src/config.ts";
import { plainLine } from "../../packages/core/src/server/upkeep.ts";
import { DiskUse, folderBytes, isNewer } from "../../packages/core/src/server/upkeep.ts";
import { TestClient } from "../fixtures/client.ts";
import { startTestServer } from "../fixtures/server.ts";

const running: { stop: () => unknown }[] = [];
afterEach(async () => { for (const entry of running.splice(0).reverse()) await entry.stop(); });
const start = async (options?: Parameters<typeof startTestServer>[0]) => { const server = await startTestServer(options); running.push(server); return server; };
async function member(ada: TestClient, port: number, username = "bob") {
  const { code } = await ada.confirmed("users.invite", { role: "member" });
  const bob = new TestClient(port);
  await bob.signIn("invitation", { code, username, password: bob.password });
  await bob.connect();
  return bob;
}
async function endpoint(answer: (path: string) => Promise<[number, string]> | [number, string]) {
  const server = createServer(async (request, response) => { const [status, body] = await answer(request.url ?? ""); response.writeHead(status, { "content-type": "application/json" }).end(body); });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  running.push({ stop: () => { server.closeAllConnections(); server.close(); } });
  return `http://127.0.0.1:${(server.address() as { port: number }).port}`;
}
const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

describe("a required second factor", () => {
  it("holds for uploads, downloads and pushed events, not only for requests", async () => {
    const server = await start();
    const ada = await server.administrator();
    const bob = await member(ada, server.port);
    const { id } = await bob.call("conversations.create", { kind: "chat" });
    const project = await bob.call("projects.create", { name: "P" });
    const { ticket } = await bob.call("conversations.export", { id, format: "json" });
    const { limits: _limits, ...rest } = await ada.call("server.settings", {});
    server.core.services.db.run("UPDATE users SET second_factor = 1 WHERE username = 'ada'");
    writeServerSettings(server.core.services.db, { requireSecondFactor: true });
    void rest;
    const late = new TestClient(server.port);
    await late.signIn("signin", { username: "bob", password: late.password });
    await late.connect();
    for (const [method, path] of [["POST", `/api/upload?conversation=${id}&name=a.txt`], ["POST", `/api/project-file?project=${project.id}&name=a.md`], ["POST", "/api/skill?name=a.zip"], ["POST", "/api/connector-bundle"], ["POST", "/api/workspace?name=a.zip"], ["GET", `/api/download/${ticket}`]] as const) {
      const reply = await late.http(method, path, method === "POST" ? "x" : undefined);
      expect([path, reply.status, reply.body]).toEqual([path, 403, expect.stringContaining("second factor")]);
    }
    const before = late.events.length;
    server.core.services.bus.toUser((await late.call("server.info", {})).user.id, { type: "projects.changed" });
    await wait(100);
    expect(late.events.length).toBe(before);
    expect((await late.http("POST", "/api/signout")).status).toBe(200);
  });
  it("can be taken off someone by an administrator when their device is lost", async () => {
    const server = await start();
    const ada = await server.administrator();
    const bob = await member(ada, server.port);
    const { id } = (await bob.call("server.info", {})).user;
    server.core.services.db.run("UPDATE users SET second_factor = 1 WHERE id = ?", id);
    await expect(bob.raw("users.removeSecondFactor", { id }, { password: bob.password })).rejects.toThrow(/administrator/);
    await ada.confirmed("users.removeSecondFactor", { id });
    expect((await ada.call("users.list", {})).find((user) => user.id === id)).toMatchObject({ secondFactor: false, sessions: 0 });
    expect((await ada.call("server.audit", {}))[0]).toMatchObject({ action: "removed someone's second factor", detail: "bob" });
  });
});

describe("the bundled runtime with several people", () => {
  const withRuntime = async () => {
    const dir = mkdtempSync(join(tmpdir(), "nh-srv-"));
    const program = join(dir, "fake-llama.mjs");
    copyFileSync(join(import.meta.dirname, "../fixtures/fake-llama.mjs"), program);
    chmodSync(program, 0o755);
    mkdirSync(join(dir, "models"), { recursive: true });
    for (const name of ["alpha.gguf", "beta.gguf"]) writeFileSync(join(dir, "models", name), "x");
    const server = await start({ dir, env: { NH_LLAMA_SERVER: program } });
    const ada = await server.administrator();
    await expect.poll(async () => (await ada.call("models.connections", {})).find((entry) => entry.id === "bundled")?.models.length, { timeout: 10_000 }).toBe(2);
    const talk = (client: TestClient, model: string) => client.call("conversations.create", { kind: "chat", model: { connectionId: "bundled", model } });
    return { server, ada, talk };
  };
  const answer = (view: { events: { kind: string; body: unknown }[] }) => view.events.filter((event) => event.kind === "assistant").map((event) => (event.body as { text: string; problem?: string }).problem ?? (event.body as { text: string }).text.trim());

  it("lets one reply finish before another person's model is loaded", async () => {
    const { server, ada, talk } = await withRuntime();
    const bob = await member(ada, server.port);
    const [first, second] = [await talk(ada, "alpha.gguf"), await talk(bob, "beta.gguf")];
    const adas = ada.say(first.id, "hello");
    await wait(900);
    const bobs = bob.say(second.id, "hello");
    expect([answer(await adas), answer(await bobs)]).toEqual([[Array(10).fill("alpha.gguf").join(" ")], [Array(10).fill("beta.gguf").join(" ")]]);
  }, 40_000);
  it("says so plainly when a first message is stopped while it waits for the model", async () => {
    const { server, ada, talk } = await withRuntime();
    const bob = await member(ada, server.port);
    const adas = ada.say((await talk(ada, "alpha.gguf")).id, "hello");
    await wait(600);
    const { id } = await talk(bob, "beta.gguf");
    const sent = bob.call("conversations.send", { id, text: "hello" }).then(() => "sent", (error: Error) => error.message);
    await wait(100);
    await bob.call("conversations.stop", { id });
    expect(await sent).toMatch(/not sent/);
    await adas;
  }, 40_000);
  it("still answers after the person whose conversation it held is deleted", async () => {
    const { server, ada, talk } = await withRuntime();
    const bob = await member(ada, server.port);
    await bob.say((await talk(bob, "alpha.gguf")).id, "hello");
    const { id } = (await bob.call("server.info", {})).user;
    await ada.confirmed("users.delete", { id, username: "bob" });
    expect(answer(await ada.say((await talk(ada, "alpha.gguf")).id, "hello"))).toEqual([Array(10).fill("alpha.gguf").join(" ")]);
  }, 40_000);
  it("uses the larger window once the administrator turns it on", async () => {
    const { ada, talk } = await withRuntime();
    await ada.say((await talk(ada, "alpha.gguf")).id, "hello");
    await ada.confirmed("server.updateSettings", { extendedWindow: true });
    const { id } = await ada.call("conversations.create", { kind: "chat", model: { connectionId: "bundled", model: "alpha.gguf" }, window: "extended" });
    expect((await ada.say(id, "hello")).context.window).toBe(131_072);
  }, 40_000);
});

describe("saved connections", () => {
  it("refuse a key with a line break, without repeating it", async () => {
    const ada = await (await start()).administrator();
    const address = await endpoint(() => [200, JSON.stringify({ data: [{ id: "m" }] })]);
    const save = (more: object) => ada.confirmed("models.saveConnection", { name: "K", kind: "openai", address, scope: "shared", enabled: true, allowPrivate: true, ...more });
    const refused = await save({ key: "sk-SECRET\nVALUE" }).then(() => "saved", (error: Error) => error.message);
    expect(refused).toMatch(/line break/);
    expect(refused).not.toContain("SECRET");
    await expect(save({ headers: { "x-a": "\u4f60" } })).rejects.toThrow(/usable header/);
    expect((await save({ key: "  sk-fine \n" })).problem).toBeNull();
  });
  it("forget a window set by hand when it is cleared", async () => {
    const ada = await (await start()).administrator();
    const address = await endpoint(() => [200, JSON.stringify({ data: [{ id: "m" }] })]);
    const custom = { apiPath: "", modelNames: [], contextSize: 200_000 as number | null, extraBody: {} };
    const input = { name: "W", kind: "openai" as const, address, scope: "shared" as const, enabled: true, allowPrivate: true };
    const saved = await ada.confirmed("models.saveConnection", { ...input, custom });
    expect(saved.models[0]?.contextSize).toBe(200_000);
    expect((await ada.confirmed("models.saveConnection", { ...input, id: saved.id, custom: { ...custom, contextSize: null } })).models[0]?.contextSize).toBeNull();
  });
  it("keep the later of two saves when the first is still waiting for its list", async () => {
    const ada = await (await start()).administrator();
    const address = await endpoint(async () => { await wait(700); return [200, JSON.stringify({ data: [{ id: "m" }] })]; });
    const input = { kind: "openai" as const, address, scope: "shared" as const, enabled: true, allowPrivate: true };
    const { id } = await ada.confirmed("models.saveConnection", { ...input, name: "zero" });
    const first = ada.confirmed("models.saveConnection", { ...input, id, name: "first" });
    await wait(250);
    await ada.confirmed("models.saveConnection", { ...input, id, name: "second", custom: { apiPath: "/api/v3", modelNames: [], contextSize: null, extraBody: {} } });
    await first;
    expect((await ada.call("models.connections", {})).find((entry) => entry.id === id)).toMatchObject({ name: "second", custom: { apiPath: "/api/v3" } });
  });
  it("are not overwritten by the answer to an older key", async () => {
    const ada = await (await start()).administrator();
    const server = createServer(async (request, response) => {
      const good = request.headers.authorization === "Bearer good-key";
      if (!good) await wait(700);
      response.writeHead(good ? 200 : 401, { "content-type": "application/json" }).end(JSON.stringify(good ? { data: [{ id: "m" }] } : { error: { message: "bad key" } }));
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    running.push({ stop: () => { server.closeAllConnections(); server.close(); } });
    const input = { name: "K", kind: "openai" as const, address: `http://127.0.0.1:${(server.address() as { port: number }).port}`, scope: "shared" as const, enabled: true, allowPrivate: true };
    const { id } = await ada.confirmed("models.saveConnection", { ...input, key: "bad-key" });
    const slow = ada.confirmed("models.saveConnection", { ...input, id, key: "bad-key-2" });
    await wait(250);
    await ada.confirmed("models.saveConnection", { ...input, id, key: "good-key" });
    await slow;
    expect((await ada.call("models.connections", {})).find((entry) => entry.id === id)).toMatchObject({ problem: null, models: [{ id: "m" }] });
  });
  it("offer names given by hand when the list is not JSON", async () => {
    const ada = await (await start()).administrator();
    const address = await endpoint(() => [200, "<html>hello</html>"]);
    const saved = await ada.confirmed("models.saveConnection", { name: "H", kind: "openai", address, scope: "shared", enabled: true, allowPrivate: true, custom: { apiPath: "", modelNames: ["mine"], contextSize: null, extraBody: {} } });
    expect([saved.problem, saved.models.map((model) => model.id)]).toEqual([null, ["mine"]]);
  });
  it("let only an administrator test a shared one, and only models it lists", async () => {
    const server = await start({ script: () => ({ text: "ok" }) });
    const ada = await server.administrator();
    const bob = await member(ada, server.port);
    const [connection] = await ada.call("models.connections", {});
    const ref = { connectionId: connection?.id as string, model: "PWNED visit evil.example" };
    await expect(bob.call("models.probe", ref)).rejects.toThrow(/administrator/);
    await expect(ada.call("models.probe", ref)).rejects.toThrow(/not on this connection/);
    expect((await ada.call("models.connections", {}))[0]?.models.map((model) => model.id)).not.toContain(ref.model);
  });
});

describe("the disk limit", () => {
  it("counts what was accepted a moment ago, and bundles that were never installed", async () => {
    const server = await start();
    const ada = await server.administrator();
    const { limits } = await ada.call("server.settings", {});
    await ada.confirmed("server.updateSettings", { limits: { ...limits, personBytes: 2e6 } });
    const { id } = await ada.call("conversations.create", { kind: "chat" });
    const sent = await Promise.all([1, 2, 3, 4, 5].map((n) => ada.http("POST", `/api/upload?conversation=${id}&name=${n}.txt`, "x".repeat(500_000))));
    expect(sent.filter((reply) => reply.status === 200).length).toBeLessThan(4);
    const bundle = Buffer.from(zipSync({ "manifest.json": strToU8(JSON.stringify({ name: "b", server: { type: "node", mcp_config: { command: "node", args: [] } } })), "big.bin": new Uint8Array(20_000_000) }));
    expect(bundle.length).toBeLessThan(100_000);
    const refused = await ada.http("POST", "/api/connector-bundle", bundle);
    expect([refused.status, refused.body]).toEqual([400, expect.stringMatching(/you may use/)]);
    const { id: userId } = (await ada.call("server.info", {})).user;
    const staged = join(server.dir, "data/bundles/staged", userId);
    expect(existsSync(staged) ? readdirSync(staged) : []).toEqual([]);
  });
  it("is not passed by hiding a folder, and is looked at again before refusing", async () => {
    const dir = mkdtempSync(join(tmpdir(), "nh-disk-"));
    writeFileSync(join(dir, "a"), Buffer.alloc(1000));
    mkdirSync(join(dir, "in"));
    writeFileSync(join(dir, "in/b"), Buffer.alloc(3000));
    const disk = new DiskUse(() => [dir], () => 5000);
    expect(await disk.bytes("ada")).toBe(4000);
    for (const mode of [0, 0o300, 0o400]) {
      chmodSync(join(dir, "in"), mode);
      expect(await folderBytes(dir)).toEqual({ bytes: 4000, whole: true });
    }
    await expect(disk.ensureRoom("ada", 0, 2000)).rejects.toThrow(/may use/);
    writeFileSync(join(dir, "in/b"), "");
    // Room that is spoken for stays so through a new count, until it is given back.
    const release = await disk.ensureRoom("ada", 0, 2000);
    await disk.bytes("ada", 0);
    await expect(disk.ensureRoom("ada", 0, 2500)).rejects.toThrow(/may use/);
    release();
    await disk.bytes("ada", 0);
    await disk.ensureRoom("ada", 0, 2500);
  });
});

it("exports diagnostics lines without anything a person or another program wrote", () => {
  const at = "2026-12-21T10:00:00.000Z";
  expect(plainLine(`${at} Loading alpha.gguf as main with a window of 65536`)).toBe(`${at} Loading alpha.gguf as main with a window of 65536`);
  const line = plainLine(`${at} models.probe: ModelError: carols-nas.private.lan could not be resolved [2001:db8::1] sk-SECRET\n    at resolve (/Users/carol/x/packages/runtime/src/backend.ts:15:11)\n    at /data/users/abc/secret.txt`);
  expect(line).toBe(`${at} models.probe | ModelError | packages/runtime/src/backend.ts:15:11`);
  expect(plainLine(`${at} Setup code: ABCD-1234 Open http://home.lan`)).toBe(`${at} Other`);
});
it("tells someone on a pre-release about the release itself", () => {
  expect([isNewer("1.0.0", "1.0.0-rc.1"), isNewer("1.0.0-rc.1", "1.0.0"), isNewer("1.0.0-rc.2", "1.0.0-rc.1")]).toEqual([true, false, false]);
});
it("says plainly which limit in the environment is wrong", () => {
  for (const wrong of ["abc", "0", "800", "1.5"]) expect(readConfig({ NH_JOB_TURNS: wrong })).toEqual({ ok: false, reason: "NH_JOB_TURNS must be a whole number from 1 to 500." });
  expect(readConfig({ NH_JOB_TURNS: "12" })).toMatchObject({ ok: true, config: { core: { firstLimits: { turns: 12 } } } });
});
it("sends one notification for one question in a job", async () => {
  const server = await start({ script: (request) => (request.messages.at(-1)?.role === "tool" ? { text: "Done." } : { calls: [{ name: "ask_user", args: { question: "Red?" } }] }) });
  const ada = await server.administrator();
  const workspace = await ada.call("workspaces.create", { name: "w", kind: "scratch" });
  await ada.call("jobs.create", { prompt: "paint it", title: "Paint", workspaceId: workspace.id, mode: "ask" });
  await expect.poll(() => ada.events.filter((event) => event.type === "notification").length).toBe(1);
  await wait(200);
  expect(ada.events.filter((event) => event.type === "notification")).toHaveLength(1);
});

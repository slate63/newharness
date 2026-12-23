import { existsSync, mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { TestClient } from "../../fixtures/client.ts";
import { FakeModel } from "../../fixtures/fake-model.ts";
import { startTestServer, type TestServer } from "../../fixtures/server.ts";

const running: TestServer[] = [];
afterEach(async () => { for (const server of running.splice(0)) await server.stop(); });
const start = async (options: Parameters<typeof startTestServer>[0]) => { const server = await startTestServer(options); running.push(server); return server; };
const engine = { connectionId: "bundled", model: "alpha.gguf" };

/** A server as an earlier version left it: a chat, a job and a schedule on the engine that was part of it, and its files. */
async function earlier(options: { otherModel: boolean; neverHadAddress?: boolean }) {
  const dir = mkdtempSync(join(tmpdir(), "nh-srv-"));
  const models = join(dir, "models");
  mkdirSync(models);
  writeFileSync(join(models, "alpha.gguf"), "weights");
  const server = await startTestServer({ dir, script: () => ({ text: "From before." }) });
  const ada = await server.administrator();
  const { id } = await ada.call("conversations.create", { kind: "chat" });
  await ada.say(id, "hello");
  const unused = await ada.call("conversations.create", { kind: "chat" });
  const workspace = await ada.call("workspaces.create", { name: "w", kind: "scratch" });
  const job = await ada.call("jobs.create", { prompt: "do it", workspaceId: workspace.id, mode: "ask" });
  await expect.poll(async () => (await ada.call("jobs.list", {}))[0]?.state).toBe("finished");
  const schedule = await ada.call("schedules.save", { name: "Nightly", prompt: "x", workspaceId: workspace.id, mode: "ask", enabled: false, cron: "0 0 * * *", timeZone: "UTC" });
  const { user } = await ada.call("server.info", {});
  ada.close();

  const { db, spaces } = server.core.services;
  const { db: own, folder } = spaces.get(user.id);
  for (const table of ["conversations", "events", "schedules"]) {
    for (const row of own.all(`SELECT id, body FROM ${table}`)) {
      const body = JSON.parse(String(row.body)) as { model?: unknown };
      if (typeof body.model === "object") own.run(`UPDATE ${table} SET body = ? WHERE id = ?`, JSON.stringify({ ...body, model: engine }), String(row.id));
    }
  }
  own.run("UPDATE jobs SET state = 'running'");
  const event = own.get("SELECT head FROM conversations WHERE id = ?", job.conversationId);
  own.run("UPDATE conversations SET head = (SELECT parent_id FROM events WHERE id = ?) WHERE id = ?", String(event?.head), job.conversationId);
  const connection = JSON.stringify({ name: "Bundled runtime", kind: "bundled", address: "", enabled: true, machineMemoryBytes: null, models: [], problem: null });
  if (!options.otherModel) db.run("DELETE FROM connections");
  if (options.neverHadAddress) db.run("DELETE FROM settings WHERE name = 'first-model'");
  for (const tables of [db, own]) tables.run("INSERT INTO connections VALUES ('bundled', 1, '', '', ?)", connection);
  db.run("UPDATE settings SET value = ? WHERE name = 'roles'", JSON.stringify({ main: engine, utility: engine, embedding: engine }));
  db.run("CREATE TABLE downloads (id TEXT PRIMARY KEY, body TEXT NOT NULL)");
  db.run("INSERT INTO downloads VALUES ('d', '{}')");
  for (const later of ["api_keys", "web_use", "offered_folders", "notice_waiting", "notice_devices", "start_addresses"]) db.run(`DROP TABLE ${later}`);
  db.run("DELETE FROM schema_version WHERE version > 1");
  db.run('INSERT INTO connection_log (at, user_id, "user", purpose, host, port, allowed, reason, bytes_up, bytes_down) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)', "2026-01-01T00:00:00.000Z", user.id, "ada", "download", "huggingface.co", 443, 1, "", 1, 1);
  const state = join(folder, "conversations", id, "0123456789abcdef.prompt-state");
  mkdirSync(join(folder, "conversations", id), { recursive: true });
  writeFileSync(state, "what was said");
  const work = join(dir, "data/run/states");
  mkdirSync(work, { recursive: true });
  writeFileSync(join(work, "0.bin"), "what was said");
  await server.stop();
  const env = { NH_MODELS_DIR: models, NH_LLAMA_SERVER: "/opt/llama/llama-server" };
  const signIn = async (next: TestServer) => {
    const client = new TestClient(next.port);
    await client.signIn("signin", { username: "ada", password: client.password });
    await client.connect();
    return client;
  };
  return { dir, models, env, modelPort: server.modelPort, id, unused: unused.id, jobId: job.id, schedule, state, user, signIn };
}
const texts = (view: { events: { kind: string; body: unknown }[] }) => view.events.filter((event) => event.kind === "assistant").map((event) => (event.body as { text: string }).text);

describe("a server that used the engine of an earlier version", () => {
  it("goes on with a connected model", async () => {
    const before = await earlier({ otherModel: true });
    const server = await start({ dir: before.dir, env: before.env, modelPort: before.modelPort, script: () => ({ text: "From now." }) });
    const ada = await before.signIn(server);
    const connections = await ada.call("models.connections", {});
    expect(connections.map((entry) => entry.kind)).toEqual(["llamacpp"]);
    const model = { connectionId: connections[0]?.id, model: "fake-model" };
    await expect.poll(() => ada.call("models.roles", {})).toEqual({ main: model, utility: null, embedding: null });

    expect(texts(await ada.call("conversations.open", { id: before.id }))).toEqual(["From before."]);
    const view = await ada.say(before.id, "and now?");
    expect(texts(view)).toEqual(["From before.", "From now."]);
    expect(view.conversation.model).toEqual(model);
    expect(view.events.findLast((event) => event.kind === "prefix")?.body).toMatchObject({ reason: "model", model });
    // The model that took over was told what was said before.
    expect(JSON.stringify(server.model.requests.at(-1)?.messages)).toMatch(/hello.*From before.*and now/);
    expect(texts(await ada.say(before.unused, "first words"))).toEqual(["From now."]);

    await expect.poll(async () => (await ada.call("jobs.list", {}))[0], { timeout: 10_000 }).toMatchObject({ state: "finished", summary: "From now." });
    expect((await ada.call("schedules.list", {}))[0]).toMatchObject({ id: before.schedule.id, model: null });

    expect([existsSync(before.state), existsSync(join(before.dir, "data/run")), existsSync(join(before.models, "alpha.gguf"))]).toEqual([false, false, true]);
    expect(server.core.services.db.tables()).not.toContain("downloads");
    expect((await ada.call("privacy.log", {})).some((entry) => entry.purpose === "download")).toBe(true);
    ada.close();
  }, 40_000);

  it("says plainly that a model is needed when there is none, and goes on once there is", async () => {
    const before = await earlier({ otherModel: false });
    const first = await start({ dir: before.dir, env: before.env });
    const ada = await before.signIn(first);
    expect((await ada.call("server.info", {})).modelReady).toBe(false);
    expect(texts(await ada.call("conversations.open", { id: before.id }))).toEqual(["From before."]);
    await expect(ada.call("conversations.send", { id: before.id, text: "and now?" })).rejects.toThrow(/Add a model in Settings/);
    expect((await ada.call("conversations.open", { id: before.id })).conversation.activity).toBe("idle");
    const job = async () => (await ada.call("jobs.list", {}))[0];
    await expect.poll(job, { timeout: 10_000 }).toMatchObject({ state: "failed", problem: expect.stringMatching(/Add a model in Settings/) });
    await ada.confirmed("models.saveConnection", { name: "Mine", kind: "llamacpp", address: `http://127.0.0.1:${first.modelPort}`, scope: "shared", enabled: true, allowPrivate: true });
    expect(texts(await ada.say(before.id, "and now?"))).toEqual(["From before.", "Hello."]);
    await ada.call("jobs.resume", { id: before.jobId });
    await expect.poll(job, { timeout: 10_000 }).toMatchObject({ state: "finished", summary: "Hello." });
    ada.close();
  }, 40_000);

  it("keeps jobs waiting while the first model program is still being asked", async () => {
    const before = await earlier({ otherModel: false, neverHadAddress: true });
    const model = new FakeModel(() => ({ text: "From now." }));
    model.listingMs = 1500;
    const server = await start({ dir: before.dir, model });
    const ada = await before.signIn(server);
    const { id } = await ada.call("workspaces.create", { name: "w2", kind: "scratch" });
    await expect.poll(async () => (await ada.call("jobs.list", {})).map((job) => [job.state, job.summary]), { timeout: 10_000 }).toEqual([["finished", "From now."]]);
    const next = await ada.call("jobs.create", { prompt: "and this", workspaceId: id, mode: "ask" });
    await expect.poll(async () => (await ada.call("jobs.list", {})).find((job) => job.id === next.id)?.state, { timeout: 10_000 }).toBe("finished");
    ada.close();
  }, 40_000);

  it("records which model took over before that model summarises", async () => {
    const before = await earlier({ otherModel: true });
    const server = await start({ dir: before.dir, modelPort: before.modelPort, script: () => ({ text: "A summary." }) });
    const ada = await before.signIn(server);
    await ada.call("conversations.compact", { id: before.id });
    const { events, conversation } = await ada.call("conversations.open", { id: before.id });
    const prefixes = events.filter((event) => event.kind === "prefix").map((event) => event.body as { reason: string; model: { model: string } });
    expect(prefixes.map(({ reason, model }) => [reason, model.model])).toEqual([["start", "alpha.gguf"], ["model", "fake-model"], ["compaction", "fake-model"]]);
    expect(conversation.model.model).toBe("fake-model");
    ada.close();
  }, 40_000);

  it("leaves the engine's old folder alone where the server's own sockets are in it", async () => {
    // A short path, because the name of a socket may not be long.
    const dir = mkdtempSync(join(tmpdir(), "u-"));
    const sockets = join(dir, "data/run");
    mkdirSync(sockets, { recursive: true });
    const server = await start({ dir, env: { NH_RUN_DIR: sockets } });
    const ada = await server.administrator();
    const { id } = await ada.call("conversations.create", { kind: "chat" });
    expect(texts(await ada.say(id, "hello"))).toEqual(["Hello."]);
    expect(existsSync(join(sockets, "egress.sock"))).toBe(true);
    ada.close();
  }, 20_000);
});

import { createServer, connect, type Socket } from "node:net";
import { existsSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Database, DatabaseError, Store } from "../../../packages/core/src/storage/database.ts";
import { Embedder } from "../../../packages/core/src/knowledge/embedder.ts";
import { createDatabaseServer } from "../../../packages/nethelper/src/database.ts";
import { TestClient } from "../../fixtures/client.ts";
import { startTestServer, type TestServer } from "../../fixtures/server.ts";

const running: TestServer[] = [];
afterEach(async () => { vi.restoreAllMocks(); await Promise.all(running.splice(0).map((server) => server.stop())); });
async function start(options?: Parameters<typeof startTestServer>[0]) {
  const server = await startTestServer(options);
  running.push(server);
  return { server, ada: await server.administrator() };
}
const away = () => new DatabaseError("The connection to the database was lost.", "unreachable");
/** Makes the first statement that fits fail, as a lost connection does. */
function failOnce(fits: (sql: string, values: unknown[]) => boolean): () => boolean {
  const real = Database.prototype.run;
  let done = false;
  vi.spyOn(Database.prototype, "run").mockImplementation(function (this: Database, sql, ...values) {
    if (!done && fits(sql, values)) { done = true; throw away(); }
    return real.call(this, sql, ...values);
  });
  return () => done;
}
const wait = (ms: number) => new Promise((done) => { setTimeout(done, ms); });

describe("when a statement fails", () => {
  it("a deletion that broke off can be repeated, and nobody else is held up", async () => {
    const { server, ada } = await start();
    const { code } = await ada.confirmed("users.invite", { role: "member" });
    const bob = new TestClient(server.port);
    await bob.signIn("invitation", { code, username: "bob", password: bob.password });
    await bob.connect();
    const { id } = (await bob.call("server.info", {})).user;
    const spy = vi.spyOn(Store.prototype, "removeUser").mockImplementationOnce(() => { throw new DatabaseError("canceling statement due to lock timeout", "55P03"); });
    await expect(ada.confirmed("users.delete", { id, username: "bob" })).rejects.toThrow(/busy.*backup/);
    expect(await ada.call("users.list", {})).toHaveLength(2);
    const workspace = await ada.call("workspaces.create", { name: "w", kind: "scratch" });
    const job = await ada.call("jobs.create", { prompt: "go on", workspaceId: workspace.id, mode: "ask" });
    await expect.poll(async () => (await ada.call("jobs.list", {})).find((entry) => entry.id === job.id)?.state).toBe("finished");
    await ada.confirmed("users.delete", { id, username: "bob" });
    expect(spy).toHaveBeenCalledTimes(2);
    expect(await ada.call("users.list", {})).toHaveLength(1);
  });
  it("a job goes on by itself when the connection was lost for a moment", async () => {
    const { ada } = await start({ script: () => ({ text: "All done." }) });
    const workspace = await ada.call("workspaces.create", { name: "w", kind: "scratch" });
    const failed = failOnce((sql, values) => /INSERT INTO events/.test(sql) && values.includes("assistant"));
    const job = await ada.call("jobs.create", { prompt: "work", workspaceId: workspace.id, mode: "ask" });
    await expect.poll(failed).toBe(true);
    await expect.poll(async () => (await ada.call("jobs.list", {})).find((entry) => entry.id === job.id)?.state, { timeout: 25_000 }).toBe("finished");
  }, 40_000);
  it("a job whose start could not be written is not left behind, blocking others", async () => {
    const { ada } = await start({ script: () => ({ text: "All done." }) });
    const workspace = await ada.call("workspaces.create", { name: "w", kind: "scratch" });
    const failed = failOnce((sql, values) => /INSERT INTO job_events/.test(sql) && values.some((value) => String(value).includes("running")));
    await ada.call("jobs.create", { prompt: "first", workspaceId: workspace.id, mode: "ask" }).catch(() => undefined);
    expect(failed()).toBe(true);
    await ada.call("jobs.create", { prompt: "second", workspaceId: workspace.id, mode: "ask" });
    await expect.poll(async () => (await ada.call("jobs.list", {})).map((entry) => entry.state), { timeout: 25_000 }).toEqual(["finished", "finished"]);
  }, 40_000);
  it("a reply made again does not leave the conversation busy", async () => {
    const { ada } = await start();
    const { id } = await ada.call("conversations.create", { kind: "chat" });
    const view = await ada.say(id, "hello");
    const question = view.events.find((event) => event.kind === "user")?.id as string;
    let left = 2;
    const real = Database.prototype.run;
    vi.spyOn(Database.prototype, "run").mockImplementation(function (this: Database, sql, ...values) {
      if (left && /UPDATE conversations SET head/.test(sql)) { left--; throw away(); }
      return real.call(this, sql, ...values);
    });
    await expect(ada.call("conversations.regenerate", { id, eventId: question })).rejects.toThrow(/database/);
    expect(left).toBe(0);
    expect((await ada.say(id, "and now?")).events.at(-1)?.kind).toBe("assistant");
  });
});

describe("while a model is asked", () => {
  const useEmbeddings = async (client: TestClient, model = "fake-embed") => { const [connection] = await client.call("models.connections", {}); await client.call("models.setRoles", { embedding: { connectionId: connection?.id as string, model } }); };
  /** Holds the next question to the embedding model until released. */
  const hold = (use: string) => {
    const real = Embedder.prototype.embed;
    let release = () => {};
    const gate = new Promise<void>((done) => { release = done; });
    let asked = false;
    vi.spyOn(Embedder.prototype, "embed").mockImplementation(async function (this: Embedder, userId, texts, how, signal) {
      if (how === use) { asked = true; await gate; }
      return real.call(this, userId, texts, how, signal);
    });
    return { release, asked: () => asked };
  };
  it("the embedding model can change without an endless loop", async () => {
    const { server, ada } = await start();
    await useEmbeddings(ada);
    const { id } = await ada.call("projects.create", { name: "P" });
    const held = hold("passage");
    await ada.http("POST", `/api/project-file?project=${id}&name=a.md`, "words ".repeat(20_000));
    await expect.poll(held.asked).toBe(true);
    await useEmbeddings(ada, "fake-model");
    held.release();
    const space = server.core.services.spaces.get((await ada.call("server.info", {})).user.id);
    await expect.poll(() => space.db.all("SELECT DISTINCT embedding_model FROM passages").map((row) => row.embedding_model)).toEqual(["fake-model"]);
    expect((await ada.http("GET", "/health")).status).toBe(200);
  });
  it("a memory deleted meanwhile stays out of the conversation", async () => {
    const { server, ada } = await start();
    await useEmbeddings(ada);
    const { memories, spaces } = server.core.services;
    const space = spaces.get((await ada.call("server.info", {})).user.id);
    const [gone, kept] = [memories.add(space, "The user is allergic to nuts", null), memories.add(space, "The user likes walnuts and tea", null)];
    const held = hold("query");
    const background = memories.background(space, null, false, "nuts");
    await expect.poll(held.asked).toBe(true);
    memories.delete(space, gone.id);
    held.release();
    const text = JSON.stringify(await background);
    expect(text).toContain(kept.text);
    expect(text).not.toContain("allergic");
  });
  it("a file removed meanwhile does not break a search", async () => {
    const { server, ada } = await start();
    const { id } = await ada.call("projects.create", { name: "P" });
    const add = async (name: string) => JSON.parse((await ada.http("POST", `/api/project-file?project=${id}&name=${name}`, "The pelican eats fish.")).body) as { id: string };
    const first = await add("a.md");
    await add("b.md");
    await useEmbeddings(ada);
    const { projects, spaces } = server.core.services;
    const space = spaces.get((await ada.call("server.info", {})).user.id);
    const held = hold("query");
    const search = projects.search(space, id, "pelican");
    await expect.poll(held.asked).toBe(true);
    projects.removeFile(space, id, first.id);
    held.release();
    expect((await search).map((passage) => passage.file)).toEqual(["b.md"]);
  });
  it("a project deleted while a file is read does not get its folder back", async () => {
    const { server, ada } = await start();
    const { id } = await ada.call("projects.create", { name: "P" });
    const { projects, spaces } = server.core.services;
    const space = spaces.get((await ada.call("server.info", {})).user.id);
    const adding = projects.addFile(space, id, "late.md", Buffer.from("secret"));
    projects.delete(space, id);
    await expect(adding).rejects.toThrow(/no longer exists/);
    expect(existsSync(join(space.folder, "projects", id))).toBe(false);
  });
});

describe("the helper's way to the database", () => {
  const open = async (server: ReturnType<typeof createServer>) => { await new Promise<void>((done) => { server.listen(0, "127.0.0.1", done); }); return (server.address() as { port: number }).port; };
  const way = async (port: number) => {
    const records: { allowed: boolean }[] = [];
    const lines: string[] = [];
    const path = join(mkdtempSync(join(tmpdir(), "db-")), "s");
    const server = createDatabaseServer({ host: "127.0.0.1", port }, (entry) => records.push(entry), (line) => lines.push(line));
    await new Promise<void>((done) => { server.listen(path, done); });
    return { path, records, lines, server };
  };
  const once = (path: string) => new Promise<void>((done) => { const client = connect(path); client.on("error", () => {}); client.once("close", () => done()); client.resume(); });
  it("notes a server that ends every connection only once", async () => {
    const refusing = createServer((socket) => { socket.on("error", () => {}); socket.destroy(); });
    const { path, records, server } = await way(await open(refusing));
    for (let i = 0; i < 5; i++) await once(path);
    expect(records).toHaveLength(1);
    server.close(); refusing.close();
  });
  it("closes a connection to a server that is gone, and keeps a slow one", async () => {
    const sockets: Socket[] = [];
    const mute = createServer((socket) => { socket.on("error", () => {}); sockets.push(socket); });
    const { path, server } = await way(await open(mute));
    const client = connect(path);
    client.on("error", () => {});
    let closed = false;
    client.once("close", () => { closed = true; });
    client.resume();
    client.write("SELECT");
    await wait(7000);
    expect(closed).toBe(false);
    // It takes no connections any more, but the old one is still open.
    mute.close();
    await expect.poll(() => closed, { timeout: 12_000 }).toBe(true);
    for (const socket of sockets) socket.destroy();
    server.close();
  }, 30_000);
});

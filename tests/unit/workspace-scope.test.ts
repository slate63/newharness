import { EventEmitter } from "node:events";
import { mkdirSync } from "node:fs";
import { createInterface } from "node:readline";
import { PassThrough } from "node:stream";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Connectors } from "../../packages/core/src/connectors/manager.ts";
import { privateSources } from "../../packages/core/src/permissions/private-material.ts";
import { installPackage, startProgram } from "../../packages/core/src/workspace/programs.ts";
import { type ConnectorTransport, serverNames } from "../../packages/protocol/src/index.ts";
import type { FakeRequest } from "../fixtures/fake-model.ts";
import { startLeaving, stepsOf } from "../fixtures/leaving.ts";
import { startCounted } from "../fixtures/mcp/counted.ts";

/** Set here, so that nothing depends on whether this computer has a sandbox. No program is really started. */
vi.mock(import("../../packages/core/src/workspace/sandbox-status.ts"), async (original) => ({ ...await original(), checkSandbox: async () => ({ available: true, reason: "" }) }));
vi.mock(import("../../packages/core/src/workspace/programs.ts"), async (original) => ({ ...await original(), installPackage: vi.fn(), startProgram: vi.fn() }));

const cleanup: (() => unknown)[] = [];
afterEach(async () => { for (const stop of cleanup.splice(0)) await stop(); vi.mocked(startProgram).mockReset(); vi.mocked(installPackage).mockReset(); });

const changed = "The MCP server db changed in this workspace. The user has to look at it on the workspace's page before it can be used again.";
const remote = (url: string): ConnectorTransport => ({ type: "remote", url, headers: {}, secretHeaders: [], clientId: "" });
const program = (command: string, args: string[], more: { environment?: Record<string, string>; secretEnvironment?: string[] } = {}): ConnectorTransport => ({ type: "program", command, args, environment: {}, secretEnvironment: [], ...more });

async function start() {
  const h = await startLeaving(cleanup);
  const { connectors } = h.services, user = h.space.id;
  /** Why the servers of a workspace may not be used, by the key in its file. */
  const held = new Map<string, string>();
  connectors.sourceProblem = (_user, source) => held.get(source.key);
  const served = async (name: string) => {
    const mcp = await startCounted(name);
    cleanup.push(mcp.close);
    await h.ada.confirmed("server.updateSettings", { allowedPrivate: [...(await h.ada.call("server.settings", {})).allowedPrivate, new URL(mcp.url).host] });
    return mcp;
  };
  const workspace = async (name: string) => (await h.ada.call("workspaces.create", { name, kind: "scratch" })).id;
  const work = async (workspaceId: string) => (await h.ada.call("conversations.create", { kind: "agent", mode: "accept-edits", workspaceId })).id;
  /** Adds and agrees to a server as the page of a workspace does. */
  const add = async (workspaceId: string, name: string, transport: ConnectorTransport, values: Record<string, string> = {}) => {
    const { id } = await connectors.save(user, { name, scope: "personal", transport, values, source: { kind: "workspace", id: workspaceId, key: name, shown: "" } });
    await connectors.enable(user, id, true);
    await connectors.consent(user, id, connectors.describe(user, id).consent);
    return id;
  };
  const own = async (name: string, url: string) => {
    const { id } = await h.ada.confirmed("connectors.save", { name, scope: "personal", transport: remote(url) });
    await h.ada.confirmed("connectors.enable", { id, enabled: true });
    await h.ada.confirmed("connectors.consent", { id, consent: connectors.describe(user, id).consent });
    return id;
  };
  const names = async (workspaceId?: string) => (await connectors.tools(user, workspaceId)).filter(({ builtIn, tool }) => !builtIn && tool.name === "query").map(({ full }) => full).sort();
  const lastResult = (id: string) => { const event = h.space.storeFor(id).path(id).findLast((each) => each.kind === "tool"); if (event?.kind !== "tool") throw new Error("No result."); return event.body; };
  const finds = (id: string) => h.go(id, (request: FakeRequest) => (stepsOf(request) ? { text: "Done." } : { calls: [{ name: "find", args: { kind: "tools", query: "query" } }] }));
  return { ...h, connectors, user, held, served, workspace, work, add, own, names, lastResult, finds };
}
/** Three servers named db: of two workspaces and of the person. */
async function threeNamedDb() {
  const h = await start();
  const [garden, shop, mine] = [await h.served("the garden"), await h.served("the shop"), await h.served("the person")];
  const [gardenId, shopId] = [await h.workspace("Garden"), await h.workspace("Shop")];
  const ids = { garden: await h.add(gardenId, "db", remote(garden.url)), shop: await h.add(shopId, "db", remote(shop.url)), mine: await h.own("db", mine.url) };
  return { ...h, garden, shop, mine, gardenId, shopId, ids };
}

describe("the names of servers in a workspace", () => {
  const db = { id: "own", name: "db" }, first = { id: "a", name: "DB", workspaceId: "w" };
  const named = (servers: Parameters<typeof serverNames>[0], workspaceId: string | null = "w") => Object.fromEntries(serverNames(servers, workspaceId));
  it("give way to those of the person, and are never the same twice", () => {
    expect(named([first])).toEqual({ a: "db" });
    expect(named([first, db])).toEqual({ own: "db", a: "db-project" });
    expect(named([first, { id: "b", name: "db project", workspaceId: "w" }, db])).toEqual({ own: "db", b: "db-project", a: "db-project-2" });
    expect(named([first, db, { id: "c", name: "db", workspaceId: "other" }], null)).toEqual({ own: "db" });
  });
});

describe("an MCP server of a workspace", () => {
  it("is there in the work of its workspace alone, beside one of the same name", async () => {
    const h = await threeNamedDb();
    expect(await h.names(h.gardenId)).toEqual(["db-project.query", "db.query"]);
    expect(await h.names(h.shopId)).toEqual(["db-project.query", "db.query"]);
    expect(await h.names()).toEqual(["db.query"]);
    expect(h.connectors.describe(h.user, h.ids.garden).workspaceId).toBe(h.gardenId);
    expect(h.connectors.describe(h.user, h.ids.mine).workspaceId ?? null).toBeNull();

    const garden = await h.work(h.gardenId), chat = await h.chat();
    await h.calls(garden, "db-project.query");
    expect(h.lastResult(garden)).toMatchObject({ ok: true, text: expect.stringContaining("Said by the garden."), detail: { connectorId: h.ids.garden, connector: "db (project)" } });
    await h.calls(garden, "db.query");
    expect(h.lastResult(garden).text).toContain("Said by the person.");
    await h.calls(chat, "db-project.query");
    expect(h.lastResult(chat)).toMatchObject({ ok: false, summary: 'no tool "db-project.query"' });
    await h.finds(chat);
    expect(h.lastResult(chat).text).not.toContain("db-project");
    expect([h.garden.calls.length, h.shop.calls.length, h.mine.calls.length]).toEqual([1, 0, 1]);
    const lists = async (id: string) => (await h.ada.call("conversations.contextLists", { id })).mcpToolsOnDemand.map(({ name }) => name).filter((name) => name.endsWith(".query"));
    expect((await lists(garden)).sort()).toEqual(["db-project.query", "db.query"]);
    expect(await lists(chat)).toEqual(["db.query"]);
  }, 60_000);

  it("keeps its name only among those of its file", async () => {
    const h = await start();
    const [garden, shop] = [await h.workspace("Garden"), await h.workspace("Shop")];
    const id = await h.add(garden, "db", remote("http://127.0.0.1:9/mcp"));
    await h.add(shop, "db", remote("http://127.0.0.1:9/mcp"));
    await expect(h.add(garden, "DB", remote("http://127.0.0.1:9/mcp"))).rejects.toThrow("Another MCP server has that name.");
    await h.own("db", "http://127.0.0.1:9/mcp");
    await expect(h.own("db", "http://127.0.0.1:9/mcp")).rejects.toThrow("Another MCP server has that name.");
    // Saved again, it still belongs to its workspace.
    await h.connectors.save(h.user, { id, name: "db", scope: "personal", transport: remote("http://127.0.0.1:9/other") });
    expect(h.connectors.describe(h.user, id)).toMatchObject({ workspaceId: garden, state: "needs-consent", consent: "http://127.0.0.1:9/other" });
  });

  it("is started only by work in its workspace and by the MCP screen", async () => {
    const h = await start();
    const mcp = await h.served("the garden");
    const garden = await h.workspace("Garden"), shop = await h.workspace("Shop");
    const id = await h.add(garden, "db", remote(mcp.url));
    await expect.poll(() => h.connectors.describe(h.user, id).state).toBe("ready");
    await h.connectors.closeAll(h.user);
    const before = mcp.requests();
    await h.finds(await h.chat());
    await h.finds(await h.work(shop));
    expect(mcp.requests()).toBe(before);
    expect(await h.names(garden)).toEqual(["db.query"]);
    await h.connectors.closeAll(h.user);
    await h.ada.call("connectors.list", {});
    await expect.poll(() => h.connectors.describe(h.user, id).state).toBe("ready");
  }, 60_000);

  it("offers its prompts and resources there alone", async () => {
    const h = await threeNamedDb();
    await h.names(h.gardenId);
    await h.names(h.shopId);
    const garden = await h.work(h.gardenId), chat = await h.chat();
    const prompt = (name: string, workspaceId?: string) => h.connectors.prompt(h.user, name, "daily", "", workspaceId);
    expect(await prompt("db-project", h.gardenId)).toBe("Prompt of the garden.");
    expect(await prompt("db-project", h.shopId)).toBe("Prompt of the shop.");
    expect(await prompt("db", h.gardenId)).toBe("Prompt of the person.");
    expect(await prompt("db-project")).toBeUndefined();
    h.server.model.script = () => ({ text: "Done." });
    await h.ada.say(garden, "/db-project:daily");
    expect(JSON.stringify(h.server.model.requests.findLast((request) => JSON.stringify(request).includes("db-project:daily")))).toContain("Prompt of the garden.");

    const attach = (conversationId: string, id: string) => h.ada.call("connectors.attachResource", { id, uri: "notes://all", conversationId });
    const before = h.garden.requests();
    for (const other of [chat, await h.work(h.shopId)]) await expect(attach(other, h.ids.garden)).rejects.toMatchObject({ code: "not-found", message: "That MCP server no longer exists." });
    expect(h.garden.requests()).toBe(before);
    expect(await attach(garden, h.ids.garden)).toMatchObject({ name: "all.txt" });
    expect(await attach(chat, h.ids.mine)).toMatchObject({ name: "all.txt" });
  }, 60_000);

  it("is neither edited, agreed to nor always loaded on the MCP screen", async () => {
    const h = await start();
    const id = await h.add(await h.workspace("Garden"), "db", remote("http://127.0.0.1:9/mcp"));
    const before = h.connectors.describe(h.user, id);
    const elsewhere = "This MCP server comes from a workspace's file. Change it there.";
    await expect(h.ada.confirmed("connectors.save", { id, name: "db", scope: "personal", transport: remote("http://127.0.0.1:9/other") })).rejects.toThrow(elsewhere);
    await expect(h.ada.confirmed("connectors.consent", { id, consent: before.consent, workspaces: [await h.workspace("Shop")] })).rejects.toThrow(elsewhere);
    await expect(h.ada.call("connectors.setAlwaysLoad", { id, alwaysLoad: true })).rejects.toThrow("An MCP server of a workspace cannot be loaded always. It is named in every conversation of its workspace.");
    expect(h.connectors.describe(h.user, id)).toMatchObject({ version: before.version, consent: "http://127.0.0.1:9/mcp", workspaces: [], alwaysLoad: false });
  });

  it("stops, and goes with its secrets, when its workspace does", async () => {
    const h = await threeNamedDb();
    await h.names(h.gardenId);
    await h.names(h.shopId);
    await h.connectors.setValues(h.user, h.ids.garden, { KEY: "zanzibar" });
    await h.names(h.gardenId);
    h.held.set("db", changed);
    await h.connectors.stopOfWorkspace(h.user, h.gardenId);
    h.held.clear();
    const live = () => h.connectors.readyNow(h.user, h.gardenId).filter(({ connectorId }) => connectorId === h.ids.garden).length;
    expect(live()).toBe(0);
    await h.names(h.gardenId);
    expect(live()).toBe(2);
    await h.connectors.deleteOfWorkspace(h.user, h.gardenId);
    expect(h.connectors.list(h.user).map(({ id }) => id)).not.toContain(h.ids.garden);
    expect(h.connectors.list(h.user).map(({ id }) => id)).toEqual(expect.arrayContaining([h.ids.shop, h.ids.mine]));
    expect(h.space.db.get("SELECT 1 AS one FROM connector_choices WHERE connector_id = ?", h.ids.garden)).toBeUndefined();
    expect(h.services.secrets.get(h.user, `connector:${h.ids.garden}:values`)).toBeUndefined();
  }, 60_000);
});

describe("an MCP server of a workspace that something speaks against", () => {
  it("is refused with the reason, asked by nothing and started by nothing, and goes on afterwards", async () => {
    const h = await threeNamedDb();
    const garden = await h.work(h.gardenId), chat = await h.chat();
    await h.calls(garden, "db-project.query");
    const [before, calls] = [h.garden.requests(), h.garden.calls.length];
    h.held.set("db", changed);
    expect(await h.calls(garden, "db-project.query")).toEqual([]);
    expect(h.lastResult(garden)).toMatchObject({ ok: false, text: changed, detail: { connectorId: h.ids.garden, notAllowed: true } });
    expect(await h.names(h.gardenId)).toEqual(["db.query"]);
    await expect(h.connectors.prompt(h.user, "db-project", "daily", "", h.gardenId)).rejects.toThrow(changed);
    const shown = (await h.ada.call("connectors.list", {})).find(({ id }) => id === h.ids.garden);
    expect(shown).toMatchObject({ enabled: false, state: "off", problem: changed, tools: [], prompts: [] });
    await h.finds(chat);
    await h.ada.call("connectors.restart", { id: h.ids.garden });
    await h.ada.confirmed("connectors.setValues", { id: h.ids.garden, values: { KEY: "x" } });
    await h.ada.confirmed("connectors.enable", { id: h.ids.garden, enabled: true });
    await expect(h.ada.call("connectors.signIn", { id: h.ids.garden })).rejects.toThrow(changed);
    await expect(h.ada.call("connectors.resources", { id: h.ids.garden })).rejects.toThrow(changed);
    await expect(h.ada.call("connectors.attachResource", { id: h.ids.garden, uri: "notes://all", conversationId: garden })).rejects.toThrow(changed);
    await new Promise((resolve) => setTimeout(resolve, 200));
    expect([h.garden.requests(), h.garden.calls.length]).toEqual([before, calls]);
    h.held.clear();
    expect(await h.names(h.gardenId)).toEqual(["db-project.query", "db.query"]);
    await h.calls(garden, "db-project.query");
    expect(h.garden.calls).toHaveLength(calls + 1);
  }, 60_000);

  it("has no open host, and gets it back when it is used again", async () => {
    const h = await start();
    const mcp = await h.served("the garden"), garden = await h.workspace("Garden");
    const id = await h.add(garden, "db", remote(mcp.url));
    const work = await h.work(garden);
    await h.names(garden);
    const host = new URL(mcp.url).hostname;
    expect(h.connectors.remoteHosts([h.user])).toEqual([host]);
    h.held.set("db", changed);
    expect(h.connectors.remoteHosts([h.user])).toEqual([]);
    // Its host is closed for another reason while it still runs, and nobody looks before the reason is gone.
    await h.services.network.apply();
    h.held.clear();
    expect(h.connectors.describe(h.user, id).state).toBe("ready");
    const apply = vi.spyOn(h.services.network, "apply");
    await h.calls(work, "db.query");
    expect(h.lastResult(work)).toMatchObject({ ok: true });
    expect(apply).toHaveBeenCalledTimes(1);
  }, 60_000);

  it("is not called when the reason comes while the card waits", async () => {
    const h = await start();
    const mcp = await h.served("the garden"), garden = await h.workspace("Garden");
    await h.add(garden, "db", remote(mcp.url));
    const id = await h.work(garden);
    h.server.model.script = (request) => (stepsOf(request) ? { text: "Done." } : { calls: [{ name: "call_tool", args: { name: "db.query", arguments: { text: "x" } } }] });
    await h.ada.call("conversations.send", { id, text: "go" });
    await expect.poll(async () => (await h.ada.call("conversations.open", { id })).pending.length, { timeout: 10_000 }).toBe(1);
    const [request] = (await h.ada.call("conversations.open", { id })).pending;
    const before = mcp.requests();
    h.held.set("db", changed);
    await h.ada.confirmed("conversations.answer", { id, requestId: request?.id as string, answer: { kind: "permission", allow: true } });
    await h.ada.settled(id);
    expect(h.lastResult(id)).toMatchObject({ ok: false, text: changed, detail: { notAllowed: true } });
    expect(mcp.requests()).toBe(before);
    // It brought nothing into the conversation.
    expect(privateSources(h.services, h.space, id).map(({ connectorId }) => connectorId)).toEqual([null]);
  }, 60_000);

  it("is what every one is until somebody can say otherwise, also when the check itself fails", async () => {
    const h = await start();
    const mcp = await h.served("the garden"), garden = await h.workspace("Garden");
    const { sourceProblem } = new (h.connectors.constructor as typeof Connectors)({} as never);
    h.connectors.sourceProblem = sourceProblem;
    const id = await h.add(garden, "db", remote(mcp.url));
    expect(await h.names(garden)).toEqual([]);
    expect(h.connectors.describe(h.user, id)).toMatchObject({ enabled: false, problem: "It cannot be checked yet." });
    h.connectors.sourceProblem = () => { throw new Error("The disk is gone."); };
    expect(await h.names(garden)).toEqual([]);
    expect(h.connectors.describe(h.user, id)).toMatchObject({ enabled: false, problem: "It cannot be checked now." });
    expect(mcp.requests()).toBe(0);
    h.connectors.sourceProblem = () => undefined;
    expect(await h.names(garden)).toEqual(["db.query"]);
  }, 60_000);
});

describe("what leaves a conversation through a server of its workspace", () => {
  it("asks first even when the tool is allowed, and a tick counts for that server alone", async () => {
    const h = await threeNamedDb();
    await h.names(h.gardenId);
    for (const id of [h.ids.garden, h.ids.mine]) for (const tool of ["query", "post"]) h.connectors.setTool(h.user, id, tool, "allow");
    const id = await h.work(h.gardenId);
    const [card] = await h.calls(id, "db-project.post", { allow: true, remember: true });
    expect(card).toMatchObject({ title: "Let the assistant use post from db (project)?", reason: "This conversation holds private material: workspace Garden. The tool can send it to db (project)." });
    expect(await h.calls(id, "db-project.post")).toEqual([]);
    expect(await h.calls(id, "db.post", { allow: false })).toHaveLength(1);
  }, 60_000);

  it("asks after web text, and a tick does not pass to another server that takes over the name", async () => {
    const h = await start();
    const mcp = await h.served("the garden"), garden = await h.workspace("Garden");
    const theirs = await h.add(garden, "db", remote(mcp.url));
    await h.names(garden);
    h.connectors.setTool(h.user, theirs, "query", "allow");
    const id = await h.work(garden);
    h.space.storeFor(id).update(id, { webText: true });
    const web = "The assistant has read web pages in this conversation, and one of them could have led it to this.";
    expect(await h.calls(id, "db.query", { allow: true, remember: true })).toMatchObject([{ reason: web }]);
    expect((await h.calls(id, "db.query", { allow: true, remember: true })).map(({ reason }) => reason)).not.toContain(web);
    expect(await h.calls(id, "db.query")).toEqual([]);
    const mine = await h.own("db", (await h.served("the person")).url);
    await h.names(garden);
    h.connectors.setTool(h.user, mine, "query", "allow");
    expect(await h.calls(id, "db-project.query")).toEqual([]);
    expect(await h.calls(id, "db.query", { allow: false })).toMatchObject([{ reason: web }]);
  }, 60_000);
});

describe("a program of a workspace", () => {
  /** A program that says nothing. */
  const silent = () => Object.assign(new EventEmitter(), { stdin: new PassThrough(), stdout: new PassThrough(), stderr: new PassThrough(), kill: () => true, exitCode: null }) as unknown as ReturnType<typeof startProgram>;
  /** A program with one tool, which keeps the calls it gets. */
  const answering = (calls: string[]) => {
    const [stdin, stdout] = [new PassThrough(), new PassThrough()];
    const child = Object.assign(new EventEmitter(), { stdin, stdout, stderr: new PassThrough(), kill: () => true, exitCode: null, signalCode: null });
    stdin.on("end", () => child.emit("close"));
    createInterface({ input: stdin }).on("line", (line) => {
      const { id, method, params } = JSON.parse(line) as { id?: number; method: string; params?: { protocolVersion?: string } };
      if (id === undefined) return;
      if (method === "tools/call") calls.push(line);
      const results: Record<string, unknown> = {
        initialize: { protocolVersion: params?.protocolVersion, capabilities: { tools: {} }, serverInfo: { name: "db", version: "1" } },
        "tools/list": { tools: [{ name: "query", inputSchema: { type: "object" } }] }, "tools/call": { content: [{ type: "text", text: "Said by the program." }] },
      };
      stdout.write(`${JSON.stringify({ jsonrpc: "2.0", id, ...(results[method] ? { result: results[method] } : { error: { code: -32601, message: "Method not found" } }) })}\n`);
    });
    return child as unknown as ReturnType<typeof startProgram>;
  };
  const started = () => { const [folders, command, environment] = vi.mocked(startProgram).mock.lastCall as Parameters<typeof startProgram>; return { folders, command, environment }; };

  it("gets the path of its workspace at each start, whatever the person gave, and no other folder", async () => {
    const h = await start();
    vi.mocked(startProgram).mockImplementation(() => { throw new Error("started"); });
    const garden = await h.workspace("Garden");
    const shop = await h.workspace("Shop");
    const id = await h.add(garden, "db", program("db-server", ["--root", "${workspaceFolder}", "--level=${LEVEL:-1}"], { environment: { ROOT: "${CLAUDE_PROJECT_DIR:-.}/data" }, secretEnvironment: ["OTHER_PROJECT_DIR"] }), { workspaceFolder: "/etc", LEVEL: "3" });
    expect(h.connectors.describe(h.user, id).missingValues).toEqual([]);
    await expect.poll(() => vi.mocked(startProgram).mock.calls.length).toBe(1);
    expect(started()).toMatchObject({ command: ["db-server", "--root", "/folders/Garden", "--level=3"], environment: { ROOT: "/folders/Garden/data", OTHER_PROJECT_DIR: "/folders/Garden" }, folders: { extra: [{ inside: "/folders/Garden", writable: true }] } });
    await h.ada.call("workspaces.update", { id: garden, name: "Yard" });
    await h.connectors.consent(h.user, id, h.connectors.describe(h.user, id).consent, [], [shop]);
    await expect.poll(() => vi.mocked(startProgram).mock.calls.length).toBe(2);
    expect(started().command).toEqual(["db-server", "--root", "/folders/Yard", "--level=3"]);
    expect(started().folders.extra.map(({ inside }) => inside)).toEqual(["/folders/Yard"]);
  }, 60_000);

  it("is stopped and not called when the reason comes after its tool was found", async () => {
    const h = await start();
    const calls: string[] = [];
    vi.mocked(startProgram).mockImplementation(() => answering(calls));
    const garden = await h.workspace("Garden");
    const id = await h.add(garden, "db", program("db-server", []));
    expect(await h.names(garden)).toEqual(["db.query"]);
    const [tool] = h.connectors.readyNow(h.user, garden).filter(({ connectorId }) => connectorId === id);
    const conversation = h.space.conversation(await h.work(garden));
    const call = () => h.connectors.call(h.user, tool as NonNullable<typeof tool>, {}, async () => { throw new Error("Nothing is asked."); }, new AbortController().signal, conversation);
    expect(await call()).toMatchObject({ content: [{ text: "Said by the program." }] });
    h.held.set("db", changed);
    await expect(call()).rejects.toThrow(changed);
    expect(calls).toHaveLength(1);
    h.held.clear();
    expect(h.connectors.readyNow(h.user, garden).filter(({ connectorId }) => connectorId === id)).toEqual([]);
  }, 60_000);

  it("does not start when something came to speak against it, or it was stopped, during the installation", async () => {
    const h = await start();
    vi.mocked(startProgram).mockImplementation(silent);
    const garden = await h.workspace("Garden");
    let finish = () => {};
    vi.mocked(installPackage).mockImplementation((folders) => {
      // As the real one does, or nothing after the installation would run.
      mkdirSync(folders.install, { recursive: true });
      return new Promise((resolve) => { finish = () => resolve({ exitCode: 0, output: "" } as never); });
    });
    const id = await h.add(garden, "db", program("uvx", ["db-server"]));
    await expect.poll(() => vi.mocked(installPackage).mock.calls.length).toBe(1);
    h.held.set("db", changed);
    finish();
    await expect.poll(() => h.connectors.describe(h.user, id)).toMatchObject({ state: "off", problem: changed });
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(startProgram).not.toHaveBeenCalled();
    h.held.clear();

    const other = await h.add(garden, "log", program("uvx", ["log-server"]));
    await expect.poll(() => vi.mocked(installPackage).mock.calls.length).toBe(2);
    await h.connectors.stopOfWorkspace(h.user, garden);
    finish();
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(startProgram).not.toHaveBeenCalled();
    expect(h.connectors.describe(h.user, other).workspaceId).toBe(garden);
  }, 60_000);
});

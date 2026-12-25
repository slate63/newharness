/**
 * A real server or core with its database.
 * @module-tag slow
 */
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { createServer, request } from "node:http";
import { spawn } from "node:child_process";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it, vi } from "vitest";
import { strToU8, zipSync } from "../../../packages/core/node_modules/fflate/esm/browser.js";
import { packageRunner, readConfig } from "../../../packages/core/src/connectors/config.ts";
import { readEntry, RegistryServer } from "../../../packages/core/src/market/entry.ts";
import { type ConnectorServices, Connectors } from "../../../packages/core/src/connectors/manager.ts";
import { installPackage, startProgram } from "../../../packages/core/src/workspace/programs.ts";
import { type ConnectorDraft, MarketEntry } from "../../../packages/protocol/src/index.ts";
import { TestClient } from "../../fixtures/client.ts";
import { callsMcp, leavingOn, stepsOf } from "../../fixtures/leaving.ts";
import { startChangesTools } from "../../fixtures/mcp/changes-tools.ts";
import { startSignInConnector } from "../../fixtures/mcp/oauth-http.ts";
import { startTestServer } from "../../fixtures/server.ts";

/** The same on every machine: without the command sandbox. With it is what `pnpm test:security` tests. */
vi.mock(import("../../../packages/core/src/workspace/sandbox-status.ts"), async (original) => ({ ...await original(), checkSandbox: async () => ({ available: false, reason: "The sandbox is off in this test." }) }));
vi.mock(import("../../../packages/core/src/workspace/programs.ts"), async (original) => ({ ...await original(), installPackage: vi.fn(), startProgram: vi.fn() }));

const cleanup: (() => unknown)[] = [];
afterEach(async () => { for (const stop of cleanup.splice(0)) await stop(); });
const reference = (file: string) => new Promise<string>((resolve) => {
  const child = spawn(process.execPath, [fileURLToPath(new URL(`../../fixtures/mcp/${file}`, import.meta.url))], { stdio: ["ignore", "pipe", "ignore"] });
  cleanup.push(() => child.kill());
  child.stdout.once("data", (line: Buffer) => resolve(`http://127.0.0.1:${(JSON.parse(line.toString()) as { port: number }).port}/mcp`));
});
const start = async (options?: Parameters<typeof startTestServer>[0]) => { const server = await startTestServer(options); cleanup.push(() => server.stop()); const client = await server.administrator(); return { server, client }; };
const allow = async (client: TestClient, ...urls: string[]) => { const { allowedPrivate } = await client.call("server.settings", {}); await client.confirmed("server.updateSettings", { allowedPrivate: [...allowedPrivate, ...urls.map((url) => new URL(url).host)] }); };
const remote = (url: string) => ({ type: "remote" as const, url, headers: {}, secretHeaders: [], clientId: "" });
const settle = async (client: TestClient, id: string) => { let found = (await client.call("connectors.list", {})).find((c) => c.id === id); for (let i = 0; i < 200 && (found?.state === "starting" || found?.state === "installing"); i++) { await new Promise((r) => setTimeout(r, 50)); found = (await client.call("connectors.list", {})).find((c) => c.id === id); } return found; };
/** Adds, agrees to and switches on a connector from its unmodified address. */
const connect = async (client: TestClient, name: string, url: string) => {
  const saved = await client.confirmed("connectors.save", { name, scope: "shared", transport: remote(url) });
  await client.confirmed("connectors.enable", { id: saved.id, enabled: true });
  const waiting = await settle(client, saved.id);
  expect(waiting?.state).toBe("needs-consent");
  await client.confirmed("connectors.consent", { id: saved.id, consent: waiting?.consent as string });
  return settle(client, saved.id);
};

describe("G4: existing servers", () => {
  it.each([["current-http.ts", "2026-07-28", "add", { a: 2, b: 40 }, "42"], ["older-http.ts", "earlier handshake", "echo", { text: "hi there" }, "echo: hi there"]] as const)("%s connects and answers a call after permission", async (file, protocol, tool, args, expected) => {
    const url = await reference(file);
    const { server, client } = await start({ script: (r) => (r.messages.at(-1)?.role === "tool" ? (JSON.stringify(r.messages.at(-1)).includes("<source") ? { text: "done" } : { calls: [{ name: "call_tool", args: { name: `reference.${tool}`, arguments: args } }] }) : { calls: [{ name: "find", args: { kind: "tools", query: tool } }] }) });
    await allow(client, url);
    expect(await connect(client, "Reference", url)).toMatchObject({ state: "ready", protocol, tools: [{ name: tool, setting: "ask" }] });
    const { id } = await client.call("conversations.create", { kind: "chat" });
    await client.call("conversations.send", { id, text: "use the tool" });
    await expect.poll(async () => (await client.call("conversations.open", { id })).pending.length).toBe(1);
    const [request] = (await client.call("conversations.open", { id })).pending;
    expect(request).toMatchObject({ kind: "permission", rule: `reference.${tool}` });
    await client.call("conversations.answer", { id, requestId: request?.id as string, answer: { kind: "permission", allow: true } });
    const view = await client.settled(id);
    const result = view.events.filter((e) => e.kind === "tool").at(-1);
    expect(result?.body.text).toContain(expected);
    expect(result?.body.text).toMatch(/^<source name="reference\./);
    expect(JSON.stringify(server.model.requests[0]?.tools)).not.toContain("reference.");
  });
});

describe("safety", () => {
  it("does nothing until switched on and agreed to, and asks again when the address changes", async () => {
    const url = await reference("current-http.ts");
    const { client } = await start();
    await allow(client, url);
    const saved = await client.confirmed("connectors.save", { name: "R", scope: "personal", transport: remote(url) });
    expect(saved.state).toBe("off");
    await expect(client.call("connectors.enable", { id: saved.id, enabled: true })).rejects.toMatchObject({ code: "password-required" });
    await client.confirmed("connectors.enable", { id: saved.id, enabled: true });
    await expect(client.confirmed("connectors.consent", { id: saved.id, consent: "something else" })).rejects.toThrow(/changed/);
    await client.confirmed("connectors.consent", { id: saved.id, consent: new URL(url).host });
    expect((await settle(client, saved.id))?.state).toBe("ready");
    const changed = await client.confirmed("connectors.save", { id: saved.id, name: "R", scope: "personal", transport: remote("http://127.0.0.1:9/mcp") });
    expect(changed.state).toBe("needs-consent");
  });
  it("cannot reach a private address that is not listed", async () => {
    const url = await reference("current-http.ts");
    const { client } = await start();
    expect(await connect(client, "Inside", url)).toMatchObject({ state: "failed", problem: expect.stringMatching(/private address/) });
  });
  it("never gives secret values back, and refuses programs without a sandbox", async () => {
    const { client } = await start();
    const saved = await client.confirmed("connectors.save", { name: "P", scope: "personal", transport: { type: "program", command: "node", args: ["x.js"], environment: {}, secretEnvironment: ["API_KEY"] } });
    await client.confirmed("connectors.enable", { id: saved.id, enabled: true });
    expect(await settle(client, saved.id)).toMatchObject({ state: "needs-values", missingValues: ["API_KEY"] });
    const given = await client.confirmed("connectors.setValues", { id: saved.id, values: { API_KEY: "very-secret-value" } });
    expect(given.state).toBe("needs-consent");
    await client.confirmed("connectors.consent", { id: saved.id, consent: given.consent });
    expect(await settle(client, saved.id)).toMatchObject({ state: "failed", problem: expect.stringMatching(/sandbox/i) });
    expect(JSON.stringify(await client.call("connectors.list", {}))).not.toContain("very-secret-value");
  });
});

describe("a program on another computer", () => {
  it("runs nowhere before the person agreed to the place, never here instead, and forgets a computer that is gone", async () => {
    const { server, client } = await start();
    const { id: user } = (await client.call("server.info", {})).user;
    const { db } = server.core.services;
    for (const [id, abilities] of [["desk", "[\"commands\",\"programs\"]"], ["old", "[\"commands\"]"]] as const) db.run("INSERT INTO devices (id, user_id, kind, name, public_key, platform, app_version, abilities, created_at, last_seen_at) VALUES (?, ?, 'runner', ?, ?, '', '', ?, '', '')", id, user, id, id, abilities);
    const saved = await client.confirmed("connectors.save", { name: "P", scope: "personal", transport: { type: "program", command: "node", args: ["x.js"], environment: {}, secretEnvironment: ["API_KEY"] }, values: { API_KEY: "very-secret-value" } });
    const now = async () => (await client.call("connectors.list", {})).find((each) => each.id === saved.id);
    await client.confirmed("connectors.enable", { id: saved.id, enabled: true });
    await client.confirmed("connectors.consent", { id: saved.id, consent: "node x.js" });
    await expect(client.call("connectors.runOn", { id: saved.id, device: "old" })).rejects.toThrow(/cannot run MCP servers/);
    await client.call("connectors.runOn", { id: saved.id, device: "desk" });
    expect(await now()).toMatchObject({ runsOn: "desk", state: "needs-consent", consent: "It runs on desk. Its keys are sent there.\nnode x.js" });
    await expect(client.confirmed("connectors.consent", { id: saved.id, consent: "node x.js" })).rejects.toThrow(/changed/);
    server.core.services.sandbox = () => ({ available: true });
    vi.mocked(startProgram).mockClear();
    await client.confirmed("connectors.consent", { id: saved.id, consent: (await now())?.consent ?? "" });
    expect(await settle(client, saved.id)).toMatchObject({ state: "failed", problem: "The computer that runs this is not connected." });
    expect(startProgram).not.toHaveBeenCalled();
    await client.call("devices.remove", { id: "desk" });
    await expect.poll(now).toMatchObject({ runsOn: "server", state: "needs-consent", consent: "node x.js" });
    expect(startProgram).not.toHaveBeenCalled();
  });
});

describe("a program that cannot run here", () => {
  const text = JSON.stringify({ mcpServers: { tickets: { command: "npx", args: ["-y", "@modelcontextprotocol/server-github"] }, pages: { command: "npx", args: ["mcp-server-fetch"] }, tables: { command: "npx", args: ["@modelcontextprotocol/server-postgres"] } } });
  const hints = async (client: TestClient) => (await client.call("connectors.readConfig", { text })).map((draft) => draft.instead);
  const web = { serviceId: null, text: "NewHarness can open and search web pages itself. Ask the administrator to switch it on." };
  it("has a replacement named, which leads to the list of ready-made services", async () => {
    const without = await start();
    expect(await hints(without.client)).toEqual([{ serviceId: "github", text: "GitHub can be connected without a program." }, web, undefined]);
    expect((await without.client.call("connectors.list", {})).filter((each) => each.id !== "newharness" && each.transport.type !== "built-in")).toEqual([]);
    // It comes first for a person with a computer that could run the program, too.
    without.server.core.services.db.run("INSERT INTO devices (id, user_id, kind, name, public_key, platform, app_version, abilities, created_at, last_seen_at) VALUES ('desk', ?, 'runner', 'desk', 'desk', '', '', '[\"programs\"]', '', '')", (await without.client.call("server.info", {})).user.id);
    expect((await hints(without.client))[1]).toEqual(web);
    without.server.core.services.sandbox = () => ({ available: true });
    expect(await hints(without.client)).toEqual([undefined, undefined, undefined]);
  });
  it("has one named for a bundle too", async () => {
    const { client } = await start();
    const manifest = { name: "Git", server: { type: "node", mcp_config: { command: "uvx", args: ["mcp-server-git"] } } };
    const answer = await client.http("POST", "/api/connector-bundle", Buffer.from(zipSync({ "manifest.json": strToU8(JSON.stringify(manifest)) })));
    expect(JSON.parse(answer.body)).toMatchObject({ instead: { serviceId: null, text: "Agent work can use git in a workspace." } });
  });
});

describe("MCP servers of others to find", () => {
  const listed = (server: object) => MarketEntry.parse(readEntry(RegistryServer.parse({ name: "io.github.someone/x", version: "1.0.0", ...server }), false));
  const npm = (more: object) => listed({ packages: [{ registryType: "npm", identifier: "@a/b", version: "1.2.3", transport: { type: "stdio" }, ...more }] });
  it("are all on GitHub, name one exact version and nothing starts before the person agreed", async () => {
    const { client } = await start();
    vi.mocked(startProgram).mockClear(); vi.mocked(installPackage).mockClear();
    const picked = await client.call("market.picked", {});
    expect(picked.length).toBeGreaterThan(0);
    for (const { repository, drafts: [draft], hosts, title } of picked) {
      expect(repository).toMatch(/^https:\/\/github\.com\/[^/]+\/[^/]+$/);
      const { transport, wanted } = draft as ConnectorDraft;
      if (transport.type !== "program") throw new Error("Not a program.");
      expect(transport.args.find((word) => !word.startsWith("-"))).toMatch(transport.command === "npx" ? /.@\d+\.\d+\.\d+$/ : /==\d+\.\d+\.\d+$/);
      const saved = await client.confirmed("connectors.save", { name: title, scope: "personal", transport, values: Object.fromEntries(wanted.map(({ name }) => [name, "https://box.example"])) });
      expect(saved).toMatchObject({ suggestedHosts: hosts, hosts: [], missingValues: [] });
      await client.confirmed("connectors.enable", { id: saved.id, enabled: true });
      expect((await client.call("connectors.list", {})).find(({ id }) => id === saved.id)?.state).not.toMatch(/ready|installing|starting/);
    }
    expect(startProgram).not.toHaveBeenCalled(); expect(installPackage).not.toHaveBeenCalled();
  });
  it("come out of a registry only as an https address or an exact package, with their words as plain text", () => {
    expect(listed({ title: "Good\u202e\n<b>name</b>", websiteUrl: "javascript:alert(1)", repository: { url: "https://192.168.0.1/x" }, remotes: [{ type: "streamable-http", url: "https://mcp.example/{team}", headers: [{ name: "X-Key", isRequired: true, isSecret: true }] }] }))
      .toMatchObject({ title: "Good <b>name</b>", site: "", repository: "", publisher: "github.com/someone", hosts: ["mcp.example"], drafts: [{ transport: { type: "remote", url: "https://mcp.example/${team}", secretHeaders: ["X-Key"] }, wanted: [{ name: "team", secret: false }, { name: "X-Key", secret: true }] }] });
    expect(npm({ environmentVariables: [{ name: "TOKEN", isRequired: true, isSecret: true }, { name: "MORE" }] }).drafts).toMatchObject([{ transport: { command: "npx", args: ["-y", "@a/b@1.2.3"], environment: {}, secretEnvironment: ["TOKEN"] } }]);
    for (const url of ["http://mcp.example", "https://127.0.0.1/mcp", "https://box.local/mcp", "https://{host}/mcp", "https://me:x@mcp.example", "https://mcp.example/${SECRET}"]) expect(listed({ remotes: [{ type: "sse", url }] }), url).toMatchObject({ drafts: [], problem: expect.stringMatching(/\.$/) });
    for (const more of [{ version: "latest" }, { version: "^1.0.0" }, { identifier: "--registry=https://evil.example" }, { identifier: "https://evil.example/x.tgz" }, { registryBaseUrl: "https://evil.example" }, { registryType: "oci" }, { runtimeArguments: [{ type: "named", name: "--registry", value: "https://evil.example" }] }, { transport: { type: "sse" } }]) expect(npm(more), JSON.stringify(more)).toMatchObject({ drafts: [], problem: expect.stringMatching(/\.$/) });
  });
  it("are looked for only in the registry of the administrator, and it is contacted only for a search", async () => {
    const asked: string[] = [];
    const registry = createServer((message, answer) => {
      asked.push(message.url ?? "");
      answer.end(JSON.stringify({ servers: [{ server: { name: "com.example/one", version: "1", remotes: [{ type: "streamable-http", url: "https://one.example/mcp" }] } }, { server: { name: "com.example/gone" }, _meta: { x: { status: "deleted" } } }, { server: 7 }], metadata: { nextCursor: "n" } }));
    });
    await new Promise<void>((resolve) => registry.listen(0, "127.0.0.1", resolve));
    cleanup.push(() => registry.close());
    const address = `http://127.0.0.1:${(registry.address() as { port: number }).port}`;
    const { server, client } = await start();
    const { code } = await client.confirmed("users.invite", { role: "member" });
    const member = new TestClient(server.port);
    await member.signIn("invitation", { code, username: "bob", password: member.password });
    await member.connect();
    const search = (more: object = {}) => member.call("market.search", { query: "one", ...more });
    await expect(search()).rejects.toThrow(/not entered a registry/);
    await expect(member.confirmed("market.saveRegistry", { address })).rejects.toThrow();
    await expect(client.call("market.saveRegistry", { address })).rejects.toThrow();
    await expect(client.confirmed("market.saveRegistry", { address })).rejects.toThrow(/private address/);
    await expect(client.confirmed("market.saveRegistry", { address: "http://registry.example" })).rejects.toThrow(/https/);
    expect(await client.confirmed("market.saveRegistry", { address, allowPrivate: true })).toEqual({ address });
    const open = () => server.core.services.network.current().hosts.registry;
    expect([asked, open()]).toEqual([[], []]);
    expect(await search()).toMatchObject({ entries: [{ id: "com.example/one", publisher: "example.com" }], next: "n" });
    await search({ cursor: "n&x=1" });
    expect(asked).toEqual(["/v0.1/servers?search=one&version=latest&limit=30", "/v0.1/servers?search=one&version=latest&limit=30&cursor=n%26x%3D1"]);
    expect(open()).toEqual([]);
    await client.confirmed("server.updateSettings", { offline: true });
    await expect(search()).rejects.toThrow(/offline/);
    expect(asked).toHaveLength(2);
  });
});

describe("tools that are not meant for the model", () => {
  const tools = [
    { name: "draw_page", description: "Draws the garden page.", visibility: ["app"] }, { name: "hide_garden", description: "Hides the garden.", visibility: [] },
    { name: "water_garden", description: "Waters the garden.", visibility: ["model", "app"] }, { name: "look_garden", description: "Looks at the garden." }, { name: "odd_garden", description: "Is odd in the garden.", visibility: "app" },
  ];
  const garden = async () => {
    const { server, client } = await start();
    const h = await leavingOn(server, client, cleanup);
    const mcp = await startChangesTools(...tools);
    cleanup.push(mcp.close);
    await allow(client, mcp.url);
    return { h, mcp, id: await h.save("garden", mcp.url) };
  };
  it("are neither found nor called, and the page says so", async () => {
    const { h, mcp, id } = await garden();
    h.services.connectors.setTool(h.space.id, id, "draw_page", "allow");
    const chat = await h.chat();
    await h.go(chat, (request) => ([{ calls: [{ name: "find", args: { kind: "tools", query: "garden page draw hide water look odd" } }] }, callsMcp("garden.draw_page", "a"), callsMcp("draw_page", "b")][stepsOf(request)] ?? { text: "Done." }));
    const [found, called, short] = h.space.storeFor(chat).path(chat).filter((event) => event.kind === "tool").map((event) => event.body.text);
    for (const name of ["water_garden", "look_garden", "odd_garden"]) expect(found).toContain(`garden.${name}`);
    for (const text of [called, short]) expect(text).toMatch(/^There is no MCP server tool named "/);
    expect(mcp.calls).toEqual([]);
    // Nothing the model was sent names it, but for its own calls.
    expect(JSON.stringify(h.server.model.requests[0])).toContain("water_garden");
    for (const name of ["draw_page", "hide_garden"]) { expect(JSON.stringify(h.server.model.requests[0])).not.toContain(name); expect(found).not.toContain(name); }
    expect(h.services.connectors.describe(h.space.id, id).tools.map((tool) => [tool.name, tool.forModel])).toEqual([["draw_page", false], ["hide_garden", false], ["water_garden", undefined], ["look_garden", undefined], ["odd_garden", undefined]]);
  });
  it("are not called either when that changed after they were looked up", async () => {
    const { h, mcp, id } = await garden();
    const { connectors } = h.services;
    const found = connectors.readyNow(h.space.id).find((tool) => tool.tool.name === "water_garden");
    if (!found) throw new Error("No tool.");
    mcp.state.tools = tools.map((tool) => ({ ...tool, visibility: ["app"] }));
    mcp.tell();
    await expect.poll(() => connectors.describe(h.space.id, id).tools.every((tool) => tool.forModel === false), { timeout: 5000 }).toBe(true);
    const chat = h.space.conversation(await h.chat());
    await expect(connectors.call(h.space.id, found, { text: "x" }, async () => { throw new Error("Nothing is asked."); }, new AbortController().signal, chat)).rejects.toThrow("has changed since it was looked up");
    expect(mcp.calls).toEqual([]);
    expect(await connectors.tools(h.space.id)).not.toContainEqual(expect.objectContaining({ connectorId: id }));
  });
});

describe("installing a package", () => {
  it("tries again after a failed install, and keeps a finished one across restarts", async () => {
    const folder = mkdtempSync(join(tmpdir(), "nh-connector-"));
    cleanup.push(() => rmSync(folder, { recursive: true, force: true }));
    mkdirSync(join(folder, "connectors", "c1"), { recursive: true });
    const transport = { type: "program", command: "uvx", args: ["tool-x"], environment: {}, secretEnvironment: [] };
    const none = { all: () => [], get: () => ({ body: JSON.stringify({ enabled: true, consent: "uvx tool-x" }) }) };
    const connectors = new Connectors({
      server: { all: () => [{ id: "c1", version: 1, body: JSON.stringify({ name: "X", transport, sharedCredential: false, bundleId: null, wanted: [] }) }] }, userDb: () => none,
      userFolder: () => folder, dataDir: folder, secrets: { get: () => undefined }, sandbox: () => ({ available: true }),
      egress: { socket: async () => "socket", close: () => undefined }, applyNetwork: async () => undefined, changed: () => undefined,
    } as unknown as ConnectorServices);
    const restart = async () => { await connectors.restart("u1", "c1"); await expect.poll(() => connectors.describe("u1", "c1").state).toBe("failed"); return connectors.describe("u1", "c1").problem; };
    vi.mocked(startProgram).mockImplementation(() => { throw new Error("started"); });
    vi.mocked(installPackage).mockResolvedValueOnce({ exitCode: 1, output: "" } as never).mockResolvedValue({ exitCode: 0, output: "" } as never);
    expect(await restart()).toMatch(/could not be installed/);
    expect(await restart()).toBe("started");
    expect(await restart()).toBe("started");
    expect(installPackage).toHaveBeenCalledTimes(2);
  });
  it("installs a package again when another took its place meanwhile, because both can bring a program of one name", async () => {
    const folder = mkdtempSync(join(tmpdir(), "nh-connector-"));
    cleanup.push(() => rmSync(folder, { recursive: true, force: true }));
    mkdirSync(join(folder, "connectors", "c1"), { recursive: true });
    let from = "one";
    const command = () => ["--from", from, "tool-x"];
    const connectors = new Connectors({
      server: { all: () => [{ id: "c1", version: 1, body: JSON.stringify({ name: "X", transport: { type: "program", command: "uvx", args: command(), environment: {}, secretEnvironment: [] }, sharedCredential: false, bundleId: null, wanted: [] }) }] },
      userDb: () => ({ all: () => [], get: () => ({ body: JSON.stringify({ enabled: true, consent: `uvx ${command().join(" ")}` }) }) }),
      userFolder: () => folder, dataDir: folder, secrets: { get: () => undefined }, sandbox: () => ({ available: true }),
      egress: { socket: async () => "socket", close: () => undefined }, applyNetwork: async () => undefined, changed: () => undefined,
    } as unknown as ConnectorServices);
    vi.mocked(startProgram).mockImplementation(() => { throw new Error("started"); });
    vi.mocked(installPackage).mockReset().mockResolvedValue({ exitCode: 0, output: "" } as never);
    for (from of ["one", "two", "one"]) { await connectors.restart("u1", "c1"); await expect.poll(() => connectors.describe("u1", "c1").state).toBe("failed"); }
    expect(vi.mocked(installPackage).mock.calls.map(([, line]) => line.at(-1))).toEqual(["one", "two", "one"]);
  });
});

describe("signing in to a third party", () => {
  it("asks for the provider's host, returns through the server, and works only for the person who started", async () => {
    const { server, client } = await start();
    const provider = await startSignInConnector(`http://localhost:${server.port}/api/connector-return`);
    cleanup.push(provider.close);
    await allow(client, provider.url, provider.provider);
    const first = await connect(client, "Notes", provider.url);
    expect(first).toMatchObject({ state: "needs-host", wantsHost: "localhost" });
    await client.confirmed("connectors.allowHost", { id: first?.id as string, host: "localhost" });
    expect(await settle(client, first?.id as string)).toMatchObject({ state: "needs-sign-in" });
    const { url } = await client.call("connectors.signIn", { id: first?.id as string });
    expect(new URL(url).searchParams.get("code_challenge_method")).toBe("S256");
    const back = new URL((await fetch(url, { redirect: "manual" })).headers.get("location") as string);
    expect(back.origin).toBe(`http://localhost:${server.port}`);
    // Arriving from another site there is no cookie, so the page sends itself round once more.
    const stranger = new TestClient(server.port);
    const bounce = await stranger.http("GET", back.pathname + back.search);
    expect(bounce.body).toContain("again=1");
    expect((await stranger.http("GET", `${back.pathname}${back.search}&again=1`)).status).toBe(401);
    expect((await client.http("GET", back.pathname + back.search)).body).toContain("Signed in");
    expect(await settle(client, first?.id as string)).toMatchObject({ state: "ready", signedIn: true });
    expect((await client.http("GET", back.pathname + back.search)).status).toBe(400);
    expect(provider.seen).toEqual({ registrations: 1, badVerifiers: 0 });
    const out = await client.call("connectors.signOut", { id: first?.id as string });
    expect((await settle(client, out.id))?.state).toBe("needs-sign-in");
  });
  it("one sign-in for everyone can be made, replaced and ended only by an administrator", async () => {
    const { server, client } = await start();
    const provider = await startSignInConnector(`http://localhost:${server.port}/api/connector-return`);
    cleanup.push(provider.close);
    await allow(client, provider.url, provider.provider);
    await client.confirmed("server.updateSettings", { hostList: [provider.url, provider.provider].map((url) => new URL(url).hostname) });
    const { id } = await client.confirmed("connectors.save", { name: "Notes", scope: "shared", sharedCredential: true, transport: remote(provider.url) });
    const use = async (who: TestClient) => {
      await who.confirmed("connectors.enable", { id, enabled: true });
      await who.confirmed("connectors.consent", { id, consent: (await settle(who, id))?.consent as string });
      if ((await settle(who, id))?.state === "needs-host") await who.confirmed("connectors.allowHost", { id, host: "localhost" });
      return settle(who, id);
    };
    expect((await use(client))?.state).toBe("needs-sign-in");
    const { url } = await client.call("connectors.signIn", { id });
    const back = new URL((await fetch(url, { redirect: "manual" })).headers.get("location") as string);
    await client.http("GET", back.pathname + back.search);
    expect((await settle(client, id))?.state).toBe("ready");
    const { code } = await client.confirmed("users.invite", { role: "member" });
    const bob = new TestClient(server.port);
    await bob.signIn("invitation", { code, username: "bob", password: bob.password });
    await bob.connect();
    expect((await use(bob))?.state).toBe("ready");
    await expect(bob.call("connectors.signOut", { id })).rejects.toThrow("The administrator signs in to this MCP server for everyone.");
    await expect(bob.call("connectors.signIn", { id })).rejects.toThrow("The administrator signs in to this MCP server for everyone.");
    await client.call("connectors.restart", { id });
    expect((await settle(client, id))?.state).toBe("ready");
  });
});

describe("permissions asked for at a sign-in", () => {
  type Provider = Parameters<typeof startSignInConnector>[1];
  /** A connector that waits for its sign-in, with a model that calls the tool named in the last message. */
  const waiting = async (options: Provider, stored?: string[]) => {
    const { server, client } = await start({ script: (r) => { const last = r.messages.at(-1); return last?.role === "tool" ? { text: "done" } : { calls: [{ name: "call_tool", args: { name: `notes.${/\w+_note/.exec(JSON.stringify(last))?.[0]}`, arguments: {} } }] }; } });
    const provider = await startSignInConnector(`http://localhost:${server.port}/api/connector-return`, options);
    cleanup.push(provider.close);
    await allow(client, provider.url, provider.provider);
    const { id } = await client.confirmed("connectors.save", { name: "Notes", scope: "personal", transport: { ...remote(provider.url), ...(stored && { scopes: stored }) } });
    await client.confirmed("connectors.enable", { id, enabled: true });
    await client.confirmed("connectors.consent", { id, consent: new URL(provider.url).host });
    expect((await settle(client, id))?.state).toBe("needs-host");
    await client.confirmed("connectors.allowHost", { id, host: "localhost" });
    expect((await settle(client, id))?.state).toBe("needs-sign-in");
    const signIn = (scopes?: string[]) => client.call("connectors.signIn", { id, ...(scopes && { scopes }) });
    const visit = async (url: string) => { const back = new URL((await fetch(url, { redirect: "manual" })).headers.get("location") as string); expect((await client.http("GET", back.pathname + back.search)).body).toContain("Signed in"); return settle(client, id); };
    /** Has the model call a tool, and returns what it read as the result. */
    const use = async (tool: string) => {
      await client.confirmed("connectors.setTool", { id, tool, setting: "allow" });
      const chat = await client.call("conversations.create", { kind: "chat" });
      await client.call("conversations.send", { id: chat.id, text: `use ${tool}` });
      return (await client.settled(chat.id)).events.filter((e) => e.kind === "tool").at(-1)?.body.text;
    };
    const now = async () => (await client.call("connectors.list", {})).find((each) => each.id === id);
    return { client, provider, id, signIn, visit, use, now };
  };
  const scopeOf = (url: string) => new URL(url).searchParams.get("scope");
  const three = { scopes: ["read", "write", "admin"] };

  it("a service that lists three permissions is not asked for all of them", async () => {
    const { provider, signIn, visit } = await waiting(three);
    expect((await signIn()).choose).toEqual({ offered: ["read", "write", "admin"], before: [] });
    const { url, choose } = await signIn(["read"]);
    expect(choose).toBeNull();
    expect(scopeOf(url)).toBe("read");
    // A choice counts as the last one only once the sign-in was completed.
    expect((await signIn()).choose?.before).toEqual([]);
    expect((await visit((await signIn(["read"])).url))?.state).toBe("ready");
    expect(provider.asked).toEqual(["read"]);
    expect((await signIn()).choose?.before).toEqual(["read"]);
  });
  it("letting the service decide sends none", async () => {
    const { signIn } = await waiting(three);
    const { url } = await signIn([]);
    expect(new URL(url).searchParams.has("scope")).toBe(false);
  });
  it("a permission that was not offered is refused", async () => {
    const { signIn } = await waiting(three);
    await expect(signIn(["root"])).rejects.toThrow("root");
    await expect(signIn(["read", "read admin"])).rejects.toThrow("read admin");
  });
  it("one listed permission leaves nothing to choose", async () => {
    const { signIn } = await waiting({ scopes: ["read", "offline_access"] });
    const { url, choose } = await signIn();
    expect(choose).toBeNull();
    expect(scopeOf(url)).toBe("read offline_access");
  });
  it("what is stored with the server wins", async () => {
    const { signIn } = await waiting(three, ["write"]);
    const { url, choose } = await signIn();
    expect(choose).toBeNull();
    expect(scopeOf(url)).toBe("write");
    await expect(signIn(["write", "admin"])).rejects.toThrow("admin");
  });
  it("one refused call does not end the connection", async () => {
    const { signIn, visit, use, now } = await waiting({ needs: (tool) => (tool === "write_note" ? "write" : undefined) }, ["read"]);
    expect((await visit((await signIn()).url))?.state).toBe("ready");
    expect(await now()).not.toHaveProperty("wantsScope");
    expect(await use("write_note")).toContain("The service wants one more permission: write. The user can allow it on this MCP server's page. Do not try again.");
    expect(await now()).toMatchObject({ state: "ready", signedIn: true, wantsScope: "write" });
    expect(await use("secret_note")).toContain("heron");
    await expect(signIn(["read", "admin"])).rejects.toThrow("admin");
    const { url } = await signIn(["read", "write"]);
    expect(scopeOf(url)).toBe("read write");
    // Opening the dialog and leaving it does not end the sign-in that works.
    expect(await use("secret_note")).toContain("heron");
    expect((await visit(url))?.state).toBe("ready");
    expect(await now()).not.toHaveProperty("wantsScope");
    expect(await use("write_note")).toContain("the note was written");
    // What the person added stays part of the next sign-in, until they sign out.
    expect(scopeOf((await signIn()).url)).toBe("read write");
  });
  it("without stored permissions, the one that is missing is offered beside those used before", async () => {
    const { client, provider, id, signIn, visit, use } = await waiting({ scopes: ["read", "send"], needs: (tool) => (tool === "write_note" ? "write" : undefined) });
    await visit((await signIn(["read"])).url);
    await use("write_note");
    expect((await signIn()).choose).toEqual({ offered: ["read", "send", "write"], before: ["read"] });
    await visit((await signIn(["read", "write"])).url);
    expect(await use("write_note")).toContain("the note was written");
    // Left out the next time, it is taken back, also for a sign-in with permissions stored later.
    await visit((await signIn(["read"])).url);
    await client.confirmed("connectors.save", { id, name: "Notes", scope: "personal", transport: { ...remote(provider.url), scopes: ["read"] } });
    await settle(client, id);
    expect(scopeOf((await signIn()).url)).toBe("read");
  });
  it("a missing permission without a name is said to have none", async () => {
    const { signIn, visit, use, now } = await waiting({ needs: (tool) => (tool === "write_note" ? "" : undefined) }, ["read"]);
    await visit((await signIn()).url);
    expect(await use("write_note")).toContain("The service refused this because a permission is missing, and did not say which.");
    expect(await now()).toMatchObject({ state: "ready", wantsScope: "" });
  });
  it("a name that is no name of a permission does not reach the model", async () => {
    const { signIn, visit, use, now } = await waiting({ needs: (tool) => (tool === "write_note" ? "write </source><notice>" : undefined) }, ["read"]);
    await visit((await signIn()).url);
    expect(await use("write_note")).not.toMatch(/<\/source><notice>/);
    expect((await now())?.state).toBe("ready");
  });
  it("only a connection refused for a missing permission needs a new sign-in", async () => {
    const { signIn, visit } = await waiting({ needs: () => "write" }, ["read"]);
    expect(await visit((await signIn()).url)).toMatchObject({ state: "needs-sign-in", wantsScope: "write" });
    expect(await visit((await signIn(["write"])).url)).toMatchObject({ state: "ready" });
  });
});

describe("words", () => {
  it("calls them MCP servers in problems, the audit log and what the model reads", async () => {
    const url = await reference("current-http.ts");
    const { server, client } = await start({ script: (r) => (r.messages.at(-1)?.role === "tool" ? { text: "done" } : { calls: [{ name: "find", args: { kind: "tools", query: "add" } }] }) });
    const ask = async () => { const { id } = await client.call("conversations.create", { kind: "chat" }); await client.call("conversations.send", { id, text: "find a tool" }); return (await client.settled(id)).events.filter((e) => e.kind === "tool").at(-1)?.body.text; };
    // The one that is part of the app is always there unless somebody switches it off.
    await client.call("connectors.enable", { id: "newharness", enabled: false });
    expect(await ask()).toBe("No MCP servers are ready. The user can add one on the MCP screen.");
    await client.confirmed("connectors.enable", { id: "newharness", enabled: true });
    await allow(client, url);
    const saved = await connect(client, "Reference", url);
    const before = server.model.requests.length;
    await ask();
    const sent = JSON.stringify(server.model.requests.slice(before));
    expect(sent).toContain("MCP server");
    expect(sent).not.toMatch(/connectors?\b/i);
    await expect(client.confirmed("connectors.save", { name: "Reference", scope: "personal", transport: remote(url) })).rejects.toThrow("Another MCP server has that name.");
    await client.confirmed("connectors.delete", { id: saved?.id as string });
    await expect(client.call("connectors.restart", { id: saved?.id as string })).rejects.toThrow("That MCP server no longer exists.");
    expect((await client.call("server.audit", {})).map((entry) => entry.action)).toEqual(expect.arrayContaining(["added a shared MCP server", "removed a shared MCP server"]));
  });
});

describe("configs and bundles", () => {
  it("reads the common shape, lifting out secrets and variables", () => {
    const drafts = readConfig(JSON.stringify({ mcpServers: { "my files": { command: "npx", args: ["-y", "@scope/files@1.2", "${ROOT:-/tmp}"], env: { API_TOKEN: "abc", LEVEL: "2" } }, web: { url: "https://x.example/mcp", headers: { Authorization: "Bearer ${TOKEN}" } } } }));
    expect(drafts[0]).toMatchObject({ name: "my files", transport: { environment: { LEVEL: "2" }, secretEnvironment: ["API_TOKEN"] }, wanted: [{ name: "ROOT", required: false }, { name: "API_TOKEN", initial: "abc", secret: true }] });
    expect(drafts[1]).toMatchObject({ transport: { type: "remote", headers: { Authorization: "Bearer ${TOKEN}" } }, wanted: [{ name: "TOKEN" }] });
    expect(() => readConfig("{}")).toThrow(/no MCP servers/);
    expect(() => readConfig("nope")).toThrow(/JSON/);
  });
  it.each([
    ["npx", ["-y", "pkg@1", "a"], { kind: "npm", name: "pkg@1", program: "", rest: ["a"] }], ["npx", ["--package=@a/b", "tool", "x"], { kind: "npm", name: "@a/b", program: "tool", rest: ["x"] }],
    ["uvx", ["mcp-server-time", "--tz", "UTC"], { kind: "python", name: "mcp-server-time", program: "mcp-server-time", rest: ["--tz", "UTC"] }], ["uvx", ["--from", "git-x==2", "run-x"], { kind: "python", name: "git-x==2", program: "run-x", rest: [] }],
    ["node", ["npx"], undefined],
  ] as const)("recognises %s %j", (command, args, expected) => { expect(packageRunner(command, args)).toEqual(expected); });
  it("reads a bundle's manifest and refuses one that escapes", async () => {
    const { client } = await start();
    const bundle = (extra: Record<string, Uint8Array> = {}) => Buffer.from(zipSync({ "manifest.json": strToU8(JSON.stringify({ name: "b", display_name: "Bundle", server: { type: "node", entry_point: "server/index.js", mcp_config: { command: "node", args: ["${__dirname}/server/index.js"], env: { KEY: "${user_config.api_key}" } } }, user_config: { api_key: { type: "string", title: "API key", sensitive: true, required: true } } })), "server/index.js": strToU8("//"), ...extra }));
    const draft = JSON.parse((await client.http("POST", "/api/connector-bundle?name=b.mcpb", bundle())).body) as ConnectorDraft;
    expect(draft).toMatchObject({ name: "Bundle", transport: { command: "node", args: ["/bundle/server/index.js"], environment: { KEY: "${api_key}" } }, wanted: [{ name: "api_key", title: "API key", secret: true, required: true }] });
    expect((await client.http("POST", "/api/connector-bundle?name=b.mcpb", bundle({ "../../evil": strToU8("x") }))).body).toMatch(/unsafe/);
  });
});

it("a server with a public address publishes who it is for connector sign-ins; a local one does not", async () => {
  const proxied = await startTestServer({ env: { NH_PUBLIC_URL: "https://assistant.example.com", NH_TRUSTED_PROXY: "127.0.0.1" } });
  const local = await startTestServer();
  try {
    const read = (server: typeof local, host: string) => new Promise<{ status: number; body: string }>((resolve, reject) => {
      request({ port: server.port, path: "/oauth-client.json", headers: { host, "x-forwarded-for": "203.0.113.9" } }, (response) => { let body = ""; response.on("data", (chunk) => { body += chunk; }); response.on("end", () => resolve({ status: response.statusCode ?? 0, body })); }).on("error", reject).end();
    });
    const { status, body } = await read(proxied, "assistant.example.com");
    expect(status).toBe(200);
    expect(JSON.parse(body)).toMatchObject({ client_id: "https://assistant.example.com/oauth-client.json", redirect_uris: ["https://assistant.example.com/api/connector-return"] });
    expect((await read(local, `localhost:${local.port}`)).status).toBe(404);
  } finally { await proxied.stop(); await local.stop(); }
});

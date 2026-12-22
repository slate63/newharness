import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { request } from "node:http";
import { spawn } from "node:child_process";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it, vi } from "vitest";
import { strToU8, zipSync } from "../../packages/core/node_modules/fflate/esm/browser.js";
import { packageRunner, readConfig } from "../../packages/core/src/connectors/config.ts";
import { type ConnectorServices, Connectors } from "../../packages/core/src/connectors/manager.ts";
import { installPackage, startProgram } from "../../packages/core/src/workspace/programs.ts";
import type { ConnectorDraft } from "../../packages/protocol/src/index.ts";
import { TestClient } from "../fixtures/client.ts";
import { startSignInConnector } from "../fixtures/mcp/oauth-http.ts";
import { startTestServer } from "../fixtures/server.ts";

/** The same on every machine: without the command sandbox. With it is what `pnpm test:security` tests. */
vi.mock(import("../../packages/core/src/workspace/sandbox-status.ts"), async (original) => ({ ...await original(), checkSandbox: async () => ({ available: false, reason: "The sandbox is off in this test." }) }));
vi.mock(import("../../packages/core/src/workspace/programs.ts"), async (original) => ({ ...await original(), installPackage: vi.fn(), startProgram: vi.fn() }));

const cleanup: (() => unknown)[] = [];
afterEach(async () => { for (const stop of cleanup.splice(0)) await stop(); });
const reference = (file: string) => new Promise<string>((resolve) => {
  const child = spawn(process.execPath, [fileURLToPath(new URL(`../fixtures/mcp/${file}`, import.meta.url))], { stdio: ["ignore", "pipe", "ignore"] });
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
    await expect(bob.call("connectors.signOut", { id })).rejects.toThrow(/administrator/);
    await expect(bob.call("connectors.signIn", { id })).rejects.toThrow(/administrator/);
    await client.call("connectors.restart", { id });
    expect((await settle(client, id))?.state).toBe("ready");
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

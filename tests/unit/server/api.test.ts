import { readdirSync } from "node:fs";
import { request } from "node:http";
import { connect } from "node:net";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { Backoff } from "../../../packages/core/src/accounts/backoff.ts";
import { ApiKeys } from "../../../packages/core/src/accounts/api-keys.ts";
import { totpCode } from "../../../packages/core/src/accounts/second-factor.ts";
import { diagnostics } from "../../../packages/core/src/server/upkeep.ts";
import { writeServerSettings } from "../../../packages/core/src/storage/settings.ts";
import { Store } from "../../../packages/core/src/storage/database.ts";
import { methodAccess, methods, type MethodName } from "../../../packages/protocol/src/index.ts";
import { TestClient } from "../../fixtures/client.ts";
import { startTestServer, type TestServer } from "../../fixtures/server.ts";

const running: TestServer[] = [];
afterEach(async () => { await Promise.all(running.splice(0).map((server) => server.stop())); });
const password = "correct horse battery";

type Answer = { status: number; result?: unknown; error?: { code: string; message: string }; headers: Headers };
async function start(options?: Parameters<typeof startTestServer>[0]) {
  const server = await startTestServer(options);
  running.push(server);
  const ada = await server.administrator();
  const address = `http://localhost:${server.port}`;
  const api = async (key: string, method: string, params?: unknown, more: { confirm?: object; headers?: Record<string, string> } = {}): Promise<Answer> => {
    const response = await fetch(`${address}/api/v1/${method}`, { method: "POST", headers: { authorization: `Bearer ${key}`, ...more.headers }, body: JSON.stringify({ params, ...(more.confirm ? { confirm: more.confirm } : {}) }) });
    return { status: response.status, headers: response.headers, ...((await response.json()) as object) };
  };
  const make = async (client: TestClient, access: "read" | "change", expiresAt: string | null = null) => client.confirmed("apiKeys.create", { name: "Script", access, expiresAt });
  const member = async (username = "bob") => {
    const { code } = await ada.confirmed("users.invite", { role: "member" });
    const bob = new TestClient(server.port);
    await bob.signIn("invitation", { code, username, password: bob.password });
    await bob.connect();
    return bob;
  };
  return { server, ada, address, api, make, member };
}

it("every method says what a key may do with it", () => {
  expect(Object.keys(methods).filter((method) => !["read", "change", "browser"].includes(methodAccess[method as MethodName]))).toEqual([]);
});

describe("API keys", () => {
  it("run a method as their owner, are shown once, and are not kept anywhere", async () => {
    const { server, ada, api, make } = await start();
    await expect(ada.call("apiKeys.create", { name: "x", access: "read" })).rejects.toMatchObject({ code: "password-required" });
    const { key, id, start: begins } = await make(ada, "change");
    expect(key).toMatch(/^nh_[0-9a-z]{12}_[\w-]{43}$/);
    expect(key.startsWith(begins)).toBe(true);
    const made = await api(key, "projects.create", { name: "From a script" });
    expect(made).toMatchObject({ status: 200, result: { name: "From a script" } });
    expect(await ada.call("projects.list", {})).toHaveLength(1);
    const [listed] = await ada.call("apiKeys.list", {});
    expect(listed).toMatchObject({ id, name: "Script", access: "change", start: begins, expiresAt: null, lastUsedAt: expect.any(String) });
    const secret = key.split("_").slice(2).join("_");
    await api(key, "no.such", {});
    await api(key, "projects.create", { name: 5 });
    const { db, spaces } = server.core.services;
    const kept = [db, spaces.get((await ada.call("server.info", {})).user.id).db].flatMap((tables) => tables.tables().map((name) => JSON.stringify(tables.all(`SELECT * FROM "${name}"`))));
    for (const text of [...kept, ...server.log, JSON.stringify(listed), JSON.stringify(await ada.call("server.audit", {})), diagnostics(server.core.services, server.core.services.logLines)]) expect(text).not.toContain(secret);
    expect((await ada.call("server.audit", {}))[0]).toMatchObject({ user: "ada", action: "made an API key", detail: `${begins}, reading and changing` });
  });

  it("answer like the WebSocket when something is wrong", async () => {
    const { ada, api, make, address } = await start();
    const { key } = await make(ada, "change");
    expect(await api(key, "no.such")).toMatchObject({ status: 404, error: { code: "not-found" } });
    for (const name of ["__proto__", "constructor", "toString", "projects.list/", "", "%2e%2e/health"]) expect([404, 200], name).toContain((await api(key, name)).status === 200 ? 0 : 404);
    expect(await api(key, "projects.create", {})).toMatchObject({ status: 400, error: { code: "invalid", message: expect.stringContaining("name") } });
    const removed = { username: "ada" };
    expect(await api(key, "account.deleteEverything", removed)).toMatchObject({ status: 403, error: { code: "password-required" } });
    expect(await api(key, "account.deleteEverything", removed, { confirm: { password: "wrong password" } })).toMatchObject({ status: 403, error: { code: "wrong-password" } });
    const raw = (body: string, headers = {}) => fetch(`${address}/api/v1/projects.create`, { method: "POST", headers: { authorization: `Bearer ${key}`, ...headers }, body });
    for (const body of ["{", "[]", "null", "5", '"x"', '{"name":"direct"}', '{"params":{"name":"x"},"password":"x"}', '{"params":{"name":"x"},"confirm":"x"}']) expect([body, (await raw(body)).status]).toEqual([body, 400]);
    // Deeply nested or full of odd names, it is still only refused.
    expect((await raw(`{"params":${"[".repeat(500_000)}${"]".repeat(500_000)}}`)).status).toBe(400);
    expect((await raw('{"params":{"name":"p","__proto__":{"role":"administrator"},"constructor":{"prototype":{"x":1}}}}')).status).toBe(200);
    expect(({} as Record<string, unknown>).x).toBeUndefined();
    const get = await fetch(`${address}/api/v1/projects.list`, { headers: { authorization: `Bearer ${key}` } });
    expect([get.status, get.headers.get("allow")]).toEqual([405, "POST"]);
    expect((await fetch(`${address}/api/v1/projects.list`, { method: "POST", headers: { authorization: `Bearer ${key}` } })).status).toBe(200);
  });

  it("refuse a huge body, with or without its size", async () => {
    const { server, ada, make } = await start();
    const { key } = await make(ada, "change");
    const send = (headers: Record<string, string | number>, chunks: number, path = "/api/v1/projects.create") => new Promise<number>((resolve, reject) => {
      const sent = request({ host: "127.0.0.1", port: server.port, method: "POST", path, headers: { host: `localhost:${server.port}`, authorization: `Bearer ${key}`, ...headers } }, (response) => { resolve(response.statusCode ?? 0); sent.destroy(); });
      sent.on("error", reject);
      for (let index = 0; index < chunks; index++) sent.write(Buffer.alloc(1_000_000, 32));
      if (!headers["content-length"]) sent.end();
    });
    expect(await send({ "content-length": 5_000_000_000 }, 1)).toBe(413);
    expect(await send({}, 5)).toBe(413);
    expect(await send({}, 3)).toBe(400);
    // The answer has to arrive although the sender is still busy. Hanging up at once lost it now and then, so this asks often.
    const answers = new Set<number>();
    for (let round = 0; round < 25; round++) { answers.add(await send({ "content-length": 40_000_000 }, 40)); answers.add(await send({}, 12)); }
    expect([...answers]).toEqual([413]);
    const skill = "/api/skill?name=large.zip";
    for (let round = 0; round < 3; round++) expect(await send({ "content-length": 60_000_000 }, 60, skill)).toBe(400);
  });

  it("work only as a key: never the cookie, never another site, never in the address", async () => {
    const { ada, api, make, address } = await start();
    const { key } = await make(ada, "read");
    expect((await ada.http("POST", "/api/v1/projects.list", "{}")).status).toBe(401);
    const { id } = await ada.call("conversations.create", { kind: "chat" });
    // A key beside a good cookie decides alone, also where files go in.
    expect((await ada.http("POST", "/api/v1/projects.list", "{}", { authorization: "Bearer nh_wrong" })).status).toBe(401);
    expect((await ada.http("POST", `/api/upload?conversation=${id}&name=a.txt`, "x", { authorization: "Bearer nh_wrong" })).status).toBe(401);
    expect((await ada.http("POST", `/api/upload?conversation=${id}&name=a.txt`, "x", { authorization: `Bearer ${key}` })).status).toBe(403);
    expect((await fetch(`${address}/api/v1/projects.list?key=${key}`, { method: "POST" })).status).toBe(401);
    for (const authorization of ["", "Bearer", "Bearer ", `Basic ${btoa(`ada:${key}`)}`, key, "Bearer session"]) expect((await api("", "projects.list", {}, { headers: { authorization } })).status, authorization).toBe(401);
    for (const origin of ["https://evil.example", "null", `http://localhost:1`]) expect((await api(key, "projects.list", {}, { headers: { origin } })).status, origin).toBe(403);
    expect((await api(key, "projects.list", {}, { headers: { origin: address } })).status).toBe(200);
    const ask = await fetch(`${address}/api/v1/projects.list`, { method: "OPTIONS", headers: { origin: "https://evil.example", "access-control-request-method": "POST", "access-control-request-headers": "authorization" } });
    expect(ask.ok).toBe(false);
    expect([...ask.headers.keys()].filter((name) => name.startsWith("access-control"))).toEqual([]);
    // Nothing that belongs to a browser's session takes a key.
    expect((await fetch(`${address}/api/connector-return?state=x&code=y`, { headers: { authorization: `Bearer ${key}` } })).status).toBe(200);
    expect(await (await fetch(`${address}/api/session`, { headers: { authorization: `Bearer ${key}` } })).json()).toMatchObject({ state: "signed-out" });
    const upgrade = await new Promise<string>((resolve) => {
      const socket = connect(Number(new URL(address).port), "127.0.0.1", () => socket.write(`GET /api/protocol HTTP/1.1\r\nHost: ${new URL(address).host}\r\nOrigin: ${address}\r\nAuthorization: Bearer ${key}\r\nConnection: Upgrade\r\nUpgrade: websocket\r\nSec-WebSocket-Version: 13\r\nSec-WebSocket-Key: ${btoa("0123456789abcdef")}\r\n\r\n`));
      socket.once("data", (data) => { resolve(String(data).split("\r\n")[0] as string); socket.destroy(); });
    });
    expect(upgrade).toContain("401");
  });

  it("never make, list or remove keys, and never touch a password or a second factor", async () => {
    const { ada, api, make, member } = await start();
    const bob = await member();
    const { key, id } = await make(ada, "change");
    const bobId = (await bob.call("server.info", {})).user.id;
    const tries: [MethodName, object][] = [
      ["apiKeys.create", { name: "again", access: "change" }], ["apiKeys.list", {}], ["apiKeys.remove", { id }], ["account.changePassword", { password: "another password" }], ["account.startSecondFactor", {}], ["account.finishSecondFactor", { code: "000000" }],
      ["account.removeSecondFactor", {}], ["users.resetCode", { id: bobId }], ["users.removeSecondFactor", { id: bobId }],
      ["connectors.finishSignIn", { id: "x", address: "http://localhost:47813/return?code=x&state=y" }], ["connectors.nextcloudStart", { address: "https://cloud.example" }],
      ["folders.list", {}], ["folders.save", { name: "papers", writable: false, people: [bobId] }],
      ["presence.set", { looking: true, conversationId: null }], ["notices.addDevice", { kind: "ntfy", name: "x", url: "https://ntfy.sh" }], ["notices.updateDevice", { id: "x" }], ["notices.removeDevice", { id: "x" }], ["notices.setServer", { push: false, hosts: [] }],
      ["gitHosts.save", { address: "https://git.example", token: "x" }], ["gitHosts.remove", { id: "x" }], ["gitHosts.test", { id: "x" }],
      ["address.propose", { way: "front", url: "https://nas.example" }], ["address.startCheck", {}], ["address.use", { trustProxy: false }], ["address.setHome", { home: "192.168.1.20" }],
      ["address.renew", {}], ["address.remove", {}], ["address.setPlain", { allowed: true }],
      ["starts.newSecret", { id: "x" }],
      ["conversations.setGoal", { id: "x", goal: null }],
    ];
    expect(Object.entries(methodAccess).filter(([, access]) => access === "browser").map(([method]) => method).sort()).toEqual(tries.map(([method]) => method).sort());
    for (const [method, params] of tries) expect(await api(key, method, params, { confirm: { password } }), method).toMatchObject({ status: 403, error: { code: "refused", message: expect.stringContaining("API key cannot") } });
    expect(await ada.call("apiKeys.list", {})).toHaveLength(1);
  });

  it("for reading change nothing, by any method or on the side", async () => {
    const { server, ada, api, make, address } = await start();
    const { services } = server.core;
    const { key } = await make(ada, "read");
    const project = await ada.call("projects.create", { name: "P" });
    const workspace = await ada.call("workspaces.create", { name: "W", kind: "scratch" });
    const { id } = await ada.call("conversations.create", { kind: "chat" });
    await ada.say(id, "hello");
    await ada.call("memory.add", { text: "The user likes tea." });
    const connector = await ada.confirmed("connectors.save", { name: "Z", scope: "personal", transport: { type: "remote", url: "https://zanzibar.example/mcp", headers: {}, secretHeaders: [], clientId: "" } });
    const job = await ada.call("jobs.create", { prompt: "x", workspaceId: workspace.id, mode: "ask" });
    await expect.poll(async () => (await ada.call("jobs.list", {}))[0]?.state, { timeout: 10_000 }).not.toMatch(/queued|running/);
    const space = services.spaces.get((await ada.call("server.info", {})).user.id);
    const everything = () => JSON.stringify([
      ...[services.db, space.db].map((tables) => tables.tables().filter((name) => !["audit", "connection_log", "api_keys", "sign_in_failures"].includes(name)).map((name) => [name, tables.all(`SELECT * FROM "${name}"`)])),
      readdirSync(server.dir, { recursive: true }).map(String).filter((file) => !file.startsWith("data/database")).sort(),
    ]);
    // Titles and suggestions are written a moment after a reply, so begin once nothing moves any more.
    let before = "";
    for (let now = everything(); now !== before; now = everything()) { before = now; await new Promise((resolve) => { setTimeout(resolve, 700); }); }
    let woken = 0;
    const wake = services.connectors.wake.bind(services.connectors);
    services.connectors.wake = (userId) => { woken++; wake(userId); };
    const read: Partial<Record<MethodName, object>> = {
      "conversations.open": { id }, "conversations.openHelper": { id, callId: "x", taskId: "x" }, "conversations.closeHelper": { id, callId: "x", taskId: "x" }, "conversations.export": { id, format: "json" }, "conversations.performance": { id }, "conversations.contextLists": { id }, "projects.downloadFile": { id: project.id, fileId: "x" }, "panel.list": { conversationId: id }, "panel.content": { conversationId: id, id: "x" },
      "panel.frame": { conversationId: id, id: "x", theme: "light" }, "panel.download": { conversationId: id, id: "x" }, "connectors.readConfig": { text: '{"mcpServers":{"a":{"command":"node"}}}' }, "memory.readImport": { text: "- The user likes rain." }, "connectors.history": { id: connector.id }, "workspaces.files": { id: workspace.id, path: "" }, "workspaces.file": { id: workspace.id, path: "x" },
      "workspaces.download": { id: workspace.id }, "workspaces.sizes": { id: workspace.id }, "workspaces.findFiles": { id: workspace.id, query: "" }, "workspaces.branches": { id: workspace.id }, "workspaces.servers": { id: workspace.id }, "workspaces.instructions": { id: workspace.id }, "files.list": { conversationId: id }, "comments.list": { conversationId: id }, "workspaces.fileHistory": { id: workspace.id, path: "x" }, "files.text": { conversationId: id, id: "x" }, "files.download": { conversationId: id }, "changes.list": { conversationId: id }, "changes.overview": { conversationId: id }, "jobs.follow": { id: job.id, afterSeq: -1 }, "memory.list": { query: "tea" }, "skills.contents": { id: "x" }, search: { query: "hello" }, "web.pages": { conversationId: id }, "web.pageText": { conversationId: id, number: 1 }, "helpers.list": { projectId: project.id, workspaceId: workspace.id }, "helpers.read": { id: "x" }, "background.output": { conversationId: id, handle: "bg1" }, "starts.history": { id: "x" }, "library.attachment": { conversationId: id, id: "x" }, "panel.export": { conversationId: id, id: "x", format: "md" }, "research.get": { id: "x" }, "helpers.tryChoice": { text: "Look around" },
    };
    const refused: string[] = [];
    for (const method of Object.keys(methods) as MethodName[]) {
      const answer = await api(key, method, read[method] ?? {}, { confirm: { password } });
      if (methodAccess[method] === "read") { if (answer.error && !["not-found", "unavailable", "conflict"].includes(answer.error.code)) refused.push(`${method}: ${answer.status} ${answer.error.message}`); }
      else expect(answer, method).toMatchObject({ status: 403, error: { code: "refused", message: expect.stringMatching(/reading only|API key cannot/) } });
    }
    expect(refused).toEqual([]);
    for (const path of [`upload?conversation=${id}&name=x`, `project-file?project=${project.id}&name=x`, "skill?name=x.zip", "connector-bundle", "workspace?name=x.zip", `workspace-file?workspace=${workspace.id}&path=x`, "memory-import?name=x.txt"]) {
      const answer = await fetch(`${address}/api/${path}`, { method: "POST", headers: { authorization: `Bearer ${key}` }, body: "x" });
      expect([path, answer.status, await answer.text()]).toEqual([path, 403, expect.stringContaining("reading only")]);
    }
    expect(woken).toBe(0);
    expect(everything()).toBe(before);
  }, 40_000);

  it("wait after five wrong ones, and say for how long", async () => {
    const { ada, api, make } = await start();
    const { key } = await make(ada, "read");
    const wrong = `${key.slice(0, -43)}${"A".repeat(43)}`;
    for (let index = 0; index < 5; index++) expect((await api(wrong, "server.info")).status).toBe(401);
    const late = await api(key, "server.info");
    expect([late.status, Number(late.headers.get("retry-after"))]).toEqual([429, expect.closeTo(5, -1)]);
  });

  it("follow the same rules for a caller inside the core", async () => {
    const { server, ada } = await start();
    const { services, dispatch } = server.core;
    const { user } = await ada.call("server.info", {});
    const { id } = services.accounts.keys.create(user.id, { name: "in", access: "read" });
    const caller = { user, sessionId: "", by: { kind: "key" as const, id, access: "read" as const }, space: services.spaces.get(user.id), open: new Set<string>(), browser: "", origin: ada.origin, panelOrigin: ada.origin };
    expect(await dispatch(caller, { method: "projects.list" })).toEqual([]);
    await expect(dispatch(caller, { method: "projects.create", params: { name: "x" } })).rejects.toMatchObject({ code: "refused" });
    // What the caller claims about the person is not believed.
    services.accounts.keys.remove(user.id, id);
    await expect(dispatch(caller, { method: "projects.list" })).rejects.toThrow(/ended/);
  });

  it("reach only what their owner may", async () => {
    const { ada, api, make, member } = await start();
    const bob = await member();
    const { key } = await make(bob, "change");
    const adas = await make(ada, "read");
    const project = await ada.call("projects.create", { name: "Zanzibar" });
    expect((await api(key, "projects.list")).result).toEqual([]);
    expect((await api(key, "projects.update", { id: project.id, name: "x" })).status).toBe(404);
    for (const method of ["users.list", "server.settings", "server.audit", "users.invitations"]) expect(await api(key, method), method).toMatchObject({ status: 403, error: { message: "Only an administrator can do this." } });
    await expect(bob.call("apiKeys.remove", { id: adas.id })).rejects.toMatchObject({ code: "not-found" });
    expect(JSON.stringify(await bob.call("apiKeys.list", {}))).not.toContain(adas.start);
    // The role is looked up each time, not kept with the key.
    const bobId = (await bob.call("server.info", {})).user.id;
    await ada.confirmed("users.update", { id: bobId, role: "administrator" });
    expect((await api(key, "users.list")).status).toBe(200);
    await ada.confirmed("users.update", { id: bobId, role: "member" });
    expect((await api(key, "users.list")).status).toBe(403);
  });

  it("stop at once when removed, expired, or when their owner is signed out, disabled or deleted", async () => {
    const { server, ada, api, make, member } = await start();
    const bob = await member();
    const bobId = (await bob.call("server.info", {})).user.id;
    const { db } = server.core.services;
    const ended = async (key: string) => expect(await api(key, "server.info")).toMatchObject({ status: 401, error: { message: expect.stringContaining("removed or has expired") } });
    const fresh = async () => { const made = await make(bob, "read"); expect((await api(made.key, "server.info")).status).toBe(200); return made; };
    const removed = await fresh();
    await bob.call("apiKeys.remove", { id: removed.id });
    await ended(removed.key);
    await expect(make(bob, "read", new Date(Date.now() - 1000).toISOString())).rejects.toThrow(/future/);
    const old = await make(bob, "read", new Date(Date.now() + 3_600_000).toISOString());
    expect((await api(old.key, "server.info")).status).toBe(200);
    db.run("UPDATE api_keys SET expires_at = ? WHERE id = ?", Date.now() - 1, old.id);
    await ended(old.key);
    const signedOut = await fresh();
    await ada.confirmed("users.endSessions", { id: bobId });
    await ended(signedOut.key);
    await bob.signIn("signin", { username: "bob", password });
    await bob.connect();
    const changed = await fresh();
    await bob.confirmed("account.changePassword", { password: "another password" });
    await ended(changed.key);
    bob.password = "another password";
    const disabled = await fresh();
    await ada.confirmed("users.update", { id: bobId, disabled: true });
    await ended(disabled.key);
    await ada.confirmed("users.update", { id: bobId, disabled: false });
    await ended(disabled.key);
    await ada.confirmed("users.delete", { id: bobId, username: "bob" });
    expect(db.get("SELECT count(*) AS n FROM api_keys WHERE user_id = ?", bobId)?.n).toBe(0);
    expect((await api(disabled.key, "server.info")).status).toBe(401);
  });

  it("give nothing more when they end while a request is running, and wait in small numbers", async () => {
    const { server, ada, api, make } = await start();
    const { services } = server.core;
    const { key, id } = await make(ada, "read");
    let release = () => {};
    const held = new Promise<void>((resolve) => { release = resolve; });
    const list = services.workspaceManager.list.bind(services.workspaceManager);
    services.workspaceManager.list = async (space) => { await held; return list(space); };
    const answers = Array.from({ length: 20 }, () => api(key, "workspaces.list"));
    await expect.poll(async () => (await api(key, "server.info")).status).toBe(429);
    await ada.call("apiKeys.remove", { id });
    release();
    expect(new Set((await Promise.all(answers)).map((answer) => [answer.status, answer.result].join()))).toEqual(new Set(["401,"]));
    const next = await make(ada, "read");
    for (let index = 0; index < 25; index++) expect((await api(next.key, "server.info")).status).toBe(200);
  });

  it("are answered as done when their own request ends them", async () => {
    const { ada, api, make, member } = await start();
    const bob = await member();
    const { id: adaId } = (await ada.call("server.info", {})).user;
    const { id: bobId } = (await bob.call("server.info", {})).user;
    await ada.confirmed("users.update", { id: bobId, role: "administrator" });
    const confirm = { password };
    const bobs = await make(bob, "change");
    expect(await api(bobs.key, "users.endSessions", { id: bobId }, { confirm })).toMatchObject({ status: 200, result: {} });
    expect((await api(bobs.key, "server.info")).status).toBe(401);
    await bob.signIn("signin", { username: "bob", password });
    await bob.connect();
    const next = await make(bob, "change");
    expect(await api(next.key, "users.update", { id: bobId, disabled: true }, { confirm })).toMatchObject({ status: 200, result: { id: bobId, disabled: true } });
    expect((await api(next.key, "server.info")).status).toBe(401);
    await ada.confirmed("users.update", { id: bobId, disabled: false });
    await bob.signIn("signin", { username: "bob", password });
    await bob.connect();
    const last = await make(bob, "change");
    expect(await api(last.key, "account.deleteEverything", { username: "bob" }, { confirm })).toMatchObject({ status: 200, result: {} });
    expect((await api(last.key, "server.info")).status).toBe(401);
    expect((await ada.call("users.list", {})).map((user) => user.id)).toEqual([adaId]);
  });

  it("need the second factor this server requires, and its code where the password is asked for", async () => {
    const { server, api, make, member, address } = await start();
    const bob = await member();
    const { key } = await make(bob, "change");
    const { id } = await bob.call("conversations.create", { kind: "chat" });
    const { ticket } = await bob.call("conversations.export", { id, format: "json" });
    writeServerSettings(server.core.services.db, { requireSecondFactor: true });
    expect(await api(key, "conversations.list")).toMatchObject({ status: 403, error: { message: expect.stringContaining("second factor") } });
    expect((await fetch(`${address}/api/download/${ticket}`, { headers: { authorization: `Bearer ${key}` } })).status).toBe(403);
    expect((await fetch(`${address}/api/upload?conversation=${id}&name=x`, { method: "POST", headers: { authorization: `Bearer ${key}` }, body: "x" })).status).toBe(403);
    await expect(make(bob, "read")).rejects.toThrow(/second factor/);
    writeServerSettings(server.core.services.db, { requireSecondFactor: false });
    const { secret } = await bob.confirmed("account.startSecondFactor", {});
    const step = Math.floor(Date.now() / 30_000);
    await bob.call("account.finishSecondFactor", { code: totpCode(secret, step) });
    writeServerSettings(server.core.services.db, { requireSecondFactor: true });
    expect((await api(key, "conversations.list")).status).toBe(200);
    expect(await api(key, "account.export", {}, { confirm: { password } })).toMatchObject({ status: 403, error: { code: "second-factor-required" } });
    expect((await api(key, "account.export", {}, { confirm: { password, secondFactor: totpCode(secret, step) } })).status).toBe(200);
  });

  it("carry files both ways", async () => {
    const { ada, api, make, member, address } = await start();
    const { key } = await make(ada, "change");
    const other = await make(await member(), "change");
    const { id } = (await api(key, "conversations.create", { kind: "chat" })).result as { id: string };
    const as = (who: string) => ({ authorization: `Bearer ${who}` });
    const sent = await fetch(`${address}/api/upload?conversation=${id}&name=a.txt`, { method: "POST", headers: as(key), body: "hello" });
    expect([sent.status, await sent.json()]).toMatchObject([200, { name: "a.txt" }]);
    expect((await fetch(`${address}/api/upload?conversation=${id}&name=a.txt`, { method: "POST", headers: as(other.key), body: "hello" })).status).toBe(400);
    const { ticket } = (await api(key, "conversations.export", { id, format: "json" })).result as { ticket: string };
    expect((await fetch(`${address}/api/download/${ticket}`, { headers: as(other.key) })).status).toBe(404);
    expect((await fetch(`${address}/api/download/${ticket}`)).status).toBe(404);
    const got = await fetch(`${address}/api/download/${ticket}`, { headers: as(key) });
    expect([got.status, await got.text()]).toEqual([200, expect.stringContaining(id)]);
  });

  it("are described for programs, without the methods no key can use", async () => {
    const { address } = await start();
    const response = await fetch(`${address}/api/v1/openapi.json`);
    const text = await response.text();
    const description = JSON.parse(text) as { openapi: string; paths: Record<string, unknown>; components: { schemas: Record<string, unknown> } };
    expect([response.status, description.openapi]).toEqual([200, "3.1.0"]);
    const named = Object.keys(description.paths).filter((path) => path.startsWith("/api/v1/")).map((path) => path.slice(8)).sort();
    expect(named).toEqual((Object.keys(methods) as MethodName[]).filter((method) => methodAccess[method] !== "browser").sort());
    for (const [, name] of text.matchAll(/"#\/components\/schemas\/([^"]+)"/g)) expect(description.components.schemas).toHaveProperty([name as string]);
  });
});

describe("guessing a key", () => {
  let time = 1_800_000_000_000;
  let tables: Store["server"];
  let count = 0;
  const keysFor = (addresses: boolean) => new ApiKeys(tables, new Backoff(tables, () => time), () => time, addresses);
  beforeEach(() => {
    tables = new Store({ kind: "embedded", folder: null, prefix: `apikeys${count++}_` }).server;
    tables.run("INSERT INTO users (id, username, name_key, role, password_hash, created_at) VALUES ('u', 'ada', 'ada', 'member', 'x', 'x')");
  });
  const wrong = (key: string) => `${key.slice(0, -43)}${"A".repeat(43)}`;

  it("makes that key wait after five wrong ones, and lets it in again later", () => {
    const keys = keysFor(false);
    const { key } = keys.create("u", { name: "a", access: "read" });
    const second = keys.create("u", { name: "b", access: "read" });
    for (let index = 0; index < 5; index++) expect(keys.check(wrong(key), "1.1.1.1")).toMatchObject({ ok: false, problem: "That API key is wrong." });
    expect(keys.check(key, "2.2.2.2")).toMatchObject({ ok: false, retryAfterSeconds: 5 });
    expect(keys.check(second.key, "1.1.1.1").ok).toBe(true);
    time += 5001;
    expect(keys.check(key, "2.2.2.2").ok).toBe(true);
  });
  it("forgets the wrong ones when the right one is used", () => {
    const keys = keysFor(true);
    const { key } = keys.create("u", { name: "a", access: "read" });
    for (let round = 0; round < 3; round++) {
      for (let index = 0; index < 4; index++) expect(keys.check(wrong(key), "1.1.1.1")).toMatchObject({ problem: "That API key is wrong." });
      expect(keys.check(key, "1.1.1.1").ok).toBe(true);
    }
    // A key that has ended is no longer the right one.
    const gone = keys.create("u", { name: "b", access: "read" });
    keys.remove("u", gone.id);
    for (let index = 0; index < 4; index++) keys.check(wrong(key), "1.1.1.1");
    expect(keys.check(gone.key, "1.1.1.1").ok).toBe(false);
    keys.check(wrong(key), "1.1.1.1");
    expect(keys.check(key, "1.1.1.1")).toMatchObject({ ok: false, retryAfterSeconds: 5 });
  });
  it("makes an address wait where addresses can be told apart, whatever it tries", () => {
    const keys = keysFor(true);
    const { key } = keys.create("u", { name: "a", access: "read" });
    for (const text of ["nh_", "nh_x", `nh_000000000000_${"A".repeat(43)}`, "nh_\u0000", `nh_${"x".repeat(10_000)}`]) expect(keys.check(text, "1.1.1.1").ok).toBe(false);
    expect(keys.check(key, "1.1.1.1")).toMatchObject({ ok: false, retryAfterSeconds: 5 });
    expect(keys.check(key, "2.2.2.2").ok).toBe(true);
  });
  it("is not what a program with a removed key does, so others at its address go on", () => {
    const keys = keysFor(true);
    const gone = keys.create("u", { name: "a", access: "read" });
    const { key } = keys.create("u", { name: "b", access: "read" });
    keys.remove("u", gone.id);
    for (let index = 0; index < 20; index++) expect(keys.check(gone.key, "1.1.1.1")).toMatchObject({ ok: false, problem: expect.stringContaining("removed") });
    expect(keys.check(key, "1.1.1.1").ok).toBe(true);
    expect(tables.get("SELECT name FROM api_keys WHERE id = ?", gone.id)?.name).toBe("");
  });
  it("is limited to fifty keys for one person", () => {
    const keys = keysFor(false);
    for (let index = 0; index < 50; index++) keys.create("u", { name: "a", access: "read" });
    expect(() => keys.create("u", { name: "a", access: "read" })).toThrow(/most one person/);
  });
});

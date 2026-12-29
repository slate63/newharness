/**
 * A real server or core with its database.
 * @module-tag slow
 */
import { createDecipheriv, createECDH, hkdfSync, randomBytes } from "node:crypto";
import { mkdtempSync, readdirSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { readConfig } from "../../../apps/server/src/config.ts";
import { TestClient } from "../../fixtures/client.ts";
import { addressOf } from "../../../packages/core/src/address/address.ts";
import { hookHosts, hooksOf } from "../../../packages/core/src/hooks/store.ts";
import { insertResearch, openResearch, type StoredResearch } from "../../../packages/core/src/research/store.ts";
import { loggedPath } from "../../../packages/core/src/server/http.ts";
import { feedHosts } from "../../../packages/core/src/starts/feed.ts";
import { startIdOf } from "../../../packages/core/src/starts/present.ts";
import { startsOf } from "../../../packages/core/src/starts/starts.ts";
import { watcherOf } from "../../../packages/core/src/starts/watcher.ts";
import { checkWav, quietWav } from "../../../packages/core/src/voice/wav.ts";
import { originsOf } from "../../../packages/core/src/web/origin.ts";
import { interfaceHeaders, panelHeaders } from "../../../packages/core/src/web/policies.ts";
import type { StartDraft } from "../../../packages/protocol/src/index.ts";
import { startTestServer, type TestServer } from "../../fixtures/server.ts";

const running: TestServer[] = [];
const start = async (options?: Parameters<typeof startTestServer>[0]) => { const server = await startTestServer(options); running.push(server); return server; };
afterEach(async () => { await Promise.all(running.splice(0).map((server) => server.stop())); });

describe("G1: a fresh server", () => {
  it("makes the administrator with the code, chats, and remembers after a restart", async () => {
    const server = await start({ script: () => ({ text: "Hello from the model." }) });
    const client = await server.administrator();
    expect((await client.call("server.info", {})).user).toMatchObject({ username: "ada", role: "administrator" });
    const { id } = await client.call("conversations.create", { kind: "chat" });
    const view = await client.say(id, "Say hello");
    expect(view.events.at(-1)).toMatchObject({ kind: "assistant", body: { text: "Hello from the model." } });
    await expect.poll(async () => (await client.call("conversations.list", {}))[0]?.title).toBe("A short title");
    client.close();
    await server.stop();
    running.length = 0;
    const again = await start({ dir: server.dir, model: server.model, modelPort: server.modelPort });
    expect(again.setupCode()).toBe("");
    const back = new TestClient(again.port);
    expect(await back.signIn("signin", { username: "ada", password: back.password })).toMatchObject({ state: "signed-in" });
    await back.connect();
    expect((await back.call("conversations.open", { id })).events).toEqual(view.events);
  });
  it("answers only the sign-in page and health check to a stranger", async () => {
    const server = await start();
    const stranger = new TestClient(server.port);
    expect(await stranger.http("GET", "/api/session")).toMatchObject({ status: 200, body: expect.stringContaining('"setup"') });
    await expect(stranger.connect()).rejects.toThrow(/401/);
    expect((await stranger.http("GET", "/api/download/anything")).status).toBe(404);
    expect((await stranger.http("GET", "/api/protocol")).status).toBe(404);
  });
});

describe("signing in", () => {
  it("refuses requests from another site, for sign-in and for the protocol", async () => {
    const server = await start();
    const client = await server.administrator();
    const evil = new TestClient(server.port, "http://evil.example");
    expect((await evil.signIn("signin", { username: "ada", password: client.password })).status).toBe(403);
    expect((await new TestClient(server.port).signIn("signin", { username: "ada", password: client.password }, { "x-nh-request": "" })).status).toBe(403);
    evil.cookie = client.cookie;
    await expect(evil.connect()).rejects.toThrow(/401/);
    const reply = await client.http("GET", "/api/session", undefined, { host: "evil.example" });
    expect(reply.status).toBe(421);
  });
  it("sets a cookie script cannot read and other sites cannot send, only under /api", async () => {
    const server = await start();
    const client = new TestClient(server.port);
    const reply = await client.http("POST", "/api/setup", JSON.stringify({ code: server.setupCode(), username: "ada", password: client.password }));
    expect(reply.headers["set-cookie"]?.[0]).toMatch(/Path=\/api; HttpOnly; Secure; SameSite=Strict/);
  });
  it("slows wrong passwords and writes the audit log", async () => {
    const server = await start();
    const client = await server.administrator();
    const guess = new TestClient(server.port);
    for (let i = 0; i < 5; i++) expect((await guess.signIn("signin", { username: "ada", password: "wrong wrong" })).status).toBe(401);
    expect(await guess.signIn("signin", { username: "ada", password: client.password })).toMatchObject({ status: 429, retryAfterSeconds: 5 });
    await client.call("server.audit", {});
    const actions = (await client.call("server.audit", {})).map((entry) => entry.action);
    expect(actions).toEqual(expect.arrayContaining(["administrator created", "sign-in failed"]));
  });
  it("a revoked session is refused at once and its open page is closed", async () => {
    const server = await start();
    const first = await server.administrator();
    const second = new TestClient(server.port);
    await second.signIn("signin", { username: "ada", password: second.password });
    await second.connect();
    const other = (await first.call("account.sessions", {})).find((session) => !session.current);
    await expect(first.call("account.revokeSession", { id: other?.id as string })).rejects.toMatchObject({ code: "password-required" });
    await first.confirmed("account.revokeSession", { id: other?.id as string });
    await expect.poll(() => second.closeCode).toBe(4401);
    await expect(second.connect()).rejects.toThrow(/401/);
  });
});

describe("requests", () => {
  it("need valid parameters, a known name, and the password for sensitive ones", async () => {
    const server = await start();
    const client = await server.administrator();
    await expect(client.raw("conversations.create", { kind: "nonsense" })).rejects.toMatchObject({ code: "invalid" });
    await expect(client.raw("__proto__", {})).rejects.toMatchObject({ code: "not-found" });
    await expect(client.raw("server.updateSettings", { offline: true }, { password: "wrong wrong" })).rejects.toMatchObject({ code: "wrong-password" });
    await expect(client.confirmed("server.updateSettings", { hostList: ["not a host!"] })).rejects.toMatchObject({ code: "invalid" });
  });
  it("two browsers on one conversation see the same events", async () => {
    const server = await start({ script: () => ({ text: "one two three" }) });
    const a = await server.administrator();
    const b = new TestClient(server.port);
    await b.signIn("signin", { username: "ada", password: b.password });
    await b.connect();
    const { id } = await a.call("conversations.create", { kind: "chat" });
    await a.call("conversations.open", { id });
    await b.call("conversations.open", { id });
    await a.say(id, "go");
    const seen = (client: TestClient) => client.events.filter((e) => e.type === "conversation.event").map((e) => e.event.id);
    expect(seen(b)).toEqual(seen(a));
    expect(seen(a)).toHaveLength(3);
  });
  it("compact at a level within the range the interface offers, and what is open follows at once", async () => {
    const server = await start();
    const client = await server.administrator();
    const { id } = await client.call("conversations.create", { kind: "chat" });
    await client.say(id, "hi");
    for (const at of [0.25, 0.95]) await expect(client.call("settings.update", { compaction: { automatic: true, at } })).rejects.toThrow();
    client.events.length = 0;
    for (const at of [0.3, 0.9]) expect((await client.call("settings.update", { compaction: { automatic: true, at } })).compaction.at).toBe(at);
    const levels = () => client.events.flatMap((event) => (event.type === "conversation.context" && event.id === id ? [Math.round((event.context.compactAt / event.context.window) * 100)] : []));
    await expect.poll(levels).toEqual([30, 90]);
    client.close();
  });
  it("exports, and deletes everything", async () => {
    const server = await start({ script: () => ({ text: "A **reply**" }) });
    const client = await server.administrator();
    const { id } = await client.call("conversations.create", { kind: "chat" });
    await client.say(id, "zanzibar");
    const { ticket } = await client.call("conversations.export", { id, format: "markdown" });
    const file = await client.http("GET", `/api/download/${ticket}`);
    expect(file.body).toContain("zanzibar");
    expect(file.headers["content-disposition"]).toMatch(/^attachment/);
    expect((await client.http("GET", `/api/download/${ticket}`)).status).toBe(404);
    const archive = await client.confirmed("account.export", {});
    expect((await client.http("GET", `/api/download/${archive.ticket}`)).body.startsWith("PK")).toBe(true);
    await expect(client.confirmed("account.deleteEverything", { username: "ada" })).rejects.toThrow(/only administrator/);
  });
  it("exports the person's files, but nothing a link leads to", async () => {
    const server = await start();
    const client = await server.administrator();
    const { user } = await client.call("server.info", {});
    const folder = join(server.dir, "data", "users", user.id);
    const outside = mkdtempSync(join(tmpdir(), "nh-out-"));
    writeFileSync(join(outside, "secret.txt"), "not theirs");
    writeFileSync(join(folder, "own.txt"), "theirs");
    symlinkSync(join(outside, "secret.txt"), join(folder, "linked.txt"));
    symlinkSync(outside, join(folder, "linked-folder"));
    const { ticket } = await client.confirmed("account.export", {});
    const { body } = await client.http("GET", `/api/download/${ticket}`);
    expect(body).toContain("files/own.txt");
    expect(body).not.toContain("files/linked");
  });
});

/** PostgreSQL reads neither the zero character nor half a character in JSON, and refuses the whole of it. */
describe("a text that the database cannot read as JSON", () => {
  it("stops nothing: not what starts by itself, nor hooks or research", async () => {
    const server = await start({ script: () => ({ text: "Done." }) });
    const ada = await server.administrator();
    const { services } = server.core, odd = "Look \0 around \ud800 here";
    const space = services.spaces.get((await ada.call("server.info", {})).user.id);
    const usual: Omit<StartDraft, "name" | "prompt" | "when" | "does"> = { enabled: true, model: null, ifStillGoing: "after", withLast: false, tellMe: "never", whenAsked: "wait", tools: [] };
    const workspace = await ada.call("workspaces.create", { name: "W", kind: "scratch" });

    const chats = await ada.call("starts.save", { start: { ...usual, name: "Chats", prompt: odd, when: { kind: "repeat", cron: "0 0 1 1 *", timeZone: "UTC" }, does: { kind: "chat", projectId: null, web: false } } });
    const runs = [];
    for (let index = 0; index < 11; index++) {
      const { jobId, conversationId } = await ada.call("starts.runNow", { id: chats.id });
      runs.push(conversationId as string);
      await expect.poll(async () => (await ada.call("jobs.list", {})).find(({ id }) => id === jobId)?.state, { timeout: 10_000 }).toBe("finished");
    }
    // Kept as they came, as those of earlier versions are.
    expect(space.db.get("SELECT body FROM jobs LIMIT 1")?.body).toContain(String.raw`\u0000 around \ud800`);
    expect(runs.map((id) => startIdOf(space, id))).toEqual(runs.map(() => chats.id));
    expect(runs.map((id) => space.conversation(id).archived)).toEqual(runs.map((_, index) => index === 0));

    // What another program says is kept as well, and known again.
    const watcher = watcherOf(services), key = `entry ${odd}`;
    watcher.register("files", { host: () => null, look: async (_space, _start, state) => ({ state: { seen: `${odd} ${state === null ? 1 : 2}` }, private: true, news: [{ key, event: "New", title: "New", author: "", address: "", text: "" }] }) });
    const { id } = await ada.call("starts.save", { start: { ...usual, name: "Files", prompt: odd, when: { kind: "files", workspaceId: workspace.id, pattern: "*", settleSeconds: 5 }, does: { kind: "tell" } } });
    for (const seen of ["here 1", "here 2"]) {
      watcher.tick([space], Date.now() + 3_600_000);
      await expect.poll(() => space.db.get("SELECT body FROM start_state WHERE start_id = ?", id)?.body, { timeout: 5000 }).toContain(seen);
    }
    expect([startsOf(services).known(space, id, key), (await ada.call("starts.history", { id })).map(({ state }) => state)]).toEqual([true, ["finished"]]);
    expect(feedHosts(services)).toEqual([]);

    const hook = await ada.confirmed("hooks.save", { hook: { name: "Odd", point: "before-tool", tools: ["write"], pattern: "", in: "agent", seconds: null, required: false, action: { kind: "refuse", reason: odd } } });
    expect((await ada.call("hooks.list", {})).map((each) => each.id)).toEqual([hook.id]);
    expect([hookHosts(services), hooksOf(services).removePlace(space, "none")]).toEqual([[], false]);

    const made = { conversationId: runs[0] as string, createdAt: "2026-01-01", question: odd };
    insertResearch(space, { ...made, id: "said", state: "finished", say: "" } as StoredResearch);
    insertResearch(space, { ...made, id: "to-say", state: "finished", say: odd } as StoredResearch);
    expect(openResearch(space).map((each) => each.id)).toEqual(["to-say"]);
  }, 60_000);
});

describe("the network", () => {
  it("refuses a private address the administrator has not listed, and logs what it carries", async () => {
    let reached = 0;
    const secret = createServer((_q, r) => { reached++; r.end("{}"); });
    await new Promise<void>((resolve) => secret.listen(0, "127.0.0.1", resolve));
    const port = (secret.address() as { port: number }).port;
    const server = await start();
    const client = await server.administrator();
    const input = { name: "Inside", kind: "openai", address: `http://127.0.0.1:${port}`, scope: "shared", enabled: true } as const;
    await expect(client.confirmed("models.saveConnection", input)).rejects.toThrow(/private address/);
    // A public-looking name that resolves to a private address gets past the form, but not past the helper.
    const sneaky = await client.confirmed("models.saveConnection", { ...input, address: `http://localtest.me:${port}` });
    expect(sneaky.problem).toMatch(/private address|resolved/);
    expect(reached).toBe(0);
    expect((await client.confirmed("models.saveConnection", { ...input, allowPrivate: true })).problem).not.toMatch(/private address/);
    expect(reached).toBeGreaterThan(0);
    await expect.poll(async () => (await client.call("privacy.log", {})).some((entry) => !entry.allowed && entry.host === "localtest.me")).toBe(true);
    secret.close();
  });
  it("the offline switch keeps the listed private model working", async () => {
    const server = await start({ script: () => ({ text: "still here" }) });
    const client = await server.administrator();
    await client.confirmed("server.updateSettings", { offline: true });
    const { id } = await client.call("conversations.create", { kind: "chat" });
    expect((await client.say(id, "hi")).events.at(-1)).toMatchObject({ body: { text: "still here" } });
  });
});

describe("a browser whose page is closed", () => {
  /** What a browser keeps for its push address, and how it reads what comes there (RFC 8291). */
  const browser = () => {
    const keys = createECDH("prime256v1"), own = keys.generateKeys(), auth = randomBytes(16);
    const hkdf = (secret: Buffer, salt: Buffer, info: Buffer | string, length: number) => Buffer.from(hkdfSync("sha256", secret, salt, info, length));
    const read = (body: Buffer) => {
      const salt = body.subarray(0, 16), sender = body.subarray(21, 86), sealed = body.subarray(86);
      const material = hkdf(keys.computeSecret(sender), auth, Buffer.concat([Buffer.from("WebPush: info\0"), own, sender]), 32);
      const open = createDecipheriv("aes-128-gcm", hkdf(material, salt, "Content-Encoding: aes128gcm\0", 16), hkdf(material, salt, "Content-Encoding: nonce\0", 12)).setAuthTag(sealed.subarray(-16));
      const text = Buffer.concat([open.update(sealed.subarray(0, -16)), open.final()]).toString("utf8");
      return (JSON.parse(text.slice(0, text.lastIndexOf("\u0002"))) as { notification: Record<string, string> }).notification;
    };
    return { read, keys: { p256dh: own.toString("base64url"), auth: auth.toString("base64url") } };
  };
  it("is told so that only it can read it, belongs to one person, and hears nothing after the sign-out but that", async () => {
    const server = await start(), ada = await server.administrator(), { services } = server.core;
    const phone = browser(), endpoint = "https://fcm.googleapis.com/fcm/send/abc", sent: { headers: Headers; news: Record<string, string> }[] = [];
    let status = 201;
    services.fetchFor = (purpose, userId) => async (address, init) => {
      expect([purpose, String(address), userId !== ""]).toEqual(["notify", endpoint, true]);
      sent.push({ headers: new Headers(init?.headers), news: phone.read(Buffer.from(init?.body as Uint8Array)) });
      return new Response(null, { status });
    };
    const add = (who: TestClient, address = endpoint) => who.call("notices.addDevice", { kind: "push", name: "Phone", endpoint: address, ...phone.keys });
    await expect(add(ada)).rejects.toThrow("safe address");
    vi.spyOn(addressOf(services), "origin").mockReturnValue("https://nas.example");
    await expect(add(ada)).rejects.toThrow("has not switched this on");
    await ada.confirmed("notices.setServer", { push: true, hosts: [] });
    await expect(add(ada, "https://evil.example/push")).rejects.toThrow("does not know the push service");
    const { device } = await add(ada);
    expect(await ada.call("notices.test", { id: device.id })).toEqual({ sent: true, problem: "" });
    expect(sent[0]?.news).toMatchObject({ title: "NewHarness", body: "This is a test.", navigate: "https://nas.example/" });
    expect(Object.fromEntries(sent[0]?.headers ?? [])).toMatchObject({ ttl: "60", urgency: "high", "content-encoding": "aes128gcm", topic: expect.stringMatching(/^[0-9a-f]{32}$/), authorization: expect.stringMatching(/^vapid t=[\w-]+\.[\w-]+\.[\w-]+, k=[\w-]{87}$/) });

    // The browser got another push address: what was chosen for the device stays.
    await ada.call("notices.updateDevice", { id: device.id, kinds: ["question"] });
    await add(ada, `${endpoint}d`);
    expect((await ada.call("notices.devices", {})).devices).toMatchObject([{ id: device.id, here: true, kinds: ["question"] }]);
    await add(ada);

    const bob = new TestClient(server.port);
    await bob.signIn("invitation", { code: (await ada.confirmed("users.invite", { role: "member" })).code, username: "bob", password: bob.password });
    await bob.connect();
    await add(bob);
    expect((await ada.call("notices.devices", {})).devices).toEqual([]);
    sent.length = 0;
    await bob.http("POST", "/api/signout");
    await expect.poll(() => sent.map(({ news }) => news.body)).toEqual(["You were signed out on this phone."]);
    expect(services.db.all("SELECT id FROM notice_devices")).toEqual([]);

    const again = await add(ada);
    status = 410;
    expect(await ada.call("notices.test", { id: again.device.id })).toMatchObject({ sent: false, problem: expect.stringContaining("Turn it on again.") });
    expect((await ada.call("notices.devices", {})).devices).toEqual([]);
  });
});

it("will not start on a public address without a certificate or trusted proxy", () => {
  const file = join(mkdtempSync(join(tmpdir(), "nh-")), "x");
  writeFileSync(file, "");
  expect(readConfig({ NH_PUBLIC_URL: "https://home.example" })).toMatchObject({ ok: false, reason: expect.stringContaining("certificate") });
  expect(readConfig({ NH_PUBLIC_URL: "http://home.example" })).toMatchObject({ ok: false });
  expect(readConfig({ NH_PUBLIC_URL: "https://home.example", NH_TRUSTED_PROXY: "172.16.0.0/12" }).ok).toBe(true);
  expect(readConfig({ NH_PUBLIC_URL: "https://home.example", NH_CERT_FILE: file, NH_KEY_FILE: file }).ok).toBe(true);
  expect(readConfig({}).ok).toBe(true);
});

describe("on a home network", () => {
  const at = (client: TestClient, host: string, origin = `http://${host}`) => (action: "setup" | "signin", body: object) => client.http("POST", `/api/${action}`, JSON.stringify(body), { host, origin });
  it("is set up from the address people use, whatever port they published", async () => {
    const server = await startTestServer();
    try {
      const body = { code: server.setupCode(), username: "ada", password: "correct horse battery" };
      const client = new TestClient(server.port);
      expect((await at(client, "192.168.1.5:9000", "http://evil.example")("setup", body)).status).toBe(403);
      // Another program on the same machine is another origin.
      expect((await at(client, "192.168.1.5:9000", "http://192.168.1.5:5000")("setup", body)).status).toBe(403);
      const made = await at(client, "192.168.1.5:9000")("setup", body);
      expect(made.status).toBe(200);
      const cookie = String(made.headers["set-cookie"]);
      expect(cookie).toContain("HttpOnly; SameSite=Strict");
      expect(cookie).not.toContain("Secure");
      expect(String((await at(client, `localhost:${server.port}`)("signin", body)).headers["set-cookie"])).toContain("Secure");
      const origins = originsOf({ origin: "http://localhost:8080", panelOrigin: "http://localhost:8080", homeNetwork: true }, { headers: { host: "192.168.1.5:9000" } });
      expect(interfaceHeaders(origins)["content-security-policy"]).toContain("connect-src 'self' ws://192.168.1.5:9000; frame-src http://192.168.1.5:9000/panel/");
      // Browsers give the microphone only to a safe address, and the side panel's frames never get it.
      expect(interfaceHeaders(origins)["permissions-policy"]).toContain("microphone=()");
      expect(interfaceHeaders({ origin: "http://localhost:9000", panelOrigin: "" })["permissions-policy"]).toContain("microphone=(self)");
      expect(panelHeaders({ origin: "http://localhost:9000", panelOrigin: "http://localhost:9000", scripts: "page" })["permissions-policy"]).toContain("microphone=()");
      expect(server.log.join("\n")).toContain("without encryption");
    } finally { await server.stop(); }
  });
  it("is off once an address, certificate or proxy is set", () => {
    const home = (env: Record<string, string>) => { const read = readConfig(env); return read.ok && [read.config.core.homeNetwork, read.config.helper.homeNetwork]; };
    expect(home({})).toEqual([true, true]);
    expect(home({ NH_PUBLIC_URL: "http://localhost:8080" })).toEqual([false, false]);
    expect(home({ NH_PUBLIC_URL: "https://home.example", NH_TRUSTED_PROXY: "172.16.0.0/12" })).toEqual([false, false]);
    expect(home({ NH_TRUSTED_PROXY: "172.16.0.0/12" })).toEqual([false, false]);
  });
});

describe("speech", () => {
  it("is written down and read aloud for a person at a page of this server, and nothing of it is kept", async () => {
    const server = await start({ script: () => ({ text: "word ".repeat(40), delayMs: 40 }) });
    const ada = await server.administrator();
    const send = (path: string, body: string | Buffer, headers: Record<string, string> = {}) => ada.http("POST", `/api/voice/${path}`, body, { "content-type": "audio/wav", ...headers });
    const piece = Buffer.from(quietWav(2));
    expect((await send("transcribe", piece)).status).toBe(503);
    const [connection] = await ada.call("models.connections", {});
    const ref = (model: string) => ({ connectionId: connection?.id ?? "", model });
    await ada.call("models.setRoles", { transcription: ref("whisper"), speech: ref("kokoro") });
    // Giving one role leaves the others.
    expect(await ada.call("models.setRoles", { main: ref("fake-model") })).toMatchObject({ transcription: ref("whisper"), speech: ref("kokoro") });
    expect(await ada.call("voice.status", {})).toMatchObject({ listen: { available: true, model: "whisper" }, speak: { available: true, voices: ["anna", "ben"] } });

    // A reply that is being written does not hold it up.
    const { id } = await ada.call("conversations.create", { kind: "chat" });
    await ada.call("conversations.send", { id, text: "Talk at length" });
    await expect.poll(() => server.model.working.length).toBe(1);
    expect(JSON.parse((await send("transcribe?language=de-DE", piece)).body)).toEqual({ text: "quokka 1" });
    expect(server.model.working.length).toBe(1);
    expect(server.model.heard[0]?.includes(piece)).toBe(true);
    await ada.settled(id);

    // A message that was said aloud says so to the model, once. Agent work takes none.
    server.model.script = () => ({ text: "Yes." });
    await ada.say(id, "Are you there?", { spoken: true });
    expect(JSON.stringify(server.model.requests.at(-1)?.messages).split("This is spoken.")).toHaveLength(2);
    const { id: workspaceId } = await ada.call("workspaces.create", { name: "Garden", kind: "scratch" });
    const work = await ada.call("conversations.create", { kind: "agent", workspaceId });
    await expect(ada.call("conversations.send", { id: work.id, text: "go", spoken: true })).rejects.toThrow("Talking works only in a chat.");
    expect((await ada.call("conversations.open", { id: work.id })).events).toEqual([]);

    const spoken = await send("speak", JSON.stringify({ text: "A quokka speaks.", voice: "" }), { "content-type": "application/json" });
    expect(spoken).toMatchObject({ status: 200, headers: { "content-type": "audio/wav", "cache-control": "no-store" } });
    expect(server.model.spoken).toEqual([expect.objectContaining({ input: "A quokka speaks.", voice: "anna", speed: 1 })]);
    expect(server.log.join("\n")).not.toContain("quokka");
    expect(readdirSync(server.dir, { recursive: true, withFileTypes: true }).filter((entry) => entry.isFile() && readFileSync(join(entry.parentPath, entry.name)).includes("quokka"))).toEqual([]);

    // Neither a key, nor another site, nor a stranger.
    const { key } = await ada.confirmed("apiKeys.create", { name: "k", access: "change" });
    expect((await send("transcribe", piece, { authorization: `Bearer ${key}` })).status).toBe(401);
    expect((await send("transcribe", piece, { origin: "http://evil.example" })).status).toBe(403);
    expect((await new TestClient(server.port).http("POST", "/api/voice/speak", "{}")).status).toBe(401);
    // Only sound as the app records it gets to the program.
    const asked = server.model.heard.length;
    const changedAt = (at: number, value: number) => { const bytes = Buffer.from(piece); bytes[at] = value; return bytes; };
    for (const bad of [Buffer.from(quietWav(29)), changedAt(22, 2), changedAt(25, 0x44), changedAt(41, 0), piece.subarray(0, 100), Buffer.from("RIFF")]) expect((await send("transcribe", bad)).status).toBe(400);
    expect(server.model.heard.length).toBe(asked);
    expect(checkWav(quietWav(28))).toEqual({ seconds: 28 });
  });
});

describe("a helper or a skill that somebody offers", () => {
  it("is offered only while the administrator allows it, and what others added is theirs", async () => {
    const server = await start();
    const ada = await server.administrator();
    const { code } = await ada.confirmed("users.invite", { role: "member" });
    const ben = new TestClient(server.port);
    await ben.signIn("invitation", { code, username: "ben", password: ben.password });
    await ben.connect();
    const file = (text: string, model = "inherit") => `---\nname: notes\ndescription: Writes notes\nmodel: ${model}\n---\n${text}`;
    const { id } = await ben.call("helpers.save", { text: file("First.", "Office/x") });
    await ben.call("helpers.update", { id, notes: "a private note" });
    await expect(ben.call("offers.save", { kind: "helper", id, forAll: false })).rejects.toThrow("Sharing is switched off");
    await expect(ben.call("offers.save", { kind: "helper", id, forAll: true })).rejects.toThrow("Only an administrator");
    await ada.confirmed("server.updateSettings", { sharing: "people" });
    const offer = await ben.call("offers.save", { kind: "helper", id, forAll: false });
    const shown = await ada.call("offers.read", { id: offer.id });
    expect(shown.text).toContain("model: inherit");
    await ada.call("offers.add", { id: offer.id, hash: shown.hash });
    await ben.call("helpers.save", { id, text: file("Second.") });
    await ben.call("offers.save", { kind: "helper", id, forAll: false });
    const copy = async () => { const [found] = await ada.call("helpers.list", {}); return { ...found, text: (await ada.call("helpers.read", { id: found?.id as string })).text }; };
    expect(await copy()).toMatchObject({ notes: "", offer: { id: offer.id, newer: true }, text: shown.text });
    // Only what was shown is added.
    await expect(ada.call("offers.add", { id: offer.id, hash: shown.hash })).rejects.toThrow("Look at it again");
    await ben.call("offers.withdraw", { id: offer.id });
    expect(await copy()).toMatchObject({ offer: null, text: shown.text });

    const skill = await ben.http("POST", "/api/skill?name=SKILL.md", "---\nname: tidy\ndescription: Tidies\n---\nTidy up.");
    const installed = await ben.confirmed("skills.install", { stagingId: (JSON.parse(skill.body) as { stagingId: string }).stagingId });
    const { id: offered, hash } = await ben.call("offers.save", { kind: "skill", id: installed.id, forAll: false });
    await expect(ada.call("offers.add", { id: offered, hash })).rejects.toMatchObject({ code: "password-required" });
    await ada.confirmed("offers.add", { id: offered, hash });
    expect((await ada.call("skills.list", {})).find(({ name }) => name === "tidy")).toMatchObject({ source: "user", offer: { newer: false } });
  });
});

describe("a copy that anyone can open", () => {
  it("is behind an address that names nobody's session, only while it is allowed, and is gone with the share", async () => {
    const server = await start();
    const ada = await server.administrator();
    const stranger = new TestClient(server.port);
    const conversation = await ada.call("conversations.create", { kind: "chat" });
    await ada.say(conversation.id, "Say <script>alert(1)</script> hello");
    const wanted = { conversationId: conversation.id, audience: { to: "address" as const }, follows: false, days: 7 as const };
    await ada.confirmed("server.updateSettings", { sharing: "people" });
    await expect(ada.call("shares.create", wanted)).rejects.toThrow("gives out no address");
    expect(await ada.call("server.info", {})).not.toHaveProperty("reach");
    await ada.confirmed("server.updateSettings", { sharing: "address" });
    expect(await ada.call("server.info", {})).toMatchObject({ reach: "home" });
    await expect(ada.call("shares.create", { ...wanted, days: null })).rejects.toThrow("must end");
    const { id, secret, address } = await ada.call("shares.create", wanted);
    const path = `/s/${secret}`;
    expect(address).toBe(`http://localhost:${server.port}${path}`);
    expect(JSON.stringify(await ada.call("shares.list", {}))).not.toContain(secret);

    const page = await stranger.http("GET", path);
    expect(page.status).toBe(200);
    expect(page.body).toContain("&lt;script&gt;alert(1)&lt;/script&gt;");
    expect(page.body).not.toContain("<script");
    expect(page.headers).toMatchObject({ "x-robots-tag": "noindex, nofollow", "referrer-policy": "no-referrer", "cache-control": "no-store" });
    expect(page.headers["content-security-policy"]).toContain("default-src 'none'");
    // Whoever is signed in is shown the same, and gets no cookie.
    const signedIn = await ada.http("GET", path);
    expect(signedIn.body).toBe(page.body);
    expect(signedIn.headers["set-cookie"]).toBeUndefined();

    const nothing = await stranger.http("GET", `/s/${"a".repeat(32)}`);
    expect(nothing.status).toBe(404);
    const isGone = async () => { const now = await stranger.http("GET", path); expect(now).toMatchObject({ status: 404, body: nothing.body }); };
    expect((await stranger.http("POST", path, "")).status).toBe(404);
    await ada.confirmed("server.updateSettings", { sharing: "people" });
    await isGone();
    await ada.confirmed("server.updateSettings", { sharing: "address" });
    expect((await stranger.http("GET", path)).status).toBe(200);
    // An address that was taken away never works again.
    await ada.call("shares.update", { id, audience: { to: "everyone" } });
    await isGone();
    const again = await ada.call("shares.update", { id, audience: { to: "address" } });
    expect(again.secret).not.toBe(secret);
    await isGone();
    await ada.call("shares.withdraw", { id });
    expect((await stranger.http("GET", `/s/${again.secret}`)).body).toBe(nothing.body);
    expect(server.log.join("\n")).not.toContain(secret);
    for (const path of ["/s/abc", "/./s/abc", "//h/s/abc", "http://h/s/abc?x"]) expect(loggedPath(path)).toBe("/s/…");
  });
});

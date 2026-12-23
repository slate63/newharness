import { request } from "node:http";
import { unzipSync } from "../../../packages/core/node_modules/fflate/esm/browser.js";
import { afterEach, describe, expect, it } from "vitest";
import type { Params } from "../../../packages/protocol/src/index.ts";
import { TestClient } from "../../fixtures/client.ts";
import { FakeAnthropic } from "../../fixtures/fake-anthropic.ts";
import { startTestServer, type TestServer } from "../../fixtures/server.ts";

const servers: TestServer[] = [];
const programs: FakeAnthropic[] = [];
afterEach(async () => { await Promise.all(servers.splice(0).map((server) => server.stop())); for (const program of programs.splice(0)) program.close(); });

type Save = Params<"models.saveConnection">;
const usual = { apiPath: "", modelNames: [], contextSize: null, extraBody: {} };
const token = "tk-hippogriff-93";
const key = "sk-basilisk-41";

async function setup(script?: FakeAnthropic["script"], change: (program: FakeAnthropic) => void = () => undefined) {
  const program = new FakeAnthropic(script);
  change(program);
  programs.push(await program.listen());
  const server = await startTestServer();
  servers.push(server);
  const ada = await server.administrator();
  const input: Save = { name: "Claw", kind: "anthropic", address: program.address, scope: "shared", enabled: true, allowPrivate: true };
  const save = (extra: Partial<Save> = {}) => ada.confirmed("models.saveConnection", { ...input, ...extra });
  return { program, server, ada, input, save };
}
async function member(server: TestServer, ada: TestClient, username = "bob") {
  const { code } = await ada.confirmed("users.invite", { role: "member" });
  const client = new TestClient(server.port);
  await client.signIn("invitation", { code, username, password: client.password });
  await client.connect();
  return client;
}
async function download(client: TestClient, ticket: string): Promise<Buffer> {
  return new Promise((resolve, reject) => request({ host: "127.0.0.1", port: client.port, path: `/api/download/${ticket}`, headers: { host: `localhost:${client.port}`, origin: client.origin, "x-nh-request": "1", cookie: client.cookie } }, async (response) => {
    const chunks: Buffer[] = [];
    for await (const chunk of response) chunks.push(chunk as Buffer);
    resolve(Buffer.concat(chunks));
  }).on("error", reject).end());
}

describe("an Anthropic-style endpoint", () => {
  it("carries a whole conversation with a tool call, and names it", async () => {
    const { program, ada, save } = await setup((request) => {
      const last = request.messages.at(-1)?.content.at(-1);
      if (last?.type === "tool_result") return { thinking: "It is there.", text: "Your page is ready." };
      return JSON.stringify(request.messages.at(-1)).includes("make a page") ? { thinking: "A page then.", calls: [{ name: "panel", args: { action: "create", type: "markdown", title: "Garden", content: "roses" } }] } : { text: "You are welcome." };
    });
    const saved = await save({ key });
    expect(saved).toMatchObject({ kind: "anthropic", problem: null, hasKey: true, models: [{ id: "fake-claw", purpose: "chat" }] });
    const model = { connectionId: saved.id, model: "fake-claw" };
    expect(await ada.call("models.probe", model)).toMatchObject({ tools: true });
    const { id } = await ada.call("conversations.create", { kind: "chat", model });
    const view = await ada.say(id, "make a page");
    expect(view.events.filter((event) => event.kind === "tool")).toMatchObject([{ body: { name: "panel", ok: true } }]);
    expect(view.events.at(-1)).toMatchObject({ kind: "assistant", body: { text: "Your page is ready.", reasoning: "It is there.", finish: "stop", usage: { completionTokens: 10 } } });
    await expect.poll(async () => (await ada.call("conversations.list", {})).find((entry) => entry.id === id)?.title).toBe("A short title");
    expect(program.utilityRequests[0]).toMatchObject({ thinking: { type: "disabled" }, max_tokens: 40 });
    expect((await ada.say(id, "thanks")).events.at(-1)).toMatchObject({ body: { text: "You are welcome." } });

    const [first, second, third] = program.requests;
    expect(second?.messages.map((message) => message.role)).toEqual(["user", "assistant", "user"]);
    const use = second?.messages[1]?.content.at(-1);
    expect(use).toMatchObject({ type: "tool_use", name: "panel", input: { title: "Garden" } });
    expect(second?.messages[2]?.content[0]).toMatchObject({ type: "tool_result", tool_use_id: use?.id });
    // Frozen prefix and append-only history, as the program sees them.
    for (const later of [second, third]) expect({ system: later?.system, tools: later?.tools }).toEqual({ system: first?.system, tools: first?.tools });
    expect(third?.messages.slice(0, 2)).toEqual(second?.messages.slice(0, 2));
    expect(second?.messages.slice(0, 1)).toEqual(first?.messages);
    for (const { headers } of program.seen) expect(headers).toMatchObject({ "x-api-key": key, "anthropic-version": "2023-06-01" });
    expect(program.seen.every(({ headers }) => !headers.authorization && !headers.cookie)).toBe(true);
  });

  it("works on another path, without a list of models, with a window and fields set by hand", async () => {
    const { program, ada, save } = await setup(undefined, (fake) => { fake.apiPath = "/api/v3"; fake.models = null; });
    const wrong = await save();
    expect(wrong).toMatchObject({ models: [], problem: expect.stringContaining("Not found") });
    const custom = { apiPath: "api/v3/", modelNames: [" claw-large ", "claw-large", "claw-embed"], contextSize: 12_000, extraBody: { service: "slow" } };
    const saved = await save({ id: wrong.id, custom, headers: { "X-Team": token } });
    expect(saved).toMatchObject({ problem: null, custom: { ...custom, apiPath: "/api/v3", modelNames: ["claw-large", "claw-embed"] }, headerNames: ["X-Team"],
      models: [{ id: "claw-large", purpose: "chat", contextSize: 12_000 }, { id: "claw-embed", purpose: "embedding" }] });
    const model = { connectionId: saved.id, model: "claw-large" };
    expect(await ada.call("models.probe", model)).toMatchObject({ tools: true, contextSize: 12_000 });
    const { id } = await ada.call("conversations.create", { kind: "chat", model });
    const view = await ada.say(id, "hello");
    expect(view.events.at(-1)).toMatchObject({ body: { text: "Hello.", model: "claw-large" } });
    expect(program.requests[0]).toMatchObject({ model: "claw-large", service: "slow", max_tokens: 3000 });
    expect(program.seen.at(-1)).toMatchObject({ path: "/api/v3/messages", headers: { "x-team": token } });
  });

  it("shows what the program says when it refuses, and goes on without a field it does not know", async () => {
    const { program, ada, save } = await setup((request) => (request.chat_template_kwargs ? { error: { status: 400, message: "chat_template_kwargs: Extra inputs are not permitted" } }
      : JSON.stringify(request.messages.at(-1)).includes("bad") ? { error: { status: 400, message: "No such thing." } } : { text: "Fine." }));
    const saved = await save();
    const { id } = await ada.call("conversations.create", { kind: "chat", model: { connectionId: saved.id, model: "fake-claw" } });
    expect((await ada.say(id, "hello")).events.at(-1)).toMatchObject({ body: { text: "Fine.", finish: "stop" } });
    expect(program.requests).toHaveLength(2);
    expect((await ada.say(id, "bad")).events.at(-1)).toMatchObject({ body: { finish: "failed", problem: expect.stringContaining("No such thing.") } });
    expect(program.requests).toHaveLength(3);
  });
});

describe("custom settings", () => {
  it("never give a key or a header's value to anyone, nor to the audit log, an export or the server's log", async () => {
    const { server, program, ada, input, save } = await setup();
    const bob = await member(server, ada);
    const shared = await save({ key, headers: { "X-Team": token } });
    expect(shared).toMatchObject({ hasKey: true, headerNames: ["X-Team"] });
    await ada.confirmed("models.saveConnection", { ...input, name: "Mine", scope: "personal", key, headers: { "X-Own": token } });
    const own = await bob.confirmed("models.saveConnection", { ...input, name: "Bob's", scope: "personal", key, headers: { "X-Own": token } });
    const { id } = await bob.call("conversations.create", { kind: "chat", model: { connectionId: own.id, model: "fake-claw" } });
    expect((await bob.say(id, "hello")).events.at(-1)).toMatchObject({ body: { text: "Hello." } });
    expect(program.seen.at(-1)?.headers).toMatchObject({ "x-own": token, "x-api-key": key });

    const found: string[] = [];
    const look = (where: string, value: unknown) => { const text = typeof value === "string" ? value : JSON.stringify(value); for (const secret of [token, key]) if (text.includes(secret)) found.push(where); };
    for (const [name, client] of [["ada", ada], ["bob", bob]] as const) {
      look(`${name}'s connections`, await client.call("models.connections", {}));
      look(`${name}'s refresh`, await client.call("models.refresh", { id: shared.id }));
      look(`${name}'s conversations`, await client.call("conversations.list", {}));
      look(`${name}'s events`, client.events);
      look(`${name}'s connection log`, await client.call("privacy.log", {}).catch(() => ""));
      const files = unzipSync(await download(client, (await client.confirmed("account.export", {})).ticket));
      // The connection itself is in there, so its secrets could have been.
      expect(Buffer.from(files["items/connections.json"] as Uint8Array).toString("utf8")).toContain(name === "ada" ? "Mine" : "Bob's");
      for (const [file, bytes] of Object.entries(files)) look(`${name}'s export, ${file}`, Buffer.from(bytes as Uint8Array).toString("utf8"));
    }
    look("the conversation", await bob.call("conversations.open", { id }));
    const audit = await ada.call("server.audit", {});
    expect(audit.some((entry) => entry.action.includes("model connection"))).toBe(true);
    look("the audit log", audit);
    look("the server's log", server.log.join("\n"));
    expect(found).toEqual([]);
    expect((await ada.call("models.connections", {})).map((entry) => entry.name)).not.toContain("Bob's");
    expect((await bob.call("models.connections", {})).map((entry) => entry.name)).not.toContain("Mine");
  });

  it("refuse headers and fields the server sets itself", async () => {
    const { ada, save } = await setup();
    const before = (await ada.call("models.connections", {})).length;
    for (const name of ["Host", "content-length", "Content-Type", "Cookie", "Transfer-Encoding", "Proxy-Authorization", "X-NH-Request"]) await expect(save({ headers: { [name]: "x" } }), name).rejects.toMatchObject({ code: "invalid", message: expect.stringContaining(name) });
    for (const headers of [{ "bad name": "x" }, { "X-Fine": "a\r\nHost: evil" }] as Record<string, string>[]) await expect(save({ headers })).rejects.toMatchObject({ code: "invalid" });
    for (const name of ["model", "messages", "system", "stream", "tools", "tool_choice"]) await expect(save({ custom: { ...usual, extraBody: { [name]: true } } }), name).rejects.toMatchObject({ code: "invalid", message: expect.stringContaining(name) });
    for (const apiPath of ["/../admin", "/v1?x=1", "/v1#x", "//elsewhere.example", "/v 1"]) await expect(save({ custom: { ...usual, apiPath } }), apiPath).rejects.toMatchObject({ code: "invalid" });
    expect(await ada.call("models.connections", {})).toHaveLength(before);
  });

  it("keep the key and headers while the address stays, and drop both when it changes", async () => {
    const { program, save, input } = await setup();
    const other = await new FakeAnthropic().listen();
    programs.push(other);
    const saved = await save({ key, headers: { "X-Team": token } });
    expect(await save({ id: saved.id, name: "Renamed", address: `${input.address}/v1/` })).toMatchObject({ name: "Renamed", hasKey: true, headerNames: ["X-Team"] });
    expect(program.seen.at(-1)?.headers).toMatchObject({ "x-api-key": key, "x-team": token });
    expect(await save({ id: saved.id, headers: {} })).toMatchObject({ hasKey: true, headerNames: [] });
    await save({ id: saved.id, headers: { "X-Team": token } });
    expect(await save({ id: saved.id, address: other.address })).toMatchObject({ hasKey: false, headerNames: [], problem: null });
    expect(other.seen.length).toBeGreaterThan(0);
    expect(JSON.stringify(other.seen)).not.toMatch(new RegExp(`${key}|${token}`));
    // Going back does not bring them back.
    expect(await save({ id: saved.id })).toMatchObject({ hasKey: false, headerNames: [] });
  });

  it("hold the address of the program itself to the same rules as the connection's", async () => {
    const { save } = await setup();
    const saved = await save();
    const custom = { ...usual, programAddress: "127.0.0.1:1/v1/" };
    await expect(save({ id: saved.id, allowPrivate: false, custom })).rejects.toMatchObject({ code: "refused", message: expect.stringContaining("private address") });
    expect((await save({ id: saved.id, allowPrivate: false })).custom.programAddress).toBeUndefined();
    expect((await save({ id: saved.id, custom })).custom.programAddress).toBe("http://127.0.0.1:1");
    // Listed now, so it needs no second yes.
    expect((await save({ id: saved.id, allowPrivate: false, custom })).custom.programAddress).toBe("http://127.0.0.1:1");
  });

  it("do not let a member reach a host the administrator has not allowed", async () => {
    const { server, program, ada, input, save } = await setup();
    const bob = await member(server, ada);
    const personal: Save = { ...input, scope: "personal", headers: { "X-Own": "1" } };
    await expect(bob.confirmed("models.saveConnection", personal)).rejects.toMatchObject({ code: "refused", message: expect.stringContaining("private network") });
    await expect(bob.confirmed("models.saveConnection", { ...personal, address: "https://models.example.com" })).rejects.toMatchObject({ code: "refused", message: expect.stringContaining("list of hosts") });
    await expect(bob.confirmed("models.saveConnection", { ...input, scope: "shared" })).rejects.toMatchObject({ code: "refused" });
    expect(program.seen).toHaveLength(0);
    const shared = await save({ headers: { "X-Team": token } });
    await expect(bob.confirmed("models.saveConnection", { ...input, id: shared.id, scope: "shared", headers: {} })).rejects.toMatchObject({ code: "refused" });
    // The administrator's own connection put the address on the list.
    const own = await bob.confirmed("models.saveConnection", personal);
    expect(own).toMatchObject({ scope: "personal", problem: null, headerNames: ["X-Own"], models: [{ id: "fake-claw" }] });
    await expect(bob.confirmed("models.saveConnection", { ...personal, id: own.id, address: "http://127.0.0.1:9" })).rejects.toMatchObject({ code: "refused" });
    expect((await bob.call("models.connections", {})).find((entry) => entry.id === own.id)).toMatchObject({ address: input.address, headerNames: ["X-Own"] });
  });
});

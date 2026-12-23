import { createHmac } from "node:crypto";
import { request } from "node:http";
import { afterEach, describe, expect, it, vi } from "vitest";
import { startsOf } from "../../../packages/core/src/starts/starts.ts";
import type { StartDraft } from "../../../packages/protocol/src/index.ts";
import { member, start as startServer } from "../../fixtures/assistant.ts";
import { TestClient } from "../../fixtures/client.ts";
import type { Script } from "../../fixtures/fake-model.ts";
import { startTestServer } from "../../fixtures/server.ts";

const second = 1000, hour = 3600 * second;
const began = Date.parse("2026-12-23T10:00:30Z");
afterEach(() => { vi.useRealTimers(); });

type When = Extract<StartDraft["when"], { kind: "address" }>;
const called = (when: Partial<When> = {}, change: Partial<StartDraft> = {}): StartDraft => ({
  name: "Build", enabled: true, when: { kind: "address", check: "secret", perHour: 6, ...when }, does: { kind: "chat", projectId: null, web: false }, prompt: "Look at this.", model: null,
  ifStillGoing: "skip", withLast: false, tellMe: "always", whenAsked: "refuse", tools: [], ...change,
});
const tell: Partial<StartDraft> = { does: { kind: "tell" } };

/** A server whose clock only the test moves, and a program that calls it: without a cookie, and without what a browser adds. */
async function setUp(options: { script?: Script; env?: Record<string, string> } = {}) {
  vi.useFakeTimers({ toFake: ["Date"], now: began });
  const all = await startServer(options.env ? { env: options.env } : undefined);
  all.server.model.script = options.script ?? (() => ({ text: "Seen." }));
  const { services } = all.server.core;
  const starts = startsOf(services);
  const space = services.spaces.get(services.accounts.users()[0]?.id as string);
  const make = async (when: Partial<When> = {}, change: Partial<StartDraft> = {}) => {
    const { id } = await all.ada.call("starts.save", { start: called(when, change) });
    const { address, secret } = await all.ada.confirmed("starts.newSecret", { id });
    return { id, secret, address, path: new URL(address).pathname };
  };
  const post = (path: string, body: string | Buffer = "{}", headers: Record<string, string> = {}, method = "POST") => new Promise<{ status: number; headers: Record<string, unknown>; body: string }>((resolve, reject) => {
    const sent = request({ host: "127.0.0.1", port: all.server.port, method, path, headers: { host: `localhost:${all.server.port}`, "content-type": "application/json", ...headers } }, async (response) => {
      const chunks: Buffer[] = [];
      for await (const chunk of response) chunks.push(chunk as Buffer);
      resolve({ status: response.statusCode ?? 0, headers: response.headers, body: Buffer.concat(chunks).toString("utf8") });
    });
    sent.on("error", reject);
    sent.end(body);
  });
  return {
    ...all, services, starts, space, make, post,
    /** A call with the right secret. */
    call: (to: { path: string; secret: string }, body?: string | Buffer, headers: Record<string, string> = {}) => post(to.path, body, { authorization: `Bearer ${to.secret}`, ...headers }),
    states: (id: string) => starts.history(space, id).map((run) => run.state),
    later: (ms: number) => { vi.setSystemTime(Date.now() + ms); services.jobs.tick(); },
  };
}
const github = (secret: string, body: string) => ({ "x-hub-signature-256": `sha256=${createHmac("sha256", secret).update(body).digest("hex")}` });
const accepted = { status: 202, body: '{"accepted":true}' };
const received = { status: 200, body: '{"accepted":false,"reason":"Already received."}' };
const notAccepted = { status: 401, body: '{"problem":"Not accepted."}' };

describe("a call from another program", () => {
  it("begins the task, and what it brought is an attached file that is not private", async () => {
    const t = await setUp();
    const start = await t.make({ check: "github" });
    const body = JSON.stringify({ issue: { title: "It broke", html_url: "https://git.example/7" }, sender: { login: "eve" }, more: "\0\u{1F600}" });
    expect(await t.post(start.path, body, { ...github(start.secret, body), "x-github-event": "issues" })).toMatchObject(accepted);
    await expect.poll(() => t.states(start.id), { timeout: 10_000 }).toEqual(["finished"]);
    const [run] = t.starts.history(t.space, start.id);
    expect(run?.content).toBe(`Event: issues\nTitle: It broke\nAuthor: eve\nAddress: https://git.example/7\n\n${body}`);
    const conversationId = run?.conversationId as string;
    const [first] = t.space.conversations.events(conversationId).filter((event) => event.kind === "user");
    expect(first?.body).toMatchObject({ text: "Look at this.", attachments: [{ name: "what-started-this.md" }] });
    expect(t.services.privateText(t.space, conversationId)).toEqual([]);
  });
  it("of any other bytes is kept in a form the database takes", async () => {
    const t = await setUp();
    const start = await t.make({}, tell);
    expect(await t.call(start, Buffer.from([0, 0xff, 0xd8, 0x41]))).toMatchObject(accepted);
    expect(await t.call(start, String.raw`{"issue":{"title":"\ud800 x \u0000"}}`)).toMatchObject(accepted);
    expect(t.states(start.id)).toEqual(["finished", "finished"]);
  });
  it("that comes twice with one signed body makes one run", async () => {
    const t = await setUp();
    const start = await t.make({ check: "github" }, tell);
    const signed = github(start.secret, "{}");
    expect(await t.post(start.path, "{}", { ...signed, "x-github-delivery": "1" })).toMatchObject(accepted);
    expect(await t.post(start.path, "{}", { ...signed, "x-github-delivery": "2" })).toMatchObject(received);
    expect(await t.post(start.path, "{ }", signed)).toMatchObject(notAccepted);
    expect(t.states(start.id)).toEqual(["finished"]);
  });
  it("with a secret counts each time, unless it names itself", async () => {
    const t = await setUp();
    const start = await t.make({}, tell);
    for (const answer of [accepted, accepted]) expect(await t.call(start)).toMatchObject(answer);
    for (const answer of [accepted, received]) expect(await t.call(start, "{}", { "idempotency-key": "one" })).toMatchObject(answer);
    expect(t.states(start.id)).toHaveLength(3);
  });
  it("is known again after 101 newer runs", async () => {
    const t = await setUp();
    const start = await t.make({}, tell);
    await t.call(start, "{}", { "idempotency-key": "old" });
    for (let run = 0; run < 101; run++) t.starts.begin(t.space, t.starts.get(t.space, start.id), { by: "outside", content: "x", private: false });
    expect(t.states(start.id)).toHaveLength(100);
    expect(await t.call(start, "{}", { "idempotency-key": "old" })).toMatchObject(received);
    expect(t.states(start.id)).toHaveLength(100);
  });
  it("of more than a megabyte is not read", async () => {
    const t = await setUp();
    const start = await t.make({}, tell);
    expect(await t.call(start, Buffer.alloc(1_048_577, "x"))).toMatchObject({ status: 413, body: '{"problem":"Too large."}' });
    expect(await t.call(start, Buffer.alloc(1_048_576, "x"))).toMatchObject(accepted);
  });
});

describe("more calls than the hour has room for", () => {
  it("wait together for the next run, and are known when they come again", async () => {
    const t = await setUp();
    const start = await t.make({ perHour: 6 }, tell);
    for (let call = 1; call <= 8; call++) expect(await t.call(start, `call ${call}`, { "idempotency-key": String(call) })).toMatchObject(accepted);
    expect(t.states(start.id)).toHaveLength(6);
    expect(await t.call(start, "call 8", { "idempotency-key": "8" })).toMatchObject(received);
    t.later(hour - second);
    expect(t.states(start.id)).toHaveLength(6);
    t.later(second);
    expect(t.states(start.id)).toHaveLength(7);
    expect(t.starts.history(t.space, start.id)[0]?.content?.split("---").map((each) => each.trim())).toEqual(["call 7", "call 8"]);
    expect(await t.call(start, "call 7", { "idempotency-key": "7" })).toMatchObject(received);
    t.later(hour);
    expect(t.states(start.id)).toHaveLength(7);
  });
  it("are at most fifty, and one that is turned away can come again", async () => {
    const t = await setUp();
    const start = await t.make({ perHour: 1 }, tell);
    for (let call = 0; call <= 50; call++) expect((await t.call(start, String(call))).status).toBe(202);
    const full = await t.call(start, "late", { "idempotency-key": "late" });
    expect(full).toMatchObject({ status: 429, body: '{"problem":"Too many calls."}', headers: { "retry-after": "3600" } });
    t.later(hour);
    expect(t.starts.history(t.space, start.id)[0]?.content?.split("---")).toHaveLength(50);
    expect(await t.call(start, "late", { "idempotency-key": "late" })).toMatchObject(accepted);
  });
  it("begin nothing once the start is switched off, and the history says so", async () => {
    const t = await setUp();
    const start = await t.make({ perHour: 1 }, tell);
    await t.call(start);
    await t.call(start);
    await t.ada.call("starts.save", { id: start.id, start: called({ perHour: 1 }, { ...tell, enabled: false }) });
    t.later(hour);
    expect(t.starts.history(t.space, start.id)[0]).toMatchObject({ state: "skipped", reason: "Skipped, because it was switched off." });
    t.later(hour);
    expect(t.states(start.id)).toEqual(["skipped", "finished"]);
  });
  it("are begun by the clock when it did not work at once", async () => {
    const t = await setUp();
    const start = await t.make({}, tell);
    const begin = t.starts.beginCalled.bind(t.starts);
    t.starts.beginCalled = () => { throw new Error("not now"); };
    expect(await t.call(start)).toMatchObject(accepted);
    expect(t.states(start.id)).toEqual([]);
    t.starts.beginCalled = begin;
    t.later(second);
    expect(t.states(start.id)).toEqual(["finished"]);
  });
});

describe("a call that is refused", () => {
  it("gets the same answer whether the address, the secret or the start is not right", async () => {
    const t = await setUp();
    const start = await t.make({}, tell);
    const off = await t.make({}, { ...tell, enabled: false });
    const silent = await t.ada.call("starts.save", { start: called({}, tell) });
    const without = (answer: Awaited<ReturnType<typeof t.post>>) => ({ ...answer, headers: { ...answer.headers, date: "" } });
    const wrong = without(await t.call({ ...start, secret: `${start.secret}x` }));
    expect(wrong).toMatchObject(notAccepted);
    const others = [{ ...start, path: `/api/start/${"A".repeat(22)}` }, { ...start, path: "/api/start/" }, { ...start, path: `/api/start/${"x".repeat(5000)}` }, off, { ...start, path: new URL(silent.address as string).pathname }];
    for (const each of others) expect(without(await t.call(each))).toEqual(wrong);
    expect(t.states(start.id)).toEqual([]);
  });
  it("comes from a page in a browser, also one of this server, and does not count as a wrong try", async () => {
    const t = await setUp();
    const start = await t.make({}, tell);
    for (const origin of ["https://evil.example", "null", t.ada.origin, t.ada.origin, t.ada.origin, t.ada.origin]) expect(await t.call(start, "{}", { origin })).toMatchObject(notAccepted);
    expect(await t.post(start.path)).toMatchObject(notAccepted);
    expect(t.states(start.id)).toEqual([]);
    expect((await t.post(start.path, "", { origin: "https://evil.example", "access-control-request-method": "POST" }, "OPTIONS")).headers).not.toHaveProperty("access-control-allow-origin");
    expect((await t.post(start.path, "", {}, "GET")).status).toBe(404);
  });
  it("makes only wrong calls wait, longer each time", async () => {
    const t = await setUp();
    const start = await t.make({}, tell);
    const unknown = `/api/start/${"B".repeat(22)}`;
    for (const path of [start.path, unknown]) {
      const answers: number[] = [];
      for (let call = 0; call < 10; call++) answers.push((await t.post(path)).status);
      expect(answers).toEqual([401, 401, 401, 401, 401, 429, 429, 429, 429, 429]);
      expect(await t.post(path)).toMatchObject({ body: '{"problem":"Too many attempts."}', headers: { "retry-after": "5" } });
    }
    expect(await t.call(start)).toMatchObject(accepted);
    expect((await t.post(start.path)).status).toBe(429);
    t.later(5 * second);
    expect((await t.post(start.path)).status).toBe(401);
    expect((await t.post(start.path)).headers["retry-after"]).toBe("10");
    expect(await t.call(start)).toMatchObject(accepted);
  });
  it("counts for the caller's address too where callers can be told apart, and never for signing in", async () => {
    const t = await setUp({ env: { NH_TRUSTED_PROXY: "127.0.0.1" } });
    const start = await t.make({}, tell);
    const from = (address: string) => ({ "x-forwarded-for": address });
    for (let call = 0; call < 5; call++) expect((await t.post(`/api/start/${String(call).repeat(22)}`, "{}", from("203.0.113.5"))).status).toBe(401);
    expect((await t.post(start.path, "{}", from("203.0.113.5"))).status).toBe(429);
    expect((await t.post(start.path, "{}", from("203.0.113.6"))).status).toBe(401);
    expect(await t.call(start, "{}", from("203.0.113.5"))).toMatchObject(accepted);
    const again = new TestClient(t.server.port);
    expect(await again.signIn("signin", { username: "ada", password: again.password }, from("203.0.113.5"))).toMatchObject({ state: "signed-in" });
  });
});

describe("who is signed in", () => {
  it("does not matter: a cookie changes nothing, and none is given", async () => {
    const t = await setUp();
    const start = await t.make({}, tell);
    const { cookie } = t.ada;
    expect(await t.post(start.path, "{}", { cookie })).toMatchObject(notAccepted);
    // With their cookie, nothing else of this person is served now.
    await t.ada.confirmed("server.updateSettings", { requireSecondFactor: true });
    expect((await t.post("/api/upload", "{}", { cookie })).status).toBe(403);
    expect(await t.post(start.path, "{}", { cookie })).toMatchObject(notAccepted);
    const answer = await t.call(start, "{}", { cookie });
    expect(answer).toMatchObject(accepted);
    expect(answer.headers).not.toHaveProperty("set-cookie");
  });
  it("does not matter to the owner's account either, but it has to be in use", async () => {
    const t = await setUp();
    const bob = await member(t.server, t.ada);
    const { id } = await bob.call("starts.save", { start: called({}, tell) });
    const made = await bob.confirmed("starts.newSecret", { id });
    const to = { path: new URL(made.address).pathname, secret: made.secret };
    expect(await t.call(to)).toMatchObject(accepted);
    const user = t.services.accounts.users().find(({ username }) => username === "bob")?.id as string;
    await t.ada.confirmed("users.update", { id: user, disabled: true });
    expect(await t.call(to)).toMatchObject(notAccepted);
    await t.ada.confirmed("users.delete", { id: user, username: "bob" });
    expect(await t.call(to)).toMatchObject(notAccepted);
    expect(t.services.db.all("SELECT * FROM start_addresses")).toEqual([]);
  });
});

describe("the address and its secret", () => {
  it("are given with the password, and a new secret ends the old one", async () => {
    const t = await setUp();
    const { id, address } = await t.ada.call("starts.save", { start: called({}, tell) });
    expect(address).toMatch(new RegExp(`^${t.ada.origin}/api/start/[\\w-]{22}$`));
    await expect(t.ada.call("starts.newSecret", { id })).rejects.toThrow();
    const first = await t.ada.confirmed("starts.newSecret", { id });
    expect(first).toEqual({ address, secret: expect.stringMatching(/^st_[\w-]{43}$/), reach: "home" });
    const path = new URL(first.address).pathname;
    const second = await t.ada.confirmed("starts.newSecret", { id });
    expect(second.address).toBe(address);
    expect(await t.call({ path, secret: first.secret })).toMatchObject(notAccepted);
    expect(await t.call({ path, secret: second.secret })).toMatchObject(accepted);
    expect(JSON.stringify(await t.ada.call("starts.list", {}))).not.toContain(second.secret);
  });
  it("end when the start does, or when something else starts it", async () => {
    const t = await setUp();
    const start = await t.make({}, tell);
    const daily: StartDraft = called({}, { ...tell, when: { kind: "repeat", cron: "0 0 * * *", timeZone: "UTC" } });
    expect((await t.ada.call("starts.save", { id: start.id, start: daily })).address).toBeNull();
    await expect(t.ada.confirmed("starts.newSecret", { id: start.id })).rejects.toThrow("Only work that another program starts has a secret.");
    expect((await t.ada.call("starts.save", { id: start.id, start: called({}, tell) })).address).not.toBe(start.address);
    expect(await t.call(start)).toMatchObject(notAccepted);
    const other = await t.make({}, tell);
    await t.ada.call("starts.delete", { id: other.id });
    expect(await t.call(other)).toMatchObject(notAccepted);
    expect(t.services.secrets.get(t.space.id, `start:${other.path.slice(11)}`)).toBeUndefined();
  });
  it("are not for an API key", async () => {
    const t = await setUp();
    const { id } = await t.ada.call("starts.save", { start: called({}, tell) });
    const { key } = await t.ada.confirmed("apiKeys.create", { name: "k", access: "change" });
    const reply = await t.post("/api/v1/starts.newSecret", JSON.stringify({ params: { id }, confirm: { password: t.ada.password } }), { authorization: `Bearer ${key}` });
    expect(reply.status).toBe(403);
    expect(reply.body).toContain("An API key cannot do this.");
  });
  it("say whether only the home network can call", async () => {
    const t = await setUp();
    const { id } = await t.ada.call("starts.save", { start: called({}, tell) });
    const home = new TestClient(t.server.port, "http://192.168.1.9:8080", "192.168.1.9:8080");
    await home.signIn("signin", { username: "ada", password: home.password });
    await home.connect();
    expect(await home.confirmed("starts.newSecret", { id })).toMatchObject({ address: expect.stringMatching(/^http:\/\/192\.168\.1\.9:8080\/api\/start\//), reach: "home" });
    home.close();
  });
  it("say that programs on the internet can call a public address", async () => {
    vi.useFakeTimers({ toFake: ["Date"], now: began });
    const server = await startTestServer({ env: { NH_PUBLIC_URL: "https://ai.example.com", NH_TRUSTED_PROXY: "127.0.0.1" } });
    try {
      const ada = new TestClient(server.port, "https://ai.example.com", "ai.example.com");
      expect(await ada.signIn("setup", { code: server.setupCode(), username: "ada", password: ada.password })).toMatchObject({ state: "signed-in" });
      await ada.connect();
      const { id } = await ada.call("starts.save", { start: called({}, tell) });
      expect(await ada.confirmed("starts.newSecret", { id })).toMatchObject({ address: expect.stringMatching(/^https:\/\/ai\.example\.com\/api\/start\//), reach: "public" });
      ada.close();
    } finally { await server.stop(); }
  });
});

describe("what a call may start", () => {
  it("is nothing that changes files without asking", async () => {
    const t = await setUp();
    const workspace = await t.ada.call("workspaces.create", { name: "W", kind: "scratch" });
    const agent = (mode: "accept-edits" | "auto-run", hosts: boolean) => called({}, { does: { kind: "agent", workspaceId: workspace.id, ownCopy: false, mode, limits: { turns: 20, minutes: 60 }, web: false, hosts } });
    await expect(t.ada.confirmed("starts.save", { start: agent("accept-edits", true) })).rejects.toThrow("This needs a copy of its own");
    await expect(t.ada.confirmed("starts.save", { start: agent("auto-run", true) })).rejects.toThrow("only when they reach no host");
    expect(t.services.db.all("SELECT * FROM start_addresses")).toEqual([]);
  });
});

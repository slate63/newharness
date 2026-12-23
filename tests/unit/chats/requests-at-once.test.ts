import { afterEach, describe, expect, it, vi } from "vitest";
import type { Params } from "../../../packages/protocol/src/index.ts";
import { TestClient } from "../../fixtures/client.ts";
import type { FakeReply, FakeRequest } from "../../fixtures/fake-model.ts";
import { FakeModel } from "../../fixtures/fake-model.ts";
import { startTestServer, type TestServer } from "../../fixtures/server.ts";

vi.setConfig({ testTimeout: 90_000 });
const running: TestServer[] = [];
afterEach(async () => { await Promise.all(running.splice(0).map((server) => server.stop())); });

const usual = { apiPath: "", modelNames: [], contextSize: null, extraBody: {} };
const opening = (request: FakeRequest) => JSON.stringify(request.messages.find((message) => message.role === "user")?.content ?? "");
const isHelper = (request: FakeRequest) => opening(request).includes("[part]");
const isTitle = (request: FakeRequest) => String(request.messages[0]?.content).startsWith("[utility]");
/** Hands on `count` tasks that do not touch each other; each helper takes a moment. */
const handOn = (count: number, delayMs = 60) => (request: FakeRequest): FakeReply => {
  if (isHelper(request)) return { text: "A small report.", delayMs };
  if (!opening(request).includes("hand on")) return { text: "Quick answer." };
  const tasks = Array.from({ length: count }, (_, index) => ({ id: `t${index}`, helper: "scout", task: `[part] ${index}` }));
  return request.messages.some((message) => message.role === "assistant") ? { text: "All handed on." } : { calls: [{ name: "delegate", args: { tasks } }] };
};

async function start(slots?: number) {
  const model = new FakeModel(handOn(6));
  model.slots = slots;
  /** The most helpers that were answered together, and everybody's text that was. */
  const seen = { helpers: 0, together: [] as string[][], erased: [] as number[] };
  const { fetch } = model;
  Object.assign(model, { fetch: async (...[url, init]: Parameters<typeof fetch>) => {
    const slot = /\/slots\/(\d+)/.exec(url)?.[1];
    if (slot) { seen.erased.push(Number(slot)); expect(model.working, "nobody is answered while slots are emptied").toEqual([]); await new Promise((r) => setTimeout(r, 15)); }
    const answer = await fetch(url, init);
    if (url.includes("/chat/")) { seen.helpers = Math.max(seen.helpers, model.working.filter(isHelper).length); seen.together.push(model.working.map(opening)); }
    return answer;
  } });
  const server = await startTestServer({ model });
  running.push(server);
  const ada = await server.administrator();
  const [connection] = await ada.call("models.connections", {});
  if (!connection) throw new Error("There is no connection.");
  const { id, name, kind, address, scope } = connection;
  const set = (requestsAtOnce: number, more: Partial<Params<"models.saveConnection">> = {}) => ada.confirmed("models.saveConnection", { id, name, kind, address, scope, enabled: true, custom: { ...usual, requestsAtOnce }, ...more });
  return { server, model, ada, connection, set, seen };
}
const member = async (server: TestServer, ada: TestClient) => {
  const { code } = await ada.confirmed("users.invite", { role: "member" });
  const bob = new TestClient(server.port);
  await bob.signIn("invitation", { code, username: "bob", password: bob.password });
  await bob.connect();
  return bob;
};
const agent = async (client: TestClient) => {
  const workspace = await client.call("workspaces.create", { name: "Work", kind: "scratch" });
  return (await client.call("conversations.create", { kind: "agent", workspaceId: workspace.id, mode: "accept-edits", effort: "off" })).id;
};

describe("requests at once", () => {
  it("is one until somebody changes it, whatever the program offers", async () => {
    const { server, ada, connection, seen } = await start(4);
    expect(connection.offeredAtOnce).toBe(4);
    expect(connection.custom.requestsAtOnce).toBeUndefined();
    expect((await ada.say(await agent(ada), "hand on")).events.find((event) => event.kind === "tool")?.body).toMatchObject({ summary: "6 of 6 helpers done" });
    expect(seen.helpers).toBe(1);
    expect(server.model.requests.filter(isHelper)).toHaveLength(6);
  });
  it.each([[2, undefined, 2], [4, 4, 4], [8, 2, 2]])("set to %i where the program offers %s, %i helpers work side by side", async (wanted, offered, together) => {
    const { ada, set, seen } = await start(offered);
    expect(await set(wanted)).toMatchObject({ offeredAtOnce: offered ?? null, custom: { requestsAtOnce: wanted } });
    const view = await ada.say(await agent(ada), "hand on");
    expect(view.events.find((event) => event.kind === "tool")?.body).toMatchObject({ ok: true, summary: "6 of 6 helpers done" });
    expect(view.events.at(-1)).toMatchObject({ body: { text: "All handed on." } });
    expect(seen.helpers).toBe(together);
  });
  it("takes a change while helpers are at work, up and down", async () => {
    const { model, ada, set, seen } = await start();
    model.script = handOn(12, 100);
    const id = await agent(ada);
    await ada.call("conversations.send", { id, text: "hand on" });
    await expect.poll(() => seen.helpers).toBe(1);
    await set(4);
    await expect.poll(() => model.working.filter(isHelper).length, { interval: 5, timeout: 20_000 }).toBe(4);
    await set(1);
    await expect.poll(() => model.working.length, { interval: 5, timeout: 20_000 }).toBeLessThanOrEqual(1);
    seen.helpers = 0;
    const view = await ada.settled(id);
    expect(seen.helpers).toBeLessThanOrEqual(1);
    expect(view.events.find((event) => event.kind === "tool")?.body).toMatchObject({ summary: "12 of 12 helpers done" });
  });
  it("answers the same person's chat while helpers are still at work", async () => {
    const { model, ada, set } = await start();
    await set(2);
    model.script = handOn(12, 100);
    const id = await agent(ada);
    await ada.call("conversations.send", { id, text: "hand on" });
    await expect.poll(() => model.working.filter(isHelper).length, { timeout: 20_000 }).toBe(2);
    const before = model.requests.filter(isHelper).length;
    const chat = await ada.call("conversations.create", { kind: "chat" });
    expect((await ada.say(chat.id, "a question")).events.at(-1)).toMatchObject({ body: { text: "Quick answer." } });
    // At most the two that were at work and the two that came next were served before it was seen to be done.
    expect(model.requests.filter(isHelper).length - before).toBeLessThanOrEqual(4);
    expect((await ada.call("conversations.open", { id })).conversation.activity).not.toBe("idle");
    await ada.call("conversations.stop", { id });
  });
  it("never answers two people together, and empties every slot in between", async () => {
    const { server, model, ada, set, seen } = await start(4);
    await set(4);
    const bob = await member(server, ada);
    const mark = (who: string) => (request: FakeRequest) => JSON.stringify(request.messages).includes(who);
    model.script = (request) => {
      const reply = handOn(6, 20)(request);
      const who = mark("adas-zebra")(request) ? "adas-zebra" : "bobs-heron";
      return reply.calls ? { calls: [{ name: "delegate", args: { tasks: Array.from({ length: 6 }, (_, index) => ({ id: `t${index}`, helper: "scout", task: `[part] ${who} ${index}` })) } }] } : reply;
    };
    const [mine, his] = [await agent(ada), await agent(bob)];
    seen.together.length = 0; seen.erased.length = 0;
    const views = await Promise.all([ada.say(mine, "hand on adas-zebra"), bob.say(his, "hand on bobs-heron")]);
    for (const view of views) expect(view.events.find((event) => event.kind === "tool")?.body).toMatchObject({ summary: "6 of 6 helpers done" });
    for (const together of seen.together) expect(together.some((text) => text.includes("adas-zebra")) && together.some((text) => text.includes("bobs-heron")), together.join(" | ")).toBe(false);
    // Their titles come last, and take turns too.
    for (const client of [ada, bob]) await expect.poll(async () => (await client.call("conversations.list", {}))[0]?.title).toBe("A short title");
    // Each time: all four, and the question whether there is a fifth.
    expect(seen.erased.length).toBeGreaterThan(0);
    expect(seen.erased.length % 5).toBe(0);
    for (let at = 0; at < seen.erased.length; at += 5) expect(seen.erased.slice(at, at + 5)).toEqual([0, 1, 2, 3, 4]);
  });
  it("still empties the slots that were used before the number went down", async () => {
    const { server, ada, set, seen } = await start(4);
    await set(4);
    await ada.say(await agent(ada), "hand on");
    await set(1);
    const bob = await member(server, ada);
    seen.erased.length = 0;
    await bob.say((await bob.call("conversations.create", { kind: "chat" })).id, "a question");
    expect(seen.erased.slice(0, 4)).toEqual([0, 1, 2, 3]);
  });
});

describe("the setting", () => {
  it("is a whole number from 1 to 16, for whoever may change the connection", async () => {
    const { server, ada, connection, set } = await start(4);
    for (const wrong of [0, 17, 1.5, -1]) await expect(set(wrong), String(wrong)).rejects.toMatchObject({ code: "invalid" });
    expect((await set(3)).custom.requestsAtOnce).toBe(3);
    const bob = await member(server, ada);
    const { id, name, kind, address, scope } = connection;
    await expect(bob.confirmed("models.saveConnection", { id, name, kind, address, scope, enabled: true, custom: { ...usual, requestsAtOnce: 9 } })).rejects.toMatchObject({ code: "refused" });
    // Leaving the custom settings out keeps it, and 1 is the same as not set.
    expect((await ada.confirmed("models.saveConnection", { id, name, kind, address, scope, enabled: true })).custom.requestsAtOnce).toBe(3);
    expect(await set(1)).toMatchObject({ custom: usual });
    expect((await ada.call("models.connections", {}))[0]?.custom).toEqual(usual);
  });
  it("opens a connection saved before there was such a setting, and keeps the last offer while the program is away", async () => {
    const { server, model, ada, connection, set } = await start(4);
    const { db, connections } = server.core.services;
    const body = JSON.parse(String(db.get("SELECT body FROM connections WHERE id = ?", connection.id)?.body)) as Record<string, unknown>;
    delete body.offeredAtOnce;
    db.run("UPDATE connections SET body = ? WHERE id = ?", JSON.stringify(body), connection.id);
    const ref = { connectionId: connection.id, model: "fake-model" };
    expect((await ada.call("models.connections", {}))[0]).toMatchObject({ offeredAtOnce: null });
    expect(connections.atOnce("server", ref)).toBe(1);
    await set(8);
    expect(connections.atOnce("server", ref)).toBe(4);
    const { fetch } = model;
    Object.assign(model, { fetch: async () => new Response("{}", { status: 503 }) });
    expect(await ada.call("models.refresh", { id: connection.id })).toMatchObject({ problem: expect.any(String), offeredAtOnce: 4 });
    // It was started anew without saying how many.
    Object.assign(model, { fetch });
    model.slots = undefined;
    expect(await ada.call("models.refresh", { id: connection.id })).toMatchObject({ problem: null, offeredAtOnce: null });
    expect(connections.atOnce("server", ref)).toBe(8);
    // Another address is another program.
    expect(await set(8, { address: "http://127.0.0.1:9", allowPrivate: true })).toMatchObject({ offeredAtOnce: null });
  });
  it("titles, search and the model test keep working next to it", async () => {
    const { server, model, ada, connection, set } = await start(4);
    await set(4);
    const { id } = await ada.call("conversations.create", { kind: "chat" });
    await Promise.all([ada.say(id, "a question"), ada.call("models.probe", { connectionId: connection.id, model: "fake-model" })]);
    await expect.poll(async () => (await ada.call("conversations.list", {}))[0]?.title).toBe("A short title");
    expect(model.utilityRequests.every(isTitle)).toBe(true);
    await ada.call("models.setRoles", { embedding: { connectionId: connection.id, model: "fake-embed" } });
    expect(await server.core.services.skills.ranker(server.core.services.accounts.users()[0]?.id as string, "garden", ["a garden", "a car"])).toBeTruthy();
  });
});

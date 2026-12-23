import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { createHarness } from "../../packages/core/test/harness.ts";
import type { PushedEvent } from "../../packages/protocol/src/index.ts";
import { TestClient } from "../fixtures/client.ts";
import { startTestServer, type TestServer } from "../fixtures/server.ts";

const changes = (events: readonly PushedEvent[], id: string) => events.flatMap((event) => (event.type === "conversation.changed" && event.conversation.id === id ? [event.conversation] : []));

describe("what was not read yet", () => {
  let server: TestServer;
  let ada: TestClient;
  let second: TestClient;
  beforeAll(async () => {
    server = await startTestServer();
    ada = await server.administrator();
    second = new TestClient(server.port);
    second.cookie = ada.cookie;
    await second.connect();
  }, 60_000);
  beforeEach(async () => {
    server.model.script = () => ({ text: "Done." });
    for (const client of [ada, second]) await client.call("presence.set", { looking: false, conversationId: null });
  });
  afterAll(async () => { ada.close(); second.close(); await server.stop(); });

  const space = () => server.core.services.spaces.get(server.core.services.accounts.users()[0]?.id as string);
  const stored = (id: string) => space().conversation(id);
  const chat = async () => (await ada.call("conversations.create", { kind: "chat" })).id;
  const unreadChat = async () => {
    const id = await chat();
    await ada.say(id, "hi");
    await expect.poll(() => stored(id).unread).toBe(true);
    return id;
  };

  it("is a chat whose reply ended, however short, while no page looked at it", async () => {
    const id = await chat();
    // Open in a page, but nobody uses that page; and somebody uses another one, which shows something else.
    await second.call("presence.set", { looking: false, conversationId: id });
    await ada.call("presence.set", { looking: true, conversationId: null });
    const { events } = await ada.say(id, "hi");
    await expect.poll(() => changes(second.events, id).at(-1)).toMatchObject({ unread: true, activity: "idle" });
    expect(stored(id).updatedAt).toBe(events.at(-1)?.at);
    expect((await ada.call("conversations.list", {})).find((each) => each.id === id)?.unread).toBe(true);
  });
  it("is none that a page looks at when the reply ends", async () => {
    const id = await chat();
    await second.call("presence.set", { looking: true, conversationId: id });
    await ada.say(id, "hi");
    expect(stored(id).unread).toBeUndefined();
  });
  it("is over on every page once somebody looks at it, which does not move it up the list", async () => {
    const id = await unreadChat();
    const { updatedAt } = stored(id);
    ada.events.length = 0;
    // A page that nobody uses, or that shows another chat, does not count.
    await second.call("presence.set", { looking: false, conversationId: id });
    await second.call("presence.set", { looking: true, conversationId: await chat() });
    expect(stored(id).unread).toBe(true);
    await second.call("presence.set", { looking: true, conversationId: id });
    await expect.poll(() => changes(ada.events, id)).toMatchObject([{ unread: false, updatedAt }]);
    expect(stored(id)).toMatchObject({ unread: false, updatedAt });
    // Looking again changes nothing more.
    await second.call("presence.set", { looking: true, conversationId: id });
    expect(changes(ada.events, id)).toHaveLength(1);
  });
  it("stays so when its question is answered without looking", async () => {
    const id = await unreadChat();
    server.model.script = (request) => (request.messages.at(-1)?.role === "tool" ? { text: "Done." } : { calls: [{ name: "ask_user", args: { question: "Red or blue?" } }] });
    await ada.call("conversations.send", { id, text: "paint" });
    await expect.poll(async () => (await ada.call("conversations.open", { id })).pending.length).toBe(1);
    const requestId = (await ada.call("conversations.open", { id })).pending[0]?.id as string;
    server.model.script = () => ({ text: "Done.", delayMs: 200 });
    await ada.call("conversations.answer", { id, requestId, answer: { kind: "question", text: "Red" } });
    expect(stored(id).unread).toBe(true);
    await ada.settled(id);
  });
  it("is also a chat that an API key wrote into, and an incognito one", async () => {
    const { key } = await ada.confirmed("apiKeys.create", { name: "k", access: "change" });
    const id = await chat();
    const sent = await fetch(`http://localhost:${server.port}/api/v1/conversations.send`, { method: "POST", headers: { authorization: `Bearer ${key}` }, body: JSON.stringify({ params: { id, text: "hi" } }) });
    expect(sent.status).toBe(200);
    await expect.poll(() => stored(id).unread).toBe(true);
    const hidden = (await ada.call("conversations.create", { kind: "chat", incognito: true })).id;
    await ada.say(hidden, "hi");
    await expect.poll(() => stored(hidden).unread).toBe(true);
  });
  it("is no fork of such a chat", async () => {
    const fork = await ada.call("conversations.fork", { id: await unreadChat() });
    expect(fork.unread).toBeUndefined();
    expect(stored(fork.id).unread).toBeUndefined();
  });
  it("is no conversation of a job, neither when the job ends nor after a message to it", async () => {
    const workspace = await ada.call("workspaces.create", { name: "w", kind: "scratch" });
    const job = await ada.call("jobs.create", { prompt: "paint", title: "Paint", workspaceId: workspace.id, mode: "ask" });
    await expect.poll(async () => (await ada.call("jobs.list", {})).find(({ id }) => id === job.id)?.state).toBe("finished");
    expect(stored(job.conversationId).unread).toBeUndefined();
    await ada.say(job.conversationId, "and the door");
    expect(stored(job.conversationId).unread).toBeUndefined();
  });
});

it("is no helper's work, and nothing fails when the chat is gone", async () => {
  const h = await createHarness();
  h.engine.notices.connect({ engine: h.engine, spaces: h.spaces, config: { log: (line: string) => h.log.push(line) } as never });
  const { id } = h.create();
  const { kind, model, window, effort, mode } = h.ada.conversation(id);
  const helper = h.ada.createConversation({ kind, model, window, effort, mode, pinned: false, incognito: false, projectId: null, workspaceId: null, instructions: "", parentId: id });
  await (await h.engine.send(h.ada, helper.id, { text: "look", attachments: [] }, { ask: async () => { throw new Error("Nobody is asked."); } })).finished;
  expect(h.ada.conversation(helper.id).unread).toBeUndefined();
  await h.say(id, "hi");
  expect(h.ada.conversation(id).unread).toBe(true);
  h.ada.deleteConversation(id);
  h.engine.notices.ended(h.ada, { conversationId: id, began: Date.now(), stopped: false, quiet: false, job: false, limit: null });
  h.engine.notices.looked(h.ada, id);
  expect(h.log).toEqual([]);
  h.engine.notices.close();
  h.spaces.close();
  h.tables.close();
});

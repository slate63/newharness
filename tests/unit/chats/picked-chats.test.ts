import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { pickedChats } from "../../../packages/core/src/chats/picked.ts";
import { holdsOutsideText } from "../../../packages/core/src/conversation/outside-text.ts";
import { estimateTokens } from "../../../packages/core/src/conversation/tokens.ts";
import { holdsWebText, markWebText } from "../../../packages/core/src/conversation/web-text.ts";
import { privateMaterial } from "../../../packages/core/src/permissions/private-material.ts";
import { rememberOutsideText } from "../../../packages/core/src/storage/settings.ts";
import type { ModelRef } from "../../../packages/protocol/src/index.ts";
import type { FakeRequest } from "../../fixtures/fake-model.ts";
import { startLeaving, stepsOf } from "../../fixtures/leaving.ts";
import { writeChat } from "../../fixtures/past-chats.ts";

const cleanup: (() => unknown)[] = [];
let h: Awaited<ReturnType<typeof startLeaving>>;
/** Where each model runs, by its connection, and whether it can call tools. */
let machines: Record<string, string>, callsTools: boolean | null;
let own: ModelRef, second: ModelRef;
const home = "192.168.1.20", away = "models.example.com", secret = "The 2 kW fan heater, because it is dry.";
beforeAll(async () => {
  h = await startLeaving(cleanup);
  const { connections } = h.services, list = connections.list.bind(connections);
  const [first] = list(h.space.id);
  own = { connectionId: first?.id as string, model: "fake-model" };
  second = { connectionId: "second", model: "fake-model" };
  connections.list = (user) => list(user).flatMap((each) => {
    const here = { ...each, machine: machines[each.id] ?? home, models: each.models.map((model) => ({ ...model, tools: callsTools })) };
    return each.id === own.connectionId ? [here, { ...here, id: second.connectionId, machine: machines[second.connectionId] ?? home }] : [here];
  });
});
afterAll(async () => { for (const stop of cleanup.splice(0)) await stop(); });
beforeEach(() => { machines = {}; callsTools = true; h.server.model.requests.length = 0; h.server.model.script = () => ({ text: "Yes." }); });
afterEach(() => {
  h.space.updateSettings({ pastChats: true });
  for (const { id } of h.space.conversations.db.all("SELECT id FROM conversations")) if (h.space.has(String(id))) h.space.deleteConversation(String(id));
});

const at = "2026-11-03T17:20:00.000Z";
const heating = (over: Partial<Parameters<typeof writeChat>[1]> = {}) => writeChat(h.space, { title: "Greenhouse heating", at, said: ["Which heater suits a small greenhouse?", secret], ...over });
const link = ({ id, title }: { id: string; title: string }) => `[${title}](#/c/${id})`;
const say = (id: string, text: string) => h.ada.say(id, text);
const events = (id: string) => h.space.storeFor(id).path(id);
const notices = (id: string) => events(id).flatMap((event) => (event.kind === "notice" && event.body.label.startsWith("past-chat") ? [event.body] : []));
const labels = (id: string) => notices(id).map(({ label }) => label);
const sent = () => JSON.stringify(h.server.model.requests);
const refused = "The user linked a chat that cannot be read here.";

it("reads the chats that a text links, each once and at most three", () => {
  expect(pickedChats("See [a (b)](#/c/k1) and [c](#/c/k2/e7), again [a](#/c/k1).")).toEqual(["k1", "k2"]);
  expect(pickedChats("[1](#/c/k1) [2](#/c/k2) [3](#/c/k3) [4](#/c/k4)")).toEqual(["k1", "k2", "k3"]);
  expect(pickedChats("#/c/k1, [x](https://example.com/#/c/k1), [x](#/project/k1), [x](#/c/../k1)")).toEqual([]);
});

describe("a chat that the person links", () => {
  it("is given with its text, before the model answers", async () => {
    const chat = heating(), id = await h.chat();
    await say(id, `Go on from ${link(chat)} please.`);
    expect(notices(id)).toEqual([{ label: `past-chat:${chat.id}`, text: expect.stringMatching(/^The user linked the chat "Greenhouse heating"\. Its text, shortened:\n<source name="Greenhouse heating" path="\/conversations\/[0-9a-z]{8}">\n# Greenhouse heating\n/) }]);
    expect(notices(id)[0]?.text).toContain(secret);
    expect(sent()).toContain(secret);
    expect(privateMaterial(h.services, h.space, id)).toEqual(['the chat "Greenhouse heating"']);
    expect(holdsOutsideText(h.services, h.space, id)).toBe(false);
    // The next message is about something else.
    await say(id, "Thanks.");
    expect(labels(id)).toHaveLength(1);
  });

  it("keeps to a twentieth of the window: the first message, and the newest that fit", async () => {
    const said = Array.from({ length: 60 }, (_, index) => `Message ${index}. ${"Words about the garden. ".repeat(12)}`);
    const chats = ["One", "Two", "Three", "Four"].map((title) => heating({ title, said: ["The very first question. ".repeat(200), ...said, "The newest answer."] }));
    const one = await h.chat();
    await say(one, link(chats[0] as never));
    const text = notices(one)[0]?.text ?? "";
    expect(estimateTokens(text)).toBeLessThanOrEqual(1638);
    expect(estimateTokens(text)).toBeGreaterThan(1300);
    expect(text).toContain("# One\n");
    expect(text).toContain("The very first question.");
    expect(text).toContain("\n[...]\n");
    expect(text).toContain("The newest answer.");
    expect(text).toContain("Message 59.");
    expect(text).not.toContain("Message 3.");
    const four = await h.chat();
    await say(four, chats.map(link).join(" "));
    expect(labels(four)).toEqual(chats.slice(0, 3).map((chat) => `past-chat:${chat.id}`));
    expect(estimateTokens(notices(four).map((notice) => notice.text).join(""))).toBeLessThanOrEqual(1638);
  });

  it("is given once for the same link twice, and again on the branch of another answer", async () => {
    const chat = heating(), id = await h.chat();
    await say(id, `${link(chat)} and ${link(chat)}`);
    expect(labels(id)).toHaveLength(1);
    const question = events(id).find((event) => event.kind === "user")?.id as string;
    await h.ada.call("conversations.regenerate", { id, eventId: question });
    await expect.poll(() => h.engine.isRunning(id)).toBe(false);
    expect(labels(id)).toEqual([`past-chat:${chat.id}`]);
    expect(h.space.storeFor(id).events(id).filter((event) => event.kind === "notice" && event.body.label.startsWith("past-chat"))).toHaveLength(2);
  });

  it("is given while steps are under way only once", async () => {
    const chat = heating(), id = await h.chat();
    h.server.model.script = (request: FakeRequest) => (stepsOf(request) < 2 ? { calls: [{ name: "find", args: { kind: "memory", query: "heater" } }] } : { text: "Done." });
    await say(id, link(chat));
    expect(labels(id)).toHaveLength(1);
  });

  it("is refused from another project, from an incognito chat, with a private file, and when it is gone", async () => {
    const { id: projectId } = await h.ada.call("projects.create", { name: "Garden" });
    const elsewhere = heating({ projectId }), hidden = heating({ said: [{ text: "See this.", attachments: [{ private: true }] }, secret] }), gone = heating(), open = heating();
    h.space.deleteConversation(gone.id);
    for (const chat of [elsewhere, hidden, gone]) {
      const id = await h.chat();
      await say(id, link(chat));
      expect(notices(id)).toEqual([{ label: `past-chat-refused:${chat.id}`, text: refused }]);
    }
    const { id } = await h.ada.call("conversations.create", { kind: "chat", incognito: true });
    await say(id, link(open));
    expect(notices(id)).toEqual([{ label: `past-chat-refused:${open.id}`, text: refused }]);
    expect(sent()).not.toContain(secret);
  });

  it("is given also when the assistant may not look through chats, because the person chose it", async () => {
    const chat = heating(), id = await h.chat();
    h.space.updateSettings({ pastChats: false });
    await say(id, link(chat));
    expect(labels(id)).toEqual([`past-chat:${chat.id}`]);
  });

  it("passes on that it holds text from outside or from the web", async () => {
    const chat = heating({ said: [{ text: "Read this.", attachments: [{ name: "plan.pdf" }] }, secret] }), id = await h.chat();
    markWebText(h.services, h.space, chat.id);
    await say(id, link(chat));
    expect(labels(id)).toEqual([`past-chat-foreign:${chat.id}`]);
    expect(holdsOutsideText(h.services, h.space, id)).toBe(true);
    expect(holdsWebText(h.space, id)).toBe(true);
  });
});

describe("a model on a machine outside the network", () => {
  it("is told how to read it, which asks first, and gets the text after a yes", async () => {
    const chat = heating(), id = await h.chat();
    machines = { [own.connectionId]: away };
    await say(id, link(chat));
    const path = `/conversations/${chat.id.slice(-8)}`;
    expect(notices(id)).toEqual([{ label: `past-chat-named:${chat.id}`, text: `The user linked the chat "Greenhouse heating". To read it, use read with the path ${path}.` }]);
    expect(sent()).not.toContain(secret);
    expect(await h.go(id, (request) => (stepsOf(request) ? { text: "Yes." } : { calls: [{ name: "read", args: { path } }] }))).toHaveLength(1);
    await say(id, link(chat));
    expect(labels(id)).toEqual([`past-chat-named:${chat.id}`, `past-chat:${chat.id}`]);
  });

  it("is told that it was not given when looking through chats is off", async () => {
    const chat = heating(), id = await h.chat();
    machines = { [own.connectionId]: away };
    h.space.updateSettings({ pastChats: false });
    await say(id, link(chat));
    expect(notices(id)).toEqual([{ label: `past-chat-refused:${chat.id}`, text: 'The user linked the chat "Greenhouse heating", but it was not given to you, because looking through earlier chats is off.' }]);
    expect(sent()).not.toContain(secret);
  });

  it.each([["the one that is chosen next", "second"], ["the one that answered so far", "own"]])("counts also when it is %s", async (_name, which) => {
    const chat = heating(), id = await h.chat();
    await say(id, "Hello.");
    machines = { [which === "own" ? own.connectionId : second.connectionId]: away };
    h.engine.chooseModel(h.space, id, second);
    await say(id, link(chat));
    expect(labels(id)).toEqual([`past-chat-named:${chat.id}`]);
    expect(sent()).not.toContain(secret);
  });

  it("gets nothing when it cannot call tools, and so could not ask", async () => {
    const chat = heating(), id = await h.chat();
    machines = { [own.connectionId]: away };
    callsTools = false;
    await say(id, link(chat));
    expect(notices(id)).toEqual([{ label: `past-chat-outside:${chat.id}`, text: refused }]);
    expect(sent()).not.toContain(secret);
  });
});

it("gives a private model that cannot call tools the text", async () => {
  const chat = heating(), id = await h.chat();
  callsTools = false;
  await say(id, link(chat));
  expect(labels(id)).toEqual([`past-chat:${chat.id}`]);
  expect(sent()).toContain("2 kW fan heater");
});

it("counts no link that the person did not write", async () => {
  const chat = heating(), id = await h.chat(), task = `Read ${link(chat)} and carry on.`;
  // As the task of a job is that the assistant wrote after it had read text from outside.
  rememberOutsideText(h.space.db, task);
  await say(id, task);
  expect(labels(id)).toEqual([]);
  // A helper's task is the assistant's too.
  const helper = h.space.createConversation({ ...h.space.conversation(id), parentId: id } as Parameters<typeof h.space.createConversation>[0]);
  await (await h.engine.send(h.space, helper.id, { text: `Look at ${link(chat)}.`, attachments: [] })).finished;
  expect(events(helper.id).some((event) => event.kind === "assistant")).toBe(true);
  expect(labels(helper.id)).toEqual([]);
  expect(sent()).not.toContain(secret);
});

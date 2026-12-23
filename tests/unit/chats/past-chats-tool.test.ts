import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { chatsOfReply, type PastDetail } from "../../../packages/core/src/chats/tool.ts";
import { holdsOutsideText } from "../../../packages/core/src/conversation/outside-text.ts";
import { holdsWebText, markWebText } from "../../../packages/core/src/conversation/web-text.ts";
import { privateMaterial } from "../../../packages/core/src/permissions/private-material.ts";
import type { ConversationEvent } from "../../../packages/protocol/src/index.ts";
import type { FakeReply, FakeRequest } from "../../fixtures/fake-model.ts";
import { isHelper, startLeaving, stepsOf } from "../../fixtures/leaving.ts";
import { askedOn, writeChat } from "../../fixtures/past-chats.ts";

const cleanup: (() => unknown)[] = [];
let h: Awaited<ReturnType<typeof startLeaving>>;
/** Where the model of every conversation runs, as its connection says. */
let machine: string;
const home = "192.168.1.20", away = "models.example.com";
beforeAll(async () => {
  // The answers name days and how long ago they were.
  vi.useFakeTimers({ toFake: ["Date"], now: askedOn });
  h = await startLeaving(cleanup);
  h.space.updateSettings({ timeZone: "Europe/Berlin" });
  const { connections } = h.services, list = connections.list.bind(connections);
  connections.list = (user) => list(user).map((each) => ({ ...each, machine }));
});
afterAll(async () => { vi.useRealTimers(); for (const stop of cleanup.splice(0)) await stop(); });
beforeEach(() => { machine = home; });
afterEach(async () => {
  h.space.updateSettings({ pastChats: true });
  for (const { id } of h.space.conversations.db.all("SELECT id FROM conversations")) h.space.deleteConversation(String(id));
});

const heating = () => writeChat(h.space, {
  title: "Greenhouse heating", at: "2026-11-03T17:20:00.000Z",
  said: ["Which heater suits a small greenhouse?", { text: "The 2 kW fan heater, because it is dry.", at: "2026-11-03T17:21:00.000Z" }, { text: "Thanks!", at: "2026-11-05T08:00:00.000Z" }],
});
const find = (query: string): FakeReply => ({ calls: [{ name: "find", args: { kind: "conversations", query } }] });
const read = (path: string, start?: number): FakeReply => ({ calls: [{ name: "read", args: { path, ...(start ? { start } : {}) } }] });
/** One step after the other, then an answer. */
const steps = (...replies: FakeReply[]) => (request: FakeRequest): FakeReply => replies[stepsOf(request)] ?? { text: "You chose the fan heater." };
const pathTo = ({ id }: { id: string }) => `/conversations/${id.slice(-8)}`;
const events = (id: string) => h.space.storeFor(id).path(id);
const results = (id: string) => events(id).flatMap((event) => (event.kind === "tool" ? [{ ...event.body, detail: event.body.detail as PastDetail }] : []));
const lastReply = (id: string) => events(id).findLast((event): event is Extract<ConversationEvent, { kind: "assistant" }> => event.kind === "assistant")?.body;

describe("what the model is told of an earlier chat", () => {
  it("finds it by its words and a time, and reads on from a line", async () => {
    const chat = heating(), id = await h.chat();
    expect(await h.go(id, steps(find("greenhouse heater last month"), read(pathTo(chat), 5)))).toEqual([]);
    const [found, text] = results(id);
    expect(found).toMatchObject({ ok: true, summary: 'found 1 earlier chat for "greenhouse heater last month"' });
    expect(found?.text).toBe(`Today is 2026-12-22. 1 earlier chat matches. It is old: check what may have changed.
<source name="Greenhouse heating" path="${pathTo(chat)}" at="2026-11-05, 6 weeks ago">
line 5, 2026-11-03, the user: Which heater suits a small greenhouse?
line 8, 2026-11-03, the assistant: The 2 kW fan heater, because it is dry.
</source>
To read on, use read with that path and start.`);
    expect(text).toMatchObject({ ok: true, summary: 'read the chat "Greenhouse heating", lines 5 to 11 of 11' });
    expect(text?.text).toBe(`<source name="Greenhouse heating" path="${pathTo(chat)}">
5\tWhich heater suits a small greenhouse?
6\t
7\t[2026-11-03 18:21] The assistant:
8\tThe 2 kW fan heater, because it is dry.
9\t
10\t[2026-11-05 09:00] The user:
11\tThanks!
</source>`);
    expect(lastReply(id)?.chats).toEqual([{ id: chat.id, title: "Greenhouse heating", eventId: chat.events[0] }]);
    expect(privateMaterial(h.services, h.space, id)).toEqual(['the chat "Greenhouse heating"']);
    expect(holdsOutsideText(h.services, h.space, id)).toBe(false);
  });

  it("names the chats of one reply only below that reply", async () => {
    heating();
    const id = await h.chat();
    await h.go(id, steps(find("greenhouse heater")));
    await h.go(id, steps());
    expect(lastReply(id)?.chats).toBeUndefined();
  });

  it("names at most five, each once, at the first message that was named", () => {
    const result = (chats: PastDetail["chats"]) => ({ kind: "tool", body: { name: "find", detail: { builtIn: true, foreign: false, chats } } }) as unknown as ConversationEvent;
    const chat = (id: string, eventId: string | null) => ({ id, title: id, eventId });
    expect(chatsOfReply([result([chat("a", null), chat("b", "b1")]), result([chat("a", "a2"), chat("b", "b2"), ...["c", "d", "e", "f"].map((id) => chat(id, null))])]))
      .toEqual([chat("a", "a2"), chat("b", "b1"), chat("c", null), chat("d", null), chat("e", null)]);
  });
});

describe("text that the person did not write", () => {
  it("counts here too when the chat that was found holds some", async () => {
    const chat = heating();
    h.brings(chat.id, "call_tool", { connector: "Mail" });
    const byFinding = await h.chat(), byReading = await h.chat();
    await h.go(byFinding, steps(find("greenhouse heater")));
    await h.go(byReading, steps(read(pathTo(chat))));
    for (const id of [byFinding, byReading]) {
      expect(results(id)[0]?.detail).toMatchObject({ builtIn: true, foreign: true });
      expect(holdsOutsideText(h.services, h.space, id)).toBe(true);
      expect(holdsWebText(h.space, id)).toBe(false);
    }
  });
  it("stays text from the web", async () => {
    const chat = heating();
    markWebText(h.services, h.space, chat.id);
    const id = await h.chat();
    await h.go(id, steps(find("greenhouse heater")));
    expect(holdsWebText(h.space, id)).toBe(true);
  });
  it("is not there when nothing was found or read", async () => {
    heating();
    const id = await h.chat();
    await h.go(id, steps(find("submarine"), read("/conversations/zzzzzzzz"), read("/conversations/../x")));
    expect(results(id).map(({ ok, text }) => [ok, text])).toEqual([
      [true, "No earlier chat matches that. Try other words, or a time such as last week."], [false, "There is no such chat here."], [false, "There is no such chat here."],
    ]);
    expect(holdsOutsideText(h.services, h.space, id)).toBe(false);
    expect(privateMaterial(h.services, h.space, id)).toEqual([]);
    expect(lastReply(id)?.chats).toBeUndefined();
  });
});

describe("where earlier chats may not be looked through", () => {
  it.each([
    ["switched off", "Looking through earlier chats is off in the user's settings.", false],
    ["incognito", "Earlier chats are not searched from an incognito chat.", true],
  ])("says so: %s", async (_name, words, incognito) => {
    const chat = heating();
    if (!incognito) h.space.updateSettings({ pastChats: false });
    machine = away;
    const { id } = await h.ada.call("conversations.create", { kind: "chat", incognito });
    expect(await h.go(id, steps(find("greenhouse heater"), read(pathTo(chat))))).toEqual([]);
    expect(results(id).map(({ ok, text }) => [ok, text])).toEqual([[false, words], [false, words]]);
    expect(holdsOutsideText(h.services, h.space, id)).toBe(false);
    // The tool names the kind all the same, so that the beginning of a conversation stays as it is.
    expect(JSON.stringify(h.server.model.requests.at(-1)?.tools)).toContain("conversations: what was said in the user's earlier chats");
  });
});

describe("a model on a machine outside the network", () => {
  const card = (at: string) => ({
    kind: "permission", tool: "conversations", title: "Let the assistant look through your earlier chats?", subjectKind: "text", rule: null, destructive: false,
    subject: `The model of this chat runs at ${at}, outside your network. What is found is sent there.`, reason: "You are asked once in each chat, and again when another machine answers.",
  });
  it("gets text after one yes, for searching and reading, and another machine asks again", async () => {
    const chat = heating(), id = await h.chat();
    machine = away;
    expect(await h.go(id, steps(find("greenhouse heater"), read(pathTo(chat))))).toMatchObject([card(away)]);
    expect(results(id).map(({ ok }) => ok)).toEqual([true, true]);
    expect(h.space.conversation(id).consents).toEqual([`past-chats:${away}`]);
    expect(await h.go(id, steps(find("greenhouse heater")))).toEqual([]);
    machine = "other.example.org";
    expect(await h.go(id, steps(read(pathTo(chat))))).toMatchObject([card("other.example.org")]);
    // Another chat has its own question.
    machine = away;
    expect(await h.go(await h.chat(), steps(find("greenhouse heater")))).toHaveLength(1);
  });
  it("gets nothing after a no, and is not asked about again in the same reply", async () => {
    const chat = heating(), id = await h.chat();
    machine = away;
    const ask = async (feedback?: string) => {
      h.server.model.script = steps(find("greenhouse heater"), read(pathTo(chat)));
      await h.ada.call("conversations.send", { id, text: "go" });
      const waiting = async () => (await h.ada.call("conversations.open", { id })).pending;
      await expect.poll(async () => (await waiting()).length, { timeout: 10_000 }).toBe(1);
      const [request] = await waiting();
      await h.ada.confirmed("conversations.answer", { id, requestId: request?.id as string, answer: { kind: "permission", allow: false, ...(feedback ? { feedback } : {}) } });
      await h.ada.settled(id);
      return results(id).slice(-2);
    };
    const words = "The user did not allow looking through earlier chats.";
    for (const result of await ask("Not there.")) expect(result).toMatchObject({ ok: false, text: `${words} They said: Not there.`, detail: { builtIn: true, foreign: false, chats: [], notAllowed: true } });
    expect(holdsOutsideText(h.services, h.space, id)).toBe(false);
    expect(h.space.conversation(id).consents).toEqual([]);
    // The next message asks anew.
    for (const result of await ask()) expect(result.text).toBe(words);
  });
  it("is asked about once for all helpers, and the yes is kept where they work for", async () => {
    heating();
    machine = away;
    const id = await h.agent();
    const tasks = ["a", "b"].map((task) => ({ id: task, helper: "scout", task: `look ${task}`, needs: [] }));
    const cards = await h.go(id, (request) => (isHelper(request) ? (stepsOf(request) ? { text: "Found." } : find("greenhouse heater")) : stepsOf(request) ? { text: "Over." } : { calls: [{ name: "delegate", args: { tasks } }] }));
    expect(cards).toMatchObject([card(away)]);
    expect(h.space.conversation(id).consents).toEqual([`past-chats:${away}`]);
    expect(privateMaterial(h.services, h.space, id)).toContain('the chat "Greenhouse heating"');
    expect(await h.go(id, steps(find("greenhouse heater")))).toEqual([]);
  });
  it("can be stopped while one helper waits for the question of another", async () => {
    heating();
    machine = away;
    const id = await h.agent();
    const tasks = ["a", "b"].map((task) => ({ id: task, helper: "scout", task: `look ${task}`, needs: [] }));
    h.server.model.script = (request) => (isHelper(request) ? find("greenhouse heater") : { calls: [{ name: "delegate", args: { tasks } }] });
    await h.ada.call("conversations.send", { id, text: "go" });
    await expect.poll(() => h.server.model.requests.slice(-2).filter(isHelper).length, { timeout: 10_000 }).toBe(2);
    await expect.poll(async () => (await h.ada.call("conversations.open", { id })).pending.length, { timeout: 10_000 }).toBe(1);
    await h.ada.call("conversations.stop", { id });
    expect((await h.ada.settled(id)).pending).toEqual([]);
    expect(h.space.conversation(id).consents).toEqual([]);
  });
  it("is asked about for a private model of a helper too, when its report goes on to that machine", async () => {
    heating();
    const { connections } = h.services, list = connections.list.bind(connections);
    const id = await h.agent();
    // The helper answers from the home network, the conversation from outside.
    connections.list = (user) => list(user).flatMap((each) => [each, { ...each, id: "outside", machine: away }]);
    const conversation = h.space.conversation.bind(h.space);
    h.space.conversation = (each) => { const stored = conversation(each); return each === id ? { ...stored, model: { ...stored.model, connectionId: "outside" } } : stored; };
    try {
      const { PastChatConsent } = await import("../../../packages/core/src/chats/allow.ts");
      const helper = h.space.createConversation({ ...conversation(id), parentId: id });
      const asked: unknown[] = [];
      const context = { conversation: helper, signal: new AbortController().signal, ask: async (request: unknown) => { asked.push(request); return { kind: "permission", allow: true }; } } as never;
      expect(await new PastChatConsent(h.services).ask(h.space, context)).toEqual({ ok: true });
      expect(asked).toMatchObject([card(away)]);
    } finally { connections.list = list; h.space.conversation = conversation; }
  });
});

import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Script } from "../../fixtures/fake-model.ts";
import type { TestClient } from "../../fixtures/client.ts";
import { startTestServer, type TestServer } from "../../fixtures/server.ts";

let server: TestServer;
let ada: TestClient;
const body = "Say the word quince.";
const text = `---\nname: fruit-words\ndescription: Writes fruit words for fruit lists.\n---\n${body}`;
const told = 'The user dismissed the skill \\"fruit-words\\"';
const reply: Script = () => ({ text: "Fine." });
const isSummary = (request: unknown) => JSON.stringify(request).includes("about to be shortened");
const newest = () => JSON.stringify(server.model.requests.at(-1)?.messages);
const count = (whole: string, part: string) => whole.split(part).length - 1;

beforeAll(async () => {
  server = await startTestServer({ script: reply });
  ada = await server.administrator();
  const { body: scan } = await ada.http("POST", "/api/skill?name=SKILL.md", text);
  await ada.confirmed("skills.install", { stagingId: (JSON.parse(scan) as { stagingId: string }).stagingId });
});
afterAll(() => server.stop());

async function chat() {
  server.model.script = reply;
  const [connection] = await ada.call("models.connections", {});
  const { id } = await ada.call("conversations.create", { kind: "chat", model: { connectionId: connection?.id as string, model: "fake-model" } } as never);
  return id;
}
const started = async () => { const id = await chat(); return { id, view: await ada.say(id, "/fruit-words now") }; };
const close = async (id: string) => { const { conversation } = await ada.call("conversations.open", { id }); await ada.call("conversations.dismissSkill", { id, skillId: conversation.skills[0]?.id as string }); };
const until = async (done: () => boolean) => { for (let i = 0; i < 200 && !done(); i++) await new Promise((r) => setTimeout(r, 20)); expect(done()).toBe(true); };

describe("skills in the window", () => {
  it("measures the text that is there, and marks a skill from an earlier message", async () => {
    const { id, view } = await started();
    expect(view.context.skills).toEqual([{ name: "fruit-words", tokens: expect.any(Number) }]);
    expect(view.context.skills?.[0]?.tokens).toBeGreaterThan(body.length / 7);
    expect(view.conversation.skills[0]?.retired).toBeUndefined();
    const later = await ada.say(id, "and more");
    expect(later.conversation.skills[0]?.retired).toBe(true);
    expect(later.context.skills?.[0]?.tokens).toBeGreaterThan(0);
  });
  it("carries a skill in force across a compaction, on one shared line of the breakdown", async () => {
    const { id } = await started();
    await ada.call("conversations.compact", { id });
    const { context } = await ada.call("conversations.open", { id });
    expect(context.skills?.[0]?.tokens).toBeGreaterThan(0);
    expect(context.parts.map((part) => part.name)).toContain("Skills");
    expect(context.parts.filter((part) => part.name.includes("fruit-words"))).toEqual([]);
  });
  it("tells the model once that a skill was closed, keeps the history, and frees the room at the next compaction", async () => {
    const { id } = await started();
    const before = server.model.requests.at(-1)?.messages ?? [];
    await close(id);
    const closed = await ada.say(id, "more fruit words for my fruit lists");
    expect(closed.conversation.skills).toEqual([]);
    expect(closed.context.skills?.[0]?.tokens).toBeGreaterThan(0);
    expect(server.model.requests.at(-1)?.messages.slice(0, before.length)).toEqual(before);
    expect(count(newest(), told)).toBe(1);
    expect(newest()).not.toMatch(/Skills that may fit this message: [^.]*fruit-words/);
    await ada.call("conversations.compact", { id });
    expect((await ada.call("conversations.open", { id })).context.skills).toEqual([]);
    await ada.say(id, "go on");
    expect(newest()).not.toContain(body);
  });
  it("tells the model before its next step when a skill is closed while it works", async () => {
    const id = await chat();
    server.model.script = (request) => (JSON.stringify(request.messages).includes('"tool"') ? { text: "Done." } : { calls: [{ name: "ask_user", args: { question: "Which?" } }] });
    await ada.call("conversations.send", { id, text: "/fruit-words now" });
    let pending: string | undefined;
    for (let i = 0; i < 200 && !pending; i++) { pending = (await ada.call("conversations.open", { id })).pending[0]?.id; await new Promise((r) => setTimeout(r, 20)); }
    await close(id);
    await ada.call("conversations.answer", { id, requestId: pending as string, answer: { kind: "question", text: "Any" } });
    await ada.settled(id);
    expect(count(newest(), told)).toBe(1);
  });
  it("does not bring back a skill that is closed while the summary is written", async () => {
    const { id } = await started();
    server.model.script = (request) => (isSummary(request) ? { text: "Goal: fruit. Skills: fruit-words.", delayMs: 60 } : { text: "Fine." });
    const asked = server.model.requests.length;
    const compacting = ada.call("conversations.compact", { id });
    await until(() => server.model.requests.length > asked);
    await close(id);
    await compacting;
    const view = await ada.say(id, "go on");
    expect(view.conversation.skills).toEqual([]);
    expect(newest()).not.toContain(body);
    expect(count(newest(), told)).toBe(1);
  });
  it("tells the model again on a branch that leaves before the skill was closed", async () => {
    const { id } = await started();
    const second = await ada.say(id, "and more");
    const user = second.events.findLast((event) => event.kind === "user");
    await close(id);
    await ada.call("conversations.regenerate", { id, eventId: user?.id as string });
    await ada.settled(id);
    expect(newest()).toContain(body);
    expect(count(newest(), told)).toBe(1);
  });
});

describe("the names behind the context meter", () => {
  it("tell what the conversation was given from what can be looked up", async () => {
    const { id } = await started();
    const lists = await ada.call("conversations.contextLists", { id });
    expect(lists.tools.map((tool) => tool.name)).toContain("find");
    expect(lists.skills.map((skill) => skill.name)).toContain("fruit-words");
    expect(lists.mcpTools).toEqual([]);
    expect(lists.mcpToolsOnDemand.length).toBeGreaterThan(0);
    for (const item of [...lists.tools, ...lists.skills, ...lists.mcpToolsOnDemand]) expect(item.tokens, item.name).toBeGreaterThan(0);
    expect(lists.helpers).toEqual([]);
    // A memory agreed to later is not in this conversation, but in the next.
    await ada.call("memory.add", { text: "Likes quince jam" } as never);
    expect((await ada.call("conversations.contextLists", { id })).memories).toEqual([]);
    const next = await started();
    expect((await ada.call("conversations.contextLists", { id: next.id })).memories.map((memory) => memory.name)).toEqual(["Likes quince jam"]);
    // One deleted later is still in the chats that were given it, so it is still named there.
    const [memory] = await ada.call("memory.list", {});
    await ada.call("memory.delete", { id: memory?.id as string });
    expect((await ada.call("conversations.contextLists", { id: next.id })).memories.map((each) => each.name)).toEqual(["Likes quince jam"]);
  });
  it("stand beside figures that add up to what is used, also once the model's own count is known", async () => {
    const { view } = await started();
    const { parts, used } = view.context;
    expect(Math.abs(parts.reduce((sum, part) => sum + part.tokens, 0) - used)).toBeLessThan(10);
    expect(parts.find((part) => part.name === "Conversation")?.tokens).toBeGreaterThan(0);
  });
  it("are empty before the first message", async () => { expect((await ada.call("conversations.contextLists", { id: await chat() })).tools).toEqual([]); });
});

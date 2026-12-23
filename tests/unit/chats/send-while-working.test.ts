import { afterAll, beforeAll, beforeEach, expect, it } from "vitest";
import type { TestClient } from "../../fixtures/client.ts";
import type { FakeRequest } from "../../fixtures/fake-model.ts";
import { startTestServer, type TestServer } from "../../fixtures/server.ts";

let server: TestServer;
let ada: TestClient;
beforeAll(async () => { server = await startTestServer(); ada = await server.administrator(); }, 60_000);
afterAll(() => server.stop());
beforeEach(() => { server.model.script = () => ({ text: "Hello." }); });

const asks = { calls: [{ name: "ask_user", args: { question: "Which?" } }] };
const has = (request: FakeRequest, text: string) => JSON.stringify(request.messages).includes(text);
const open = (id: string) => ada.call("conversations.open", { id });
const kinds = (view: Awaited<ReturnType<typeof open>>) => view.events.flatMap((event) => (event.kind === "user" ? [`user ${event.body.text}`] : event.kind === "assistant" ? [`model ${event.body.finish}`] : event.kind === "tool" ? ["tool"] : []));
/** A chat whose model has just asked a question, so it is in the middle of a step. */
async function atWork(kind: "chat" | "agent" = "chat") {
  server.model.script = (request) => (has(request, "The user answered") ? { text: "Done." } : asks);
  const extra = kind === "agent" ? { workspaceId: (await ada.call("workspaces.create", { name: "w", kind: "scratch" })).id } : {};
  const { id } = await ada.call("conversations.create", { kind, ...extra });
  await ada.call("conversations.send", { id, text: "start" });
  await expect.poll(async () => (await open(id)).pending.length).toBe(1);
  const answer = async () => { const [request] = (await open(id)).pending; await ada.call("conversations.answer", { id, requestId: request?.id as string, answer: { kind: "question", text: "this" } }); };
  return { id, answer };
}

it("is read after the step under way, before the next one", async () => {
  const { id, answer } = await atWork();
  const first = await ada.call("conversations.send", { id, text: "use blue" });
  await ada.call("conversations.send", { id, text: "and be quick" });
  const waiting = await open(id);
  expect(waiting.queued?.map((message) => message.text)).toEqual(["use blue", "and be quick"]);
  expect(kinds(waiting)).toEqual(["user start", "model tools"]);
  await answer();
  const view = await ada.settled(id);
  expect(kinds(view)).toEqual(["user start", "model tools", "tool", "user use blue", "user and be quick", "model stop"]);
  expect(view.queued).toBeUndefined();
  expect(view.events.find((event) => event.id === first.eventId)).toMatchObject({ kind: "user", body: { text: "use blue" } });
  // In the one request that followed, after the result.
  const last = server.model.requests.at(-1);
  expect(last?.messages.slice(-2).map((message) => message.role)).toEqual(["tool", "user"]);
  expect(has(last as FakeRequest, "use blue")).toBe(true);
});

it("keeps the work going when it arrives during the last reply", async () => {
  server.model.script = (request) => (has(request, "one more thing") ? { text: "That too." } : { text: "word ".repeat(60), delayMs: 20 });
  const { id } = await ada.call("conversations.create", { kind: "chat" });
  await ada.call("conversations.send", { id, text: "start" });
  await expect.poll(async () => (await open(id)).partial?.text.length ?? 0).toBeGreaterThan(0);
  await ada.call("conversations.send", { id, text: "one more thing" });
  expect(kinds(await ada.settled(id))).toEqual(["user start", "model stop", "user one more thing", "model stop"]);
});

it("is never lost, whenever it arrives", async () => {
  server.model.script = () => ({ text: "Hello." });
  const { id } = await ada.call("conversations.create", { kind: "chat" });
  for (let round = 0; round < 25; round++) {
    await ada.call("conversations.send", { id, text: `a${round}` });
    await new Promise((resolve) => { setTimeout(resolve, round); });
    await ada.call("conversations.send", { id, text: `b${round}` });
    const view = await ada.settled(id);
    expect(kinds(view).filter((line) => line === `user b${round}`)).toHaveLength(1);
    expect(kinds(view).at(-1)).toBe("model stop");
  }
  // Fifty messages with their replies: 7 seconds on a fast computer, up to 20 on GitHub's.
}, 60_000);

it("can be taken back until it is read", async () => {
  const { id, answer } = await atWork();
  const { eventId } = await ada.call("conversations.send", { id, text: "no, wait" });
  await ada.call("conversations.unsend", { id, eventId });
  expect((await open(id)).queued).toBeUndefined();
  // Once more does no harm: the answer to the first may have been lost.
  await ada.call("conversations.unsend", { id, eventId });
  const read = await ada.call("conversations.send", { id, text: "go on" });
  await answer();
  expect(kinds(await ada.settled(id)).join()).not.toContain("wait");
  await expect(ada.call("conversations.unsend", { id, eventId: read.eventId })).rejects.toMatchObject({ code: "conflict" });
});

it("stays in the history when the work is stopped or fails before it was read", async () => {
  const { id } = await atWork();
  await ada.call("conversations.send", { id, text: "unread" });
  await ada.call("conversations.stop", { id });
  const stopped = await open(id);
  expect(kinds(stopped).at(-1)).toBe("user unread");
  expect(stopped).toMatchObject({ conversation: { activity: "idle" } });
  server.model.script = () => ({ text: "Now it is read." });
  await ada.call("conversations.regenerate", { id, eventId: stopped.head as string });
  expect((await ada.settled(id)).events.at(-1)).toMatchObject({ body: { text: "Now it is read." } });

  server.model.script = () => ({ text: "word ".repeat(30), delayMs: 20, dieAfter: 10 });
  const failing = await ada.call("conversations.create", { kind: "chat" });
  await ada.call("conversations.send", { id: failing.id, text: "start" });
  await expect.poll(async () => (await open(failing.id)).partial?.text.length ?? 0).toBeGreaterThan(0);
  await ada.call("conversations.send", { id: failing.id, text: "unread" });
  expect(kinds(await ada.settled(failing.id)).at(-1)).toBe("user unread");
});

it("may carry a file, which then cannot be removed, and still refuses an edit", async () => {
  const { id, answer } = await atWork();
  const file = JSON.parse((await ada.http("POST", `/api/upload?conversation=${id}&name=notes.txt`, "the gate code is 4711")).body) as { id: string };
  await ada.call("conversations.send", { id, text: "see this", attachments: [file.id] });
  await expect(ada.call("attachments.remove", { conversationId: id, id: file.id })).rejects.toMatchObject({ code: "conflict" });
  await expect(ada.call("conversations.send", { id, text: "edited", parentId: null })).rejects.toMatchObject({ code: "conflict" });
  await answer();
  await ada.settled(id);
  expect(has(server.model.requests.at(-1) as FakeRequest, "4711")).toBe(true);
});

it("works for an agent and for a job, whose summary is then of the later reply", async () => {
  const agent = await atWork("agent");
  await ada.call("conversations.send", { id: agent.id, text: "use blue" });
  await agent.answer();
  expect(kinds(await ada.settled(agent.id)).slice(-2)).toEqual(["user use blue", "model stop"]);

  server.model.script = (request) => (has(request, "and a test") ? { text: "With a test." } : has(request, "The user answered") ? { text: "Done." } : asks);
  const { id: workspaceId } = await ada.call("workspaces.create", { name: "w", kind: "scratch" });
  const job = await ada.call("jobs.create", { prompt: "build it", workspaceId, mode: "ask" });
  await expect.poll(async () => (await open(job.conversationId)).pending.length).toBe(1);
  await ada.call("conversations.send", { id: job.conversationId, text: "and a test" });
  const [request] = (await open(job.conversationId)).pending;
  await ada.call("conversations.answer", { id: job.conversationId, requestId: request?.id as string, answer: { kind: "question", text: "this" } });
  await expect.poll(async () => (await ada.call("jobs.list", {})).find((each) => each.id === job.id), { timeout: 10_000 }).toMatchObject({ state: "finished", summary: "With a test." });
});

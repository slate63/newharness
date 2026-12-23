import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, afterEach, beforeAll, beforeEach, expect, it, vi } from "vitest";
import { Database, DatabaseError } from "../../../packages/core/src/storage/database.ts";
import type { TestClient } from "../../fixtures/client.ts";
import type { FakeRequest } from "../../fixtures/fake-model.ts";
import { startTestServer, type TestServer } from "../../fixtures/server.ts";

let server: TestServer;
let ada: TestClient;
beforeAll(async () => {
  server = await startTestServer();
  ada = await server.administrator();
  const { body } = await ada.http("POST", "/api/skill?name=SKILL.md", "---\nname: fruit-words\ndescription: Writes fruit words for fruit lists.\n---\nSay the word quince.");
  await ada.confirmed("skills.install", { stagingId: (JSON.parse(body) as { stagingId: string }).stagingId });
}, 60_000);
afterAll(() => server.stop());
beforeEach(() => { server.model.script = () => ({ text: "Hello." }); });
afterEach(() => { vi.restoreAllMocks(); });

const asks = { calls: [{ name: "ask_user", args: { question: "Which?" } }] };
const has = (request: FakeRequest | undefined, text: string) => JSON.stringify(request?.messages).includes(text);
const open = (id: string) => ada.call("conversations.open", { id });
type View = Awaited<ReturnType<typeof open>>;
const kinds = (view: View) => view.events.flatMap((event) => (event.kind === "user" ? [`user ${event.body.text}`] : event.kind === "assistant" ? [`model ${event.body.finish}`] : event.kind === "tool" ? ["tool"] : []));
const space = () => server.core.services.spaces.get(server.core.services.accounts.users()[0]?.id as string);
const say = (id: string, text: string) => ada.call("conversations.send", { id, text });
const asked = (id: string) => expect.poll(async () => (await open(id)).pending.length).toBe(1);
const answer = async (id: string) => { const [request] = (await open(id)).pending; await ada.call("conversations.answer", { id, requestId: request?.id as string, answer: { kind: "question", text: "this" } }); };
const workspace = async () => (await ada.call("workspaces.create", { name: "w", kind: "scratch" })).id;
const job = async (id: string) => (await ada.call("jobs.list", {})).find((each) => each.id === id);
async function chatAtWork() {
  server.model.script = (request) => (has(request, "The user answered") ? { text: "Done." } : asks);
  const { id } = await ada.call("conversations.create", { kind: "chat" });
  await say(id, "start");
  await asked(id);
  return id;
}
/** Holds whatever asks for the window next, which every step does before the model is called. */
function hold(): { reached: () => boolean; release: () => void } {
  const { connections } = server.core.services;
  const real = connections.learnContextSize.bind(connections);
  let reached = false;
  let release = (): void => undefined;
  const gate = new Promise<void>((done) => { release = done; });
  vi.spyOn(connections, "learnContextSize").mockImplementation(async (...args) => { reached = true; await gate; return real(...args); });
  return { reached: () => reached, release };
}

it("survives a database that is away when the work ends, and is read when a job goes on by itself", async () => {
  server.model.script = (request) => (has(request, "and a test") ? { text: "With a test." } : has(request, "The user answered") ? { text: "Done." } : asks);
  const made = await ada.call("jobs.create", { prompt: "build it", workspaceId: await workspace(), mode: "ask" });
  await asked(made.conversationId);
  await say(made.conversationId, "and a test");
  const real = Database.prototype.run;
  let away = true;
  vi.spyOn(Database.prototype, "run").mockImplementation(function (this: Database, sql, ...values) {
    if (away && /INSERT INTO events/.test(sql)) throw new DatabaseError("The connection to the database was lost.", "unreachable");
    return real.call(this, sql, ...values);
  });
  await answer(made.conversationId);
  await expect.poll(() => server.core.services.engine.isRunning(made.conversationId)).toBe(false);
  expect((await open(made.conversationId)).queued?.map((message) => message.text)).toEqual(["and a test"]);
  away = false;
  await expect.poll(() => job(made.id), { timeout: 25_000 }).toMatchObject({ state: "finished", summary: "With a test." });
  const view = await open(made.conversationId);
  expect(kinds(view).filter((line) => line === "user and a test")).toHaveLength(1);
  expect(view.queued).toBeUndefined();
}, 40_000);

it("in a chat goes with the next message after such a failure, in the order they were written", async () => {
  const id = await chatAtWork();
  await say(id, "older");
  const real = Database.prototype.run;
  let away = true;
  vi.spyOn(Database.prototype, "run").mockImplementation(function (this: Database, sql, ...values) {
    if (away && /INSERT INTO events/.test(sql)) throw new DatabaseError("The connection to the database was lost.", "unreachable");
    return real.call(this, sql, ...values);
  });
  await answer(id);
  await expect.poll(() => server.core.services.engine.isRunning(id)).toBe(false);
  away = false;
  server.model.script = () => ({ text: "Both." });
  await say(id, "newer");
  expect(kinds(await ada.settled(id)).slice(-3)).toEqual(["user older", "user newer", "model stop"]);
});

it("takes the skill it started along when it is taken back", async () => {
  const id = await chatAtWork();
  const first = await say(id, "/fruit-words now");
  const second = await say(id, "/fruit-words again");
  const skills = async () => (await open(id)).conversation.skills.map((skill) => skill.name);
  await ada.call("conversations.unsend", { id, eventId: first.eventId });
  expect(await skills()).toEqual(["fruit-words"]);
  await ada.call("conversations.unsend", { id, eventId: second.eventId });
  expect(await skills()).toEqual([]);
  // The other way round as well.
  const third = await say(id, "/fruit-words now");
  const fourth = await say(id, "/fruit-words again");
  await ada.call("conversations.unsend", { id, eventId: fourth.eventId });
  expect(await skills()).toEqual(["fruit-words"]);
  await ada.call("conversations.unsend", { id, eventId: third.eventId });
  expect(await skills()).toEqual([]);
  await expect(say(id, `/fruit-words ${"long ".repeat(40_000)}`)).rejects.toMatchObject({ code: "invalid" });
  expect(await skills()).toEqual([]);
  // One that was read stays, whatever is taken back afterwards.
  await say(id, "/fruit-words now");
  server.model.script = (request) => (has(request, "quince") ? asks : { text: "Done." });
  await answer(id);
  await asked(id);
  const last = await say(id, "/fruit-words more");
  await ada.call("conversations.unsend", { id, eventId: last.eventId });
  expect(await skills()).toEqual(["fruit-words"]);
  await ada.call("conversations.stop", { id });
});

it("waits for the next message when the one before it was refused before anything was recorded", async () => {
  const { id } = await ada.call("conversations.create", { kind: "chat" });
  const { connections } = server.core.services;
  let fail = (): void => undefined;
  const spy = vi.spyOn(connections, "learnContextSize").mockImplementation(() => new Promise((_, reject) => { fail = () => reject(new Error("away")); }));
  const first = say(id, "FIRST").catch((error: unknown) => error);
  await expect.poll(() => spy.mock.calls.length).toBeGreaterThan(0);
  await say(id, "SECOND");
  fail();
  expect(await first).toBeInstanceOf(Error);
  spy.mockRestore();
  const view = await open(id);
  expect(kinds(view)).toEqual([]);
  expect(view.queued?.map((message) => message.text)).toEqual(["SECOND"]);
  await say(id, "THIRD");
  expect(kinds(await ada.settled(id))).toEqual(["user SECOND", "user THIRD", "model stop"]);
  expect(has(server.model.requests.at(-1), "SECOND")).toBe(true);
});

it("does not set a job going again that is being paused", async () => {
  const held = hold();
  const made = await ada.call("jobs.create", { prompt: "build it", workspaceId: await workspace(), mode: "ask" });
  await expect.poll(held.reached).toBe(true);
  const paused = ada.call("jobs.pause", { id: made.id });
  await expect(say(made.conversationId, "/fruit-words quick")).rejects.toMatchObject({ code: "conflict", message: expect.stringContaining("being stopped") });
  held.release();
  await paused;
  expect(await job(made.id)).toMatchObject({ state: "paused" });
  expect((await open(made.conversationId)).conversation).toMatchObject({ activity: "idle", skills: [] });
});

it("leaves a job paused, not finished, when it is stopped before the message was answered", async () => {
  server.model.script = (request) => (has(request, "one more") ? { text: "One more done." } : { text: "word ".repeat(40), delayMs: 20 });
  const made = await ada.call("jobs.create", { prompt: "build it", workspaceId: await workspace(), mode: "ask" });
  await expect.poll(async () => (await open(made.conversationId)).partial?.text.length ?? 0).toBeGreaterThan(0);
  await say(made.conversationId, "one more");
  const held = hold();
  await expect.poll(async () => kinds(await open(made.conversationId)).includes("model stop"), { timeout: 5000 }).toBe(true);
  await expect.poll(held.reached).toBe(true);
  const stopped = ada.call("conversations.stop", { id: made.conversationId });
  held.release();
  await stopped;
  await expect.poll(() => job(made.id)).toMatchObject({ state: "paused" });
  await ada.call("jobs.resume", { id: made.id });
  await expect.poll(() => job(made.id), { timeout: 5000 }).toMatchObject({ state: "finished", summary: "One more done." });
});

it("takes both of two messages that arrive while a stop is under way", async () => {
  const id = await chatAtWork();
  const held = hold();
  await answer(id);
  await expect.poll(held.reached).toBe(true);
  const stopped = ada.call("conversations.stop", { id });
  const both = [say(id, "one"), say(id, "two")];
  await new Promise((done) => { setTimeout(done, 50); });
  held.release();
  await stopped;
  await Promise.all(both);
  const lines = kinds(await ada.settled(id));
  expect(lines.filter((line) => line === "user one" || line === "user two")).toEqual(["user one", "user two"]);
  expect(lines.at(-1)).toBe("model stop");
});

it("keeps every message that is being answered word for word when room is made", async () => {
  let steps = 0;
  server.model.script = (request) => {
    if (has(request, "about to be shortened")) return { text: "SUMMARY" };
    if (has(request, "SUMMARY")) return { text: "Done." };
    return steps++ === 0 ? asks : { calls: [{ name: "find", args: { query: "x" } }] };
  };
  const { id } = await ada.call("conversations.create", { kind: "chat" });
  await say(id, "BUILD THE SIGN");
  await asked(id);
  await say(id, `USE BLUE ${"padding ".repeat(200)}`);
  // Full enough to be compacted as soon as the message is read.
  const { engine } = server.core.services;
  const real = engine.contextUse.bind(engine);
  let due = true;
  vi.spyOn(engine, "contextUse").mockImplementation((...args) => {
    const use = real(...args);
    const read = due && space().storeFor(id).path(id).some((event) => event.kind === "user" && event.body.text.startsWith("USE BLUE"));
    if (space().storeFor(id).path(id).some((event) => event.kind === "prefix" && event.body.reason === "compaction")) due = false;
    return read && due ? { ...use, due: true, used: use.window } : use;
  });
  await answer(id);
  await ada.settled(id);
  const last = server.model.requests.at(-1);
  expect(has(last, "SUMMARY")).toBe(true);
  for (const part of ["BUILD THE SIGN", "USE BLUE", "Work on it has already begun"]) expect(has(last, part)).toBe(true);
});

it("does not take the agent's own change of branch for somebody else's, and marks a message that is answered later", async () => {
  const workspaceId = await workspace();
  const { workspaceManager, engine } = server.core.services;
  const git = join(workspaceManager.folder(space(), workspaceId), ".git");
  mkdirSync(git, { recursive: true });
  writeFileSync(join(git, "HEAD"), "ref: refs/heads/main\n");
  const { id } = await ada.call("conversations.create", { kind: "agent", workspaceId });
  let turn = 0;
  // Without a sandbox `run` fails, and with one it is refused here: either way a round that may have moved git.
  const allowed = async (conversation: string) => {
    await asked(conversation);
    const [request] = (await open(conversation)).pending;
    if (request?.kind !== "permission") return;
    await ada.call("conversations.answer", { id: conversation, requestId: request.id, answer: { kind: "permission", allow: false } });
    await expect.poll(async () => (await open(conversation)).pending[0]?.kind).toBe("question");
  };
  server.model.script = () => (turn++ === 0 ? { calls: [{ name: "run", args: { command: "git checkout fix" } }, { name: "ask_user", args: { question: "Which?" } }] } : { text: "Done." });
  await say(id, "start");
  await allowed(id);
  await say(id, "use blue");
  writeFileSync(join(git, "HEAD"), "ref: refs/heads/fix\n");
  await answer(id);
  const view = await ada.settled(id);
  expect(kinds(view)).toContain("user use blue");
  expect(view.events.some((event) => event.kind === "notice" && event.body.label === "branch")).toBe(false);

  turn = 0;
  await say(id, "again");
  await allowed(id);
  const { eventId } = await say(id, "kept");
  await ada.call("conversations.stop", { id });
  const marked = (event = eventId) => space().storeFor(id).db.get("SELECT 1 AS one FROM stands WHERE event_id = ?", event) !== undefined;
  expect(marked()).toBe(false);
  await ada.call("conversations.regenerate", { id, eventId });
  await ada.settled(id);
  expect(marked()).toBe(true);
  // Also when another message comes first.
  turn = 0;
  await say(id, "once more");
  await allowed(id);
  const kept = await say(id, "kept too");
  await ada.call("conversations.stop", { id });
  await ada.say(id, "next");
  expect(marked(kept.eventId)).toBe(true);
  expect(engine.isRunning(id)).toBe(false);
});

it("puts what was added to a job after the job's own task, also when its start failed", async () => {
  const { connections } = server.core.services;
  let fail = (): void => undefined;
  const spy = vi.spyOn(connections, "learnContextSize").mockImplementation(() => new Promise((_, reject) => { fail = () => reject(new Error("away")); }));
  const made = await ada.call("jobs.create", { prompt: "THE TASK", workspaceId: await workspace(), mode: "ask" });
  await expect.poll(() => spy.mock.calls.length).toBeGreaterThan(0);
  await say(made.conversationId, "ADDITION");
  fail();
  await expect.poll(async () => (await job(made.id))?.state).toBe("failed");
  spy.mockRestore();
  await ada.call("jobs.resume", { id: made.id });
  await expect.poll(async () => (await job(made.id))?.state).toBe("finished");
  expect(kinds(await open(made.conversationId)).slice(0, 2)).toEqual(["user THE TASK", "user ADDITION"]);
});

it("is forgotten with an incognito chat that is closed", async () => {
  const { connections, engine } = server.core.services;
  const { id } = await ada.call("conversations.create", { kind: "chat", incognito: true });
  await open(id);
  const file = JSON.parse((await ada.http("POST", `/api/upload?conversation=${id}&name=notes.txt`, "x")).body) as { id: string };
  let fail = (): void => undefined;
  const spy = vi.spyOn(connections, "learnContextSize").mockImplementation(() => new Promise((_, reject) => { fail = () => reject(new Error("away")); }));
  const first = say(id, "FIRST").catch(() => undefined);
  await expect.poll(() => spy.mock.calls.length).toBeGreaterThan(0);
  await ada.call("conversations.send", { id, text: "SECOND", attachments: [file.id] });
  fail();
  await first;
  spy.mockRestore();
  expect(engine.queuedFiles(space(), id)).toEqual([file.id]);
  await ada.call("conversations.close", { id });
  expect(engine.queuedFiles(space(), id)).toEqual([]);
});

it("keeps a skill that another waiting message starts too when the first is refused", async () => {
  const { connections } = server.core.services;
  const { id } = await ada.call("conversations.create", { kind: "chat" });
  let fail = (): void => undefined;
  const spy = vi.spyOn(connections, "learnContextSize").mockImplementation(() => new Promise((_, reject) => { fail = () => reject(new Error("away")); }));
  const first = say(id, "/fruit-words FIRST").catch(() => undefined);
  await expect.poll(() => spy.mock.calls.length).toBeGreaterThan(0);
  const second = await say(id, "/fruit-words SECOND");
  fail();
  await first;
  spy.mockRestore();
  expect((await open(id)).conversation.skills.map((skill) => skill.name)).toEqual(["fruit-words"]);
  await ada.call("conversations.unsend", { id, eventId: second.eventId });
  expect((await open(id)).conversation.skills).toEqual([]);
});

import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { closedNotice } from "../../../packages/core/src/conversation/skill-texts.ts";
import { TestClient } from "../../fixtures/client.ts";
import type { FakeRequest } from "../../fixtures/fake-model.ts";
import { startTestServer, type TestServer } from "../../fixtures/server.ts";

let server: TestServer;
let ada: TestClient;
beforeAll(async () => { server = await startTestServer(); ada = await server.administrator(); });
afterAll(async () => { ada.close(); await server.stop(); });
const isSummary = (request: FakeRequest) => JSON.stringify(request.messages.at(-1)).includes("about to be shortened");
const newest = () => server.model.requests.at(-1)?.messages ?? [];
const workspace = async () => (await ada.call("workspaces.create", { name: "W", kind: "scratch" })).id;
const agent = async () => (await ada.call("conversations.create", { kind: "agent", workspaceId: await workspace() })).id;
const arrived = async (before: number) => { await expect.poll(() => server.model.requests.length, { timeout: 10_000 }).toBeGreaterThan(before); };

describe("a summary that is being written", () => {
  it("does not take the server down when its owner's account is disabled", async () => {
    const lost: unknown[] = [];
    const note = (error: unknown) => { lost.push(error); };
    process.on("unhandledRejection", note);
    try {
      const { id: bobId } = await ada.confirmed("users.create", { username: "bob", password: ada.password, role: "member" });
      const bob = new TestClient(server.port);
      await bob.signIn("signin", { username: "bob", password: bob.password });
      await bob.connect();
      server.model.script = () => ({ text: "Hello." });
      const { id } = await bob.call("conversations.create", { kind: "chat" });
      await bob.say(id, "hi");
      server.model.script = () => ({ text: "word ".repeat(50), delayMs: 20 });
      const before = server.model.requests.length;
      const compacting = bob.call("conversations.compact", { id }).catch(() => undefined);
      await arrived(before);
      await ada.confirmed("users.update", { id: bobId, disabled: true });
      await compacting;
      await expect.poll(() => server.core.services.engine.isRunning(id)).toBe(false);
      await new Promise((done) => setTimeout(done, 50));
      expect(lost).toEqual([]);
      bob.close();
    } finally { process.off("unhandledRejection", note); }
  });
});

describe("a change of the permission mode while the agent works", () => {
  const told = 'The permission mode is now "accept-edits".';
  const question = async (id: string) => {
    let pending: string | undefined;
    await expect.poll(async () => (pending = (await ada.call("conversations.open", { id })).pending[0]?.id)).toBeDefined();
    return pending as string;
  };
  const asks = (request: FakeRequest) => (request.messages.some((message) => message.role === "tool") ? { text: "Done." } : { calls: [{ name: "ask_user", args: { question: "Which?" } }] });

  it("is told to the model after the result of the open call, never before it", async () => {
    server.model.script = asks;
    const id = await agent();
    await ada.call("conversations.send", { id, text: "go" });
    const requestId = await question(id);
    await ada.call("conversations.update", { id, mode: "accept-edits" });
    await ada.call("conversations.answer", { id, requestId, answer: { kind: "question", text: "Any" } });
    await ada.settled(id);
    expect(newest().map((message) => message.role)).toEqual(["system", "user", "assistant", "tool", "user"]);
    expect(newest().at(-1)?.content).toContain(told);
  });
  it("is told to the model of a job too", async () => {
    server.model.script = asks;
    const job = await ada.call("jobs.create", { prompt: "go", workspaceId: await workspace(), mode: "ask" });
    const requestId = await question(job.conversationId);
    await ada.call("jobs.setMode", { id: job.id, mode: "accept-edits" });
    await ada.call("conversations.answer", { id: job.conversationId, requestId, answer: { kind: "question", text: "Any" } });
    await ada.settled(job.conversationId);
    expect(newest().map((message) => message.role)).toEqual(["system", "user", "assistant", "tool", "user"]);
    expect(newest().at(-1)?.content).toContain(told);
  });
  it("reaches the model when it comes while a summary is written", async () => {
    server.model.script = () => ({ text: "Fine." });
    const id = await agent();
    await ada.say(id, "go");
    server.model.script = (request) => (isSummary(request) ? { text: "Goal: go on.", delayMs: 60 } : { text: "Fine." });
    const before = server.model.requests.length;
    const compacting = ada.call("conversations.compact", { id });
    await arrived(before);
    await ada.call("conversations.update", { id, mode: "accept-edits" });
    await compacting;
    await ada.say(id, "go on");
    expect(JSON.stringify(newest()).split(JSON.stringify(told).slice(1, -1))).toHaveLength(2);
  });
});

describe("a paused job", () => {
  const paused = async () => {
    server.model.script = () => ({ text: "word ".repeat(50), delayMs: 20 });
    const before = server.model.requests.length;
    const job = await ada.call("jobs.create", { prompt: "count the pelicans", workspaceId: await workspace(), mode: "ask" });
    await arrived(before);
    await ada.call("jobs.pause", { id: job.id });
    return job;
  };
  const resumed = async (id: string) => {
    server.model.script = () => ({ text: "All done." });
    const before = server.model.requests.length;
    await ada.call("jobs.resume", { id });
    await expect.poll(async () => { const job = (await ada.call("jobs.list", {})).find((entry) => entry.id === id); return [job?.state, job?.problem, job?.summary]; }).toEqual(["finished", "", "All done."]);
    expect(server.model.requests.length).toBe(before + 1);
    return JSON.stringify(newest());
  };
  it("goes on after its permission mode was changed, and the model is told", async () => {
    const { id } = await paused();
    await ada.call("jobs.setMode", { id, mode: "plan" });
    await ada.call("jobs.setMode", { id, mode: "accept-edits" });
    const sent = await resumed(id);
    expect(sent).toContain("count the pelicans");
    expect(sent.indexOf("Plan mode is on")).toBeGreaterThan(0);
    expect(sent.indexOf("accept-edits")).toBeGreaterThan(sent.indexOf("Plan mode is on"));
  });
  it("goes on after its conversation was compacted", async () => {
    const { id, conversationId } = await paused();
    server.model.script = () => ({ text: "Goal: count the pelicans." });
    await ada.call("conversations.compact", { id: conversationId });
    await ada.call("jobs.setMode", { id, mode: "accept-edits" });
    const sent = await resumed(id);
    expect(sent).toContain("Goal: count the pelicans.");
    expect(sent).toContain("accept-edits");
    expect(sent).not.toContain("word word");
  });
  it("goes on after a skill was closed, and the model is told", async () => {
    const { id, conversationId } = await paused();
    const { engine, spaces, accounts } = server.core.services;
    engine.append(spaces.get(accounts.users().find((user) => user.username === "ada")?.id as string), conversationId, "notice", closedNotice("tidy"));
    expect(await resumed(id)).toContain("dismissed the skill");
  });
  it("keeps its history whole when it is resumed while a summary is written", async () => {
    const { id, conversationId } = await paused();
    await ada.call("jobs.setMode", { id, mode: "accept-edits" });
    server.model.script = () => ({ text: "Goal: count the pelicans.", delayMs: 60 });
    const before = server.model.requests.length;
    const compacting = ada.call("conversations.compact", { id: conversationId });
    await arrived(before);
    await ada.call("jobs.resume", { id });
    await compacting;
    await expect.poll(async () => (await ada.call("jobs.list", {})).find((entry) => entry.id === id)?.problem).toMatch(/still working/);
    const { events, head } = await ada.call("conversations.open", { id: conversationId });
    const newestEvent = events.find((event) => event.id === head);
    expect(newestEvent?.kind).toBe("prefix");
    expect(await resumed(id)).toContain("Goal: count the pelicans.");
  });
});

it("a plan that could not be approved leaves the conversation in plan mode", async () => {
  server.model.script = () => ({ text: "word ".repeat(50), delayMs: 20 });
  const { id } = await ada.call("conversations.create", { kind: "agent", workspaceId: await workspace(), mode: "plan" });
  await ada.call("conversations.send", { id, text: "go" });
  await expect(ada.call("conversations.approvePlan", { id, mode: "accept-edits" })).rejects.toThrow(/still working/);
  expect((await ada.call("conversations.open", { id })).conversation.mode).toBe("plan");
  await ada.call("conversations.stop", { id });
});

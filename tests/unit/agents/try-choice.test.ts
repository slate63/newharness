import { readdirSync } from "node:fs";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { TestClient } from "../../fixtures/client.ts";
import type { FakeReply, FakeRequest } from "../../fixtures/fake-model.ts";
import { leavingOn } from "../../fixtures/leaving.ts";
import { startTestServer, type TestServer } from "../../fixtures/server.ts";

vi.setConfig({ testTimeout: 60_000 });

const cleanup: (() => unknown)[] = [];
let server: TestServer;
let ada: TestClient;
let bob: TestClient;
let h: Awaited<ReturnType<typeof leavingOn>>;
beforeAll(async () => {
  server = await startTestServer();
  ada = await server.administrator();
  h = await leavingOn(server, ada, cleanup);
  const { code } = await ada.confirmed("users.invite", { role: "member" });
  bob = new TestClient(server.port);
  await bob.signIn("invitation", { code, username: "bob", password: bob.password });
  await bob.connect();
}, 60_000);
afterAll(async () => { for (const stop of cleanup.splice(0)) await stop(); await server.stop(); });
beforeEach(async () => {
  for (const { id } of await ada.call("helpers.list", {})) await ada.call("helpers.delete", { id });
  server.model.requests.length = 0;
  server.model.script = () => ({ text: "Done." });
});

const file = (name: string, description = `Does ${name}`) => `---\nname: ${name}\ndescription: ${description}\n---\nYou are ${name}.\n`;
const hands = (...helpers: string[]): FakeReply => ({ calls: [{ name: "delegate", args: { tasks: helpers.map((helper, index) => ({ id: `part-${index}`, helper, task: "do it" })) } }] });
const answers = (reply: FakeReply) => { server.model.script = () => reply; };
const names = (request: FakeRequest | undefined) => request?.tools?.map((tool) => tool.function.name);
/** All that the person has: rows of their tables that a conversation makes, and files. */
const everything = () => ({
  rows: ["conversations", "events", "prefixes"].map((table) => Number(h.space.db.get(`SELECT count(*) AS n FROM ${table}`)?.n)),
  incognito: h.space.incognitoConversations().length,
  files: readdirSync(h.space.folder, { recursive: true }).map(String).toSorted(),
});

describe("asking which helper would be chosen", () => {
  it("names the one that the model hands on to, starts nothing, and leaves no conversation and no file", async () => {
    await ada.call("helpers.save", { text: file("release-notes") });
    const before = everything();
    const told: string[] = [];
    const toUser = vi.spyOn(h.services.bus, "toUser").mockImplementation((_user, event) => { told.push(event.type); });
    answers(hands("release-notes"));
    try { expect(await ada.call("helpers.tryChoice", { text: "Write the notes for version 2" })).toEqual({ helper: "release-notes", said: "" }); } finally { toUser.mockRestore(); }
    expect(server.model.requests).toHaveLength(1);
    expect(everything()).toEqual(before);
    expect(told.filter((type) => type.startsWith("conversation"))).toEqual([]);
  });

  it("gives the words of a model that answers itself", async () => {
    answers({ text: "Paris." });
    expect(await ada.call("helpers.tryChoice", { text: "What is the capital of France?" })).toEqual({ helper: null, said: "Paris." });
    // It would look at a file first, and that is not done.
    answers({ text: "Let me look.", calls: [{ name: "read", args: { path: "README.md" } }] });
    expect(await ada.call("helpers.tryChoice", { text: "What does the readme say?" })).toEqual({ helper: null, said: "Let me look." });
    expect(server.model.requests).toHaveLength(2);
  });

  it("sends what new agent work would send, to the byte", async () => {
    await ada.call("helpers.save", { text: file("release-notes", "Writes release notes from the commits since a tag") });
    await ada.call("settings.update", { instructions: "Say heron." });
    const id = await h.agent();
    const { workspaceId } = h.space.conversation(id);
    const text = "Please write release notes from the commits";
    await ada.say(id, text);
    await ada.call("helpers.tryChoice", { text, workspaceId });
    const [real, tried] = server.model.requests.filter((request) => names(request)?.includes("delegate"));
    expect(names(tried)).toContain("delegate");
    expect(tried?.tools).toEqual(real?.tools);
    expect(tried?.messages).toEqual(real?.messages);
    expect(String(tried?.messages[0]?.content)).toContain("- release-notes: Writes release notes");
    await ada.call("settings.update", { instructions: "" });
  });

  it("has the web when the person begins new work with it", async () => {
    await ada.confirmed("web.saveSettings", { provider: "wikipedia" });
    await ada.call("settings.update", { web: { inNewChats: true, askBeforeResearch: true } });
    const text = "What is new in gardening?";
    await ada.say(await h.agent(), text);
    await ada.call("helpers.tryChoice", { text });
    const [real, tried] = server.model.requests.map(({ tools }) => tools?.find((tool) => tool.function.name === "find"));
    expect(JSON.stringify(tried)).toContain('"web"');
    expect(tried).toEqual(real);
    await ada.call("settings.update", { web: { inNewChats: false, askBeforeResearch: true } });
    await ada.confirmed("web.saveSettings", { provider: "none" });
  });

  it("names a helper of the project there only", async () => {
    const { id: projectId } = await ada.call("projects.create", { name: "Shed", instructions: "" });
    await ada.call("helpers.save", { projectId, text: file("paint") });
    answers(hands("paint"));
    expect(await ada.call("helpers.tryChoice", { text: "Paint the shed", projectId })).toMatchObject({ helper: "paint" });
    // Nobody has that name here, so nothing would start.
    expect(await ada.call("helpers.tryChoice", { text: "Paint the shed" })).toMatchObject({ helper: null });
  });

  it("names one of the five, and the person's own before them when there are several", async () => {
    await ada.call("helpers.save", { text: file("release-notes") });
    answers(hands("scout"));
    expect(await ada.call("helpers.tryChoice", { text: "Look around" })).toMatchObject({ helper: "scout" });
    answers(hands("scout", "release-notes"));
    expect(await ada.call("helpers.tryChoice", { text: "Look around, then write" })).toMatchObject({ helper: "release-notes" });
    answers({ calls: [{ name: "delegate", args: { task: "Repair it" } }] });
    expect(await ada.call("helpers.tryChoice", { text: "Repair it" })).toMatchObject({ helper: "builder" });
    answers(hands("constructor"));
    expect(await ada.call("helpers.tryChoice", { text: "Build it" })).toMatchObject({ helper: null });
  });

  it("is refused with another person's project or workspace, before a model is asked", async () => {
    const { id: projectId } = await ada.call("projects.create", { name: "Mine", instructions: "" });
    const { id: workspaceId } = await ada.call("workspaces.create", { name: "Mine", kind: "scratch" });
    await expect(bob.call("helpers.tryChoice", { text: "Look around", projectId })).rejects.toMatchObject({ code: "not-found" });
    await expect(bob.call("helpers.tryChoice", { text: "Look around", workspaceId })).rejects.toMatchObject({ code: "not-found" });
    expect(server.model.requests).toEqual([]);
  });

  it("says in words why there is no answer", async () => {
    answers({ error: { status: 500, message: "out of memory" } });
    await expect(ada.call("helpers.tryChoice", { text: "Look around" })).rejects.toMatchObject({ code: "unavailable", message: expect.stringContaining("out of memory") });
    answers({ text: "Fine." });
    expect(await ada.call("helpers.tryChoice", { text: "Look around" })).toEqual({ helper: null, said: "Fine." });
  });
});

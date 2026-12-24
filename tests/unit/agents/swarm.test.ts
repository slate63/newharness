import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import { swarmNotice } from "../../../packages/core/src/conversation/goal.ts";
import { defineTool, type ToolOutput } from "../../../packages/core/src/tools/tool.ts";
import type { ConversationEvent, PermissionMode } from "../../../packages/protocol/src/index.ts";
import type { TestClient } from "../../fixtures/client.ts";
import type { FakeReply } from "../../fixtures/fake-model.ts";
import { createHarness } from "../../fixtures/harness.ts";
import { startTestServer, type TestServer } from "../../fixtures/server.ts";

/** What the real tool returns when every helper did its task, when one failed, and when it refuses the list. */
const allDone: ToolOutput = { text: "The report.", summary: "1 of 1 helpers done", detail: { reports: [{ id: "look", state: "done" }] } };
const oneFailed: ToolOutput = { ok: false, text: "The reports.", summary: "1 of 2 helpers done: b failed", detail: { reports: [{ id: "a", state: "done" }, { id: "b", state: "failed" }] } };
const refusedList: ToolOutput = { ok: false, text: "a needs b, b needs a", summary: "the list of tasks was refused" };
/** What the stand-in for `delegate` returns. */
let outcome = allDone;
/** The real tool as the model sees it, without any helpers. */
vi.mock(import("../../../packages/core/src/tools/delegate.ts"), async (original) => {
  const real = await original();
  return {
    ...real,
    delegateTool: (...args: Parameters<typeof real.delegateTool>) => ({ ...real.delegateTool(...args), run: async () => outcome }),
  };
});

const agentOnly = "Helpers are for agent work outside plan mode.";
let server: TestServer;
let ada: TestClient;
let workspaceId: string;
beforeAll(async () => {
  server = await startTestServer();
  ada = await server.administrator();
  workspaceId = (await ada.call("workspaces.create", { name: "w", kind: "scratch" })).id;
  writeFileSync(join(server.core.services.workspaceManager.folder(space(), workspaceId), "pages.txt"), "one, two and three\n");
}, 60_000);
afterAll(async () => { ada.close(); await server.stop(); }, 30_000);
beforeEach(() => { outcome = allDone; server.model.requests.length = 0; plays(); });

const space = () => server.core.services.spaces.get(server.core.services.accounts.users()[0]?.id as string);
const agent = async (mode: PermissionMode = "accept-edits", extra: object = {}) => (await ada.call("conversations.create", { kind: "agent", workspaceId, mode, effort: "low", ...extra })).id;
const says = (text: string): FakeReply => ({ text });
const handsOn: FakeReply = { calls: [{ name: "delegate", args: { tasks: [{ id: "look", helper: "scout", task: "Look around." }] } }] };
/** Replies in order. One that is a function does something first, while the request is under way. */
function plays(...replies: (FakeReply | (() => FakeReply))[]): void {
  server.model.script = (_request, index) => {
    const reply = replies[index] ?? says("Nothing more to say.");
    return typeof reply === "function" ? reply() : reply;
  };
}
/** The replies, the results and what the app said about the swarm and the goal, in order. */
const course = (events: readonly ConversationEvent[]) => events.flatMap((event) => {
  if (event.kind === "assistant") return ["reply"];
  if (event.kind === "tool") return [`${event.body.name} ${event.body.ok ? "worked" : "failed"}`];
  return event.kind === "notice" && /^(swarm|goal)/.test(event.body.label) ? [event.body.label] : [];
});
const lastSent = (index: number) => JSON.stringify(server.model.requests[index]?.messages.at(-1)?.content);
const lastReply = (events: readonly ConversationEvent[]) => events.findLast((event) => event.kind === "assistant")?.body;

describe("/swarm", () => {
  it("the message carries the notice and how many work at once", async () => {
    plays(handsOn, says("Joined."));
    const { events } = await ada.say(await agent(), "/swarm look around");
    expect(lastSent(0)).toContain("/swarm look around");
    expect(lastSent(0)).toContain("The user wants helpers to do this side by side");
    expect(events.find((event) => event.kind === "user")?.body).toMatchObject({ text: "/swarm look around", swarm: { atOnce: 1 } });
  });

  it("reading first is allowed, and delegate ends what is owed", async () => {
    plays({ calls: [{ name: "read", args: { path: "pages.txt" } }] }, handsOn, says("Joined."));
    const { events } = await ada.say(await agent(), "/swarm check every page");
    expect(course(events)).toEqual(["swarm", "reply", "read worked", "reply", "delegate worked", "reply"]);
    expect(lastReply(events)).toMatchObject({ finish: "stop", text: "Joined." });
  });

  it("sends the model back once when it ends without helpers", async () => {
    plays(says("Done myself."), says("It cannot be split."));
    const { events } = await ada.say(await agent(), "/swarm look around");
    expect(course(events)).toEqual(["swarm", "reply", "swarm:again", "reply"]);
    expect(server.model.requests).toHaveLength(2);
    expect(lastSent(1)).toContain("You have not handed this to helpers.");
    expect(lastReply(events)).toMatchObject({ finish: "stop", text: "It cannot be split." });
  });

  it("a refused delegate call does not count", async () => {
    outcome = refusedList;
    plays(handsOn, says("I did it myself."), says("It cannot be split."));
    const { events } = await ada.say(await agent(), "/swarm look around");
    expect(course(events)).toEqual(["swarm", "reply", "delegate failed", "reply", "swarm:again", "reply"]);
    expect(server.model.requests).toHaveLength(3);
  });

  it("helpers that ran count, also when one failed", async () => {
    outcome = oneFailed;
    plays(handsOn, says("One part is missing."));
    const { events } = await ada.say(await agent(), "/swarm look around");
    expect(course(events)).toEqual(["swarm", "reply", "delegate failed", "reply"]);
    expect(server.model.requests).toHaveLength(2);
    expect(lastReply(events)).toMatchObject({ finish: "stop", text: "One part is missing." });
  });

  it("does not send a model back that writes its commands as plain text", async () => {
    const tool = (name: string) => defineTool({ name, description: "", kinds: ["agent"], parameters: z.object({}), run: async () => ({ text: "", summary: "" }) });
    const h = await createHarness(() => says("Done myself."), { tools: () => [tool("delegate"), tool("run")] });
    h.connections.updateModel("ada", h.ref, { tools: false });
    const { id } = h.create({ kind: "agent" });
    await (await h.engine.send(h.ada, id, { text: "/swarm look around", attachments: [] }, { notices: [swarmNotice] })).finished;
    const path = h.ada.conversations.path(id);
    expect(path.find((event) => event.kind === "prefix")?.body).toMatchObject({ protocol: "shell" });
    expect(course(path)).toEqual(["swarm", "reply"]);
    expect(h.model.requests).toHaveLength(1);
  });

  it("is refused in a chat and in plan mode, and without a task", async () => {
    const chat = (await ada.call("conversations.create", { kind: "chat" })).id;
    // Agent work with a helper itself cannot start another one.
    const helper = await agent("accept-edits", { helper: { text: "---\nname: gardener\ndescription: Prunes.\n---\nPrune." } });
    const work = await agent();
    for (const id of [chat, helper, await agent("plan")]) {
      await expect(ada.call("conversations.send", { id, text: "/swarm look around" })).rejects.toThrow(agentOnly);
      expect((await ada.call("conversations.open", { id })).events).toEqual([]);
    }
    await expect(ada.call("conversations.send", { id: work, text: "/swarm " })).rejects.toThrow("Say what the helpers are to do.");
    expect((await ada.call("conversations.open", { id: work })).events).toEqual([]);
    expect(server.model.requests).toEqual([]);
  });

  it("does not send the model back once plan mode is on", async () => {
    const id = await agent();
    plays(() => { space().storeFor(id).update(id, { mode: "plan" }); return says("This is the plan."); });
    const { events } = await ada.say(id, "/swarm look around");
    expect(course(events)).toEqual(["swarm", "reply"]);
    expect(server.model.requests).toHaveLength(1);
  });

  it("a goal is checked after the swarm's run", async () => {
    const id = await agent();
    plays(() => { server.core.services.engine.setGoal(space(), id, "every page is checked"); return says("Done myself."); }, handsOn, says("Joined."), says("Goal reached."));
    const { events, conversation } = await ada.say(id, "/swarm check every page");
    expect(course(events)).toEqual(["swarm", "reply", "goal", "swarm:again", "reply", "delegate worked", "reply", "goal:check", "reply"]);
    expect(conversation.goal).toBeNull();
  });

  // The last one, because the skill stays.
  it("a skill named swarm goes first", async () => {
    const library = server.core.services.skills.library(space());
    const { stagingId } = library.stageFiles({ "swarm/SKILL.md": new TextEncoder().encode("---\nname: swarm\ndescription: Keeps bees.\n---\nCount the bees in $ARGUMENTS.") }, "swarm");
    library.install(stagingId, null);
    const { events } = await ada.say(await agent(), "/swarm the garden");
    const body = events.find((event) => event.kind === "user")?.body;
    expect(body).toMatchObject({ text: "/swarm the garden", skill: "swarm" });
    expect(body).not.toHaveProperty("swarm");
    expect(lastSent(0)).toContain("Count the bees in the garden.");
    expect(course(events)).toEqual(["reply"]);
  });
});

import { expect, it } from "vitest";
import { startsOf } from "../../../packages/core/src/starts/starts.ts";
import { Job, type StartDraft } from "../../../packages/protocol/src/index.ts";
import { start as startServer } from "../../fixtures/assistant.ts";
import type { Script } from "../../fixtures/fake-model.ts";

const chatTools = ["activate_skill", "ask_user", "call_tool", "find", "note", "panel", "read", "run"];

async function setUp(script: Script = () => ({ text: "Rain." })) {
  const all = await startServer({ script });
  all.server.model.script = script;
  const { services } = all.server.core;
  const space = services.spaces.get(services.accounts.users()[0]?.id as string);
  const { jobs } = services;
  const workspace = await all.ada.call("workspaces.create", { name: "W", kind: "scratch" });
  const listed = async (archived = false) => (await all.ada.call("conversations.list", archived ? { archived } : {})).map((each) => each.id);
  return {
    ...all, services, space, jobs, workspace, listed,
    chat: (prompt = "What is new?", limits?: { turns: number }) => jobs.create(space, { kind: "chat", prompt, workspaceId: null, projectId: null, mode: "ask", limits }),
    agent: () => jobs.create(space, { kind: "agent", prompt: "Look", workspaceId: workspace.id, mode: "ask" }),
    until: (id: string, state: Job["state"]) => expect.poll(() => jobs.get(space, id).state, { timeout: 10_000 }).toBe(state),
  };
}

it("a chat job runs with the tools of a chat and finishes with its answer as summary", async () => {
  const t = await setUp();
  const { id, conversationId } = t.chat();
  await t.until(id, "finished");
  // Where this computer has no place for commands, `run` is not offered.
  const offered = t.space.conversation(conversationId) && t.services.workspaces.for(t.space, t.space.conversation(conversationId)).commands.engine !== "none";
  expect(t.server.model.requests[0]?.tools?.map((tool) => tool.function.name).sort()).toEqual(chatTools.filter((name) => offered || name !== "run"));
  const [sent] = await t.ada.call("jobs.list", {});
  expect(sent).toMatchObject({ kind: "chat", summary: "Rain.", state: "finished" });
  // A page from before there were such jobs can still read it.
  expect(Job.omit({ kind: true }).parse(sent)).toMatchObject({ workspaceId: conversationId, conversationId });
});

it("a job stored without a kind is agent work", async () => {
  const t = await setUp();
  const { id, conversationId } = t.agent();
  await t.until(id, "finished");
  expect(JSON.parse(String(t.space.db.get("SELECT body FROM jobs")?.body))).not.toHaveProperty("kind");
  expect(t.jobs.get(t.space, id)).toMatchObject({ workspaceId: t.workspace.id });
  expect(await t.listed()).not.toContain(conversationId);
});

it("a kind that does not go with its workspace is refused, and nothing is made", async () => {
  const t = await setUp();
  const rest = { prompt: "x", mode: "ask" } as const;
  expect(() => t.jobs.create(t.space, { ...rest, kind: "agent", workspaceId: null })).toThrow("Agent work needs a workspace");
  expect(() => t.jobs.create(t.space, { ...rest, kind: "chat", workspaceId: t.workspace.id })).toThrow("a chat has none");
  expect(t.space.conversations.all()).toEqual([]);
});

it("a chat job stops at its own number of steps", async () => {
  const t = await setUp(() => ({ calls: [{ name: "find", args: { kind: "tools", query: "x" } }] }));
  const { id, conversationId } = t.chat("Look for ever", { turns: 3 });
  await expect.poll(() => t.jobs.get(t.space, id).endedAt ?? t.jobs.get(t.space, id).problem, { timeout: 10_000 }).toBeTruthy();
  expect(t.space.conversations.path(conversationId).filter((event) => event.kind === "assistant" && event.body.toolCalls.length)).toHaveLength(3);
});

it("a chat of a job stands in the list from the beginning, can be pinned there, and is gone from it once archived", async () => {
  const t = await setUp(() => ({ calls: [{ name: "ask_user", args: { question: "Blue or red?" } }] }));
  const { id, conversationId } = t.chat();
  const { conversationId: agent } = t.agent();
  await t.until(id, "waiting_answer");
  expect(await t.listed()).toEqual([conversationId]);
  await t.ada.call("conversations.update", { id: conversationId, pinned: true });
  expect((await t.ada.call("conversations.list", {}))[0]).toMatchObject({ id: conversationId, pinned: true });
  await t.ada.call("conversations.update", { id: conversationId, archived: true });
  expect(await t.listed()).toEqual([]);
  expect(await t.listed(true)).toEqual([conversationId]);
  expect(await t.listed(true)).not.toContain(agent);
});

it("a page hears of a chat job's conversation before it runs, and when either is deleted", async () => {
  const t = await setUp(() => ({ calls: [{ name: "ask_user", args: { question: "Blue or red?" } }] }));
  t.services.jobs.leave(t.space.id);
  const { id, conversationId } = t.chat();
  await expect.poll(() => t.ada.events.some((event) => event.type === "conversation.changed" && event.conversation.id === conversationId)).toBe(true);
  t.services.jobs.leave(t.space.id)();
  t.jobs.tick();
  await t.until(id, "waiting_answer");
  await t.ada.call("conversations.delete", { id: conversationId });
  expect(t.jobs.list(t.space)).toEqual([]);
  await expect.poll(() => t.ada.events.some((event) => event.type === "job.deleted" && event.id === id)).toBe(true);
  const other = t.chat();
  await t.until(other.id, "waiting_answer");
  await t.ada.call("jobs.cancel", { id: other.id });
  await t.ada.call("jobs.delete", { id: other.id });
  await expect.poll(() => t.ada.events.some((event) => event.type === "conversation.deleted" && event.id === other.conversationId)).toBe(true);
});

it("the eleventh chat of a start archives the first, but not one that is pinned, that the person wrote in, or that still goes", async () => {
  const t = await setUp((request) => (JSON.stringify(request.messages).includes("Stay") ? { calls: [{ name: "ask_user", args: { question: "Blue or red?" } }] } : { text: "Rain." }));
  const starts = startsOf(t.services);
  const draft = (prompt: string): StartDraft => ({
    name: "News", enabled: true, when: { kind: "repeat", cron: "0 7 * * *", timeZone: "UTC" }, does: { kind: "chat", projectId: null, web: false }, prompt, model: null,
    ifStillGoing: "skip", withLast: false, tellMe: "always", whenAsked: "wait", tools: [],
  });
  const { id } = starts.save(t.space, { start: draft("What is new?") });
  const run = async (state: Job["state"] = "finished") => {
    const { conversationId, jobId } = starts.runNow(t.space, id);
    await t.until(jobId as string, state);
    return conversationId as string;
  };
  const isArchived = (each: string) => t.space.conversation(each).archived;
  const [first, pinned, written] = [await run(), await run(), await run()];
  starts.save(t.space, { id, start: draft("Stay") });
  const waiting = await run("waiting_answer");
  starts.save(t.space, { id, start: draft("What is new?") });
  await t.ada.call("conversations.update", { id: pinned, pinned: true });
  await t.ada.call("conversations.send", { id: written, text: "And tomorrow?" });
  await t.ada.settled(written);
  // A chat of no start does not count.
  await t.until(t.chat().id, "finished");
  const later: string[] = [];
  for (let count = 0; count < 6; count++) later.push(await run());
  expect(isArchived(first)).toBe(false);
  later.push(await run());
  expect(isArchived(first)).toBe(true);
  await expect.poll(() => t.ada.events.some((event) => event.type === "conversation.changed" && event.conversation.id === first && event.conversation.archived)).toBe(true);
  for (let count = 0; count < 4; count++) later.push(await run());
  expect([pinned, written, waiting].map(isArchived)).toEqual([false, false, false]);
  expect(later.map(isArchived)).toEqual([true, ...Array<boolean>(10).fill(false)]);
});

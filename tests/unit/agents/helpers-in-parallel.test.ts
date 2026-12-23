import { existsSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { FakeReply, FakeRequest } from "../../fixtures/fake-model.ts";
import { TestClient } from "../../fixtures/client.ts";
import { startTestServer, type TestServer } from "../../fixtures/server.ts";

vi.setConfig({ testTimeout: 90_000 });
const running: TestServer[] = [];
afterEach(async () => { await Promise.all(running.splice(0).map((server) => server.stop())); });
const start = async (options?: Parameters<typeof startTestServer>[0]) => { const server = await startTestServer(options); running.push(server); return server; };

const opening = (request: FakeRequest) => JSON.stringify(request.messages.find((message) => message.role === "user")?.content ?? "");
const write = (path: string): FakeReply => ({ calls: [{ name: "write", args: { path, content: "x\n" } }] });
/** The conversation hands on `tasks`; each helper is known by the [name] in its task and plays its turns. */
const play = (tasks: object[], turns: Record<string, (turn: number) => FakeReply>) => (request: FakeRequest): FakeReply => {
  const turn = request.messages.filter((message) => message.role === "assistant").length;
  const name = /\[([a-z]+)\]/.exec(opening(request))?.[1];
  if (name) return turns[name]?.(turn) ?? { text: `${name} report` };
  return turn === 0 ? { calls: [{ name: "delegate", args: { tasks } }] } : { text: "All handed on." };
};
const t = (id: string, over: object = {}) => ({ id, helper: "builder", task: `[${id}]`, files: [`${id}.txt`], ...over });
const slowly = (): FakeReply => ({ text: "word ".repeat(2000), delayMs: 20 });
const agentOf = async (client: TestClient, mode: "ask" | "accept-edits" = "accept-edits") => {
  const workspace = await client.call("workspaces.create", { name: "Work", kind: "scratch" });
  return { workspace, id: (await client.call("conversations.create", { kind: "agent", workspaceId: workspace.id, mode, effort: "off" })).id };
};
const spaceOf = (server: TestServer, name = "ada") => server.core.services.spaces.get(server.core.services.accounts.users().find((user) => user.username === name)?.id as string);
const children = (server: TestServer) => spaceOf(server).conversations.all().filter((entry) => entry.parentId);

describe("helpers on the whole server", () => {
  it("two people hand on work at once; each sees how their own helpers are doing, and nothing is left", async () => {
    const server = await start({ script: play([t("a"), t("b", { needs: ["a"] })], { a: (turn) => (turn ? { text: "a report" } : write("a.txt")) }) });
    const ada = await server.administrator();
    const { code } = await ada.confirmed("users.invite", { role: "member" });
    const bob = new TestClient(server.port);
    await bob.signIn("invitation", { code, username: "bob", password: bob.password });
    await bob.connect();
    const [mine, his] = [await agentOf(ada), await agentOf(bob)];
    const views = await Promise.all([ada.say(mine.id, "go"), bob.say(his.id, "go")]);
    for (const [client, view, workspace] of [[ada, views[0], mine.workspace], [bob, views[1], his.workspace]] as const) {
      expect(view?.events.find((event) => event.kind === "tool")?.body).toMatchObject({ ok: true, summary: "2 of 2 helpers done" });
      expect(view?.helpers).toBeUndefined();
      expect((await client.call("workspaces.files", { id: workspace.id, path: "" })).map((entry) => entry.name)).toEqual(["a.txt"]);
      expect(await client.call("conversations.list", {})).toHaveLength(1);
      const work = client.events.filter((event) => event.type === "conversation.work");
      expect(work.some((event) => event.helpers?.tasks[0]?.state === "running")).toBe(true);
      expect(work.at(-1)?.helpers).toBeUndefined();
      const own = client === ada ? mine.id : his.id;
      expect(client.events.every((event) => event.type !== "conversation.work" || event.id === own)).toBe(true);
    }
    expect(children(server)).toEqual([]);
  });

  it("pausing a job stops its helpers, and resuming it shows the model what was done and what was not", async () => {
    const server = await start({ script: play([t("a"), t("b", { needs: ["a"] })], { b: slowly }) });
    const ada = await server.administrator();
    const { workspace } = await agentOf(ada);
    const job = await ada.call("jobs.create", { prompt: "go", workspaceId: workspace.id, mode: "accept-edits" });
    await expect.poll(() => server.model.requests.some((request) => opening(request).includes("[b]")), { timeout: 30_000 }).toBe(true);
    expect(children(server)).toHaveLength(1);
    const [child] = children(server);
    await ada.call("jobs.setMode", { id: job.id, mode: "ask" });
    expect(children(server)[0]?.mode).toBe("ask");
    await ada.call("jobs.pause", { id: job.id });
    expect(children(server)).toEqual([]);
    expect(server.core.services.engine.isRunning(child?.id as string)).toBe(false);
    expect(existsSync(join(spaceOf(server).folder, "conversations", child?.id as string))).toBe(false);
    await ada.call("jobs.resume", { id: job.id });
    await expect.poll(async () => (await ada.call("jobs.list", {}))[0]?.state, { timeout: 30_000 }).toBe("finished");
    // The mode changed while the helpers were at work, and that comes after their result.
    const [result, mode] = server.model.requests.at(-1)?.messages.slice(-2) ?? [];
    expect(result?.role).toBe("tool");
    expect(JSON.stringify(result)).toMatch(/a report.*state=\\"stopped\\"/);
    expect(mode?.content).toContain('The permission mode is now "ask".');
  });

  it("a job's own turn limit covers its helpers, and its log names every permission they asked for", async () => {
    const server = await start({ script: play([t("a"), t("b")], { a: () => write("a.txt"), b: () => write("b.txt") }) });
    const ada = await server.administrator();
    const { workspace } = await agentOf(ada);
    const job = await ada.call("jobs.create", { prompt: "go", workspaceId: workspace.id, mode: "ask", limits: { turns: 3 } });
    const view = () => ada.call("conversations.open", { id: job.conversationId });
    await expect.poll(async () => (await view()).pending.length, { timeout: 30_000 }).toBe(2);
    const { pending, helpers } = await view();
    expect(helpers?.tasks.map((task) => task.state)).toEqual(["asking", "asking"]);
    expect(pending.map((request) => request.helper)).toEqual([{ id: "a", kind: "builder" }, { id: "b", kind: "builder" }]);
    const log = (await ada.call("jobs.follow", { id: job.id, afterSeq: -1 })).filter((event) => event.kind === "approval");
    expect(log.map((event) => (event.body as { requestId: string }).requestId)).toEqual(pending.map((request) => request.id));
    for (const request of pending) await ada.call("conversations.answer", { id: job.conversationId, requestId: request.id, answer: { kind: "permission", allow: true } });
    await expect.poll(async () => (await ada.call("jobs.list", {}))[0]?.state, { timeout: 30_000 }).toBe("paused");
    expect(server.model.requests).toHaveLength(3);
    expect((await ada.call("jobs.list", {}))[0]?.problem).toContain("Paused after 3 steps");
  });

  it("a browser that opens the conversation in the middle sees the same at once, and the work of a helper only while it looks", async () => {
    const server = await start({ script: play([t("a"), t("b", { needs: ["a"] }), t("c", { needs: ["b"] })], { a: (turn) => (turn ? { text: "a report" } : write("a.txt")), b: slowly }) });
    const ada = await server.administrator();
    const { id } = await agentOf(ada);
    await ada.call("conversations.send", { id, text: "go" });
    await expect.poll(async () => (await ada.call("conversations.open", { id })).helpers?.tasks[1]?.now?.what, { timeout: 30_000 }).toBe("writing");

    const second = new TestClient(server.port);
    await second.signIn("signin", { username: "ada", password: second.password });
    await second.connect();
    const { helpers, events } = await second.call("conversations.open", { id });
    expect(helpers?.tasks.map((task) => [task.id, task.state])).toEqual([["a", "done"], ["b", "running"], ["c", "waiting"]]);
    expect(helpers?.tasks[0]).toMatchObject({ said: "a report" });
    expect(helpers?.tasks[1]?.ms).toBeGreaterThan(0);
    expect(helpers?.tasks[1]?.startedMs).toBeGreaterThanOrEqual(helpers?.tasks[0]?.ms as number);
    const callId = helpers?.callId as string;
    expect(events.some((event) => event.kind === "assistant" && event.body.toolCalls[0]?.id === callId)).toBe(true);

    const works = (client: TestClient) => client.events.filter((event) => event.type === "conversation.helper-work").length;
    // One that has ended can be looked at too, while the others go on.
    expect(await second.call("conversations.openHelper", { id, callId, taskId: "a" })).toMatchObject({ steps: [{ tool: "write", about: "a.txt", state: "done" }], report: { text: "a report", cut: false } });
    expect((await second.call("conversations.openHelper", { id, callId, taskId: "b" })).text).toMatch(/^word /);
    await expect.poll(() => works(second), { timeout: 10_000 }).toBeGreaterThan(2);
    expect(works(ada)).toBe(0);
    await second.call("conversations.closeHelper", { id, callId, taskId: "b" });
    const seen = works(second);
    await new Promise((resolve) => { setTimeout(resolve, 1000); });
    expect(works(second)).toBe(seen);

    // The second browser stops the one helper; the conversation goes on without it.
    await second.call("conversations.stopHelper", { id, callId, taskId: "b" });
    const view = await ada.settled(id);
    expect(view.helpers).toBeUndefined();
    expect(view.events.find((event) => event.kind === "tool")?.body).toMatchObject({ ok: false, summary: "1 of 3 helpers done: b stopped, c skipped" });
    expect(view.events.at(-1)).toMatchObject({ kind: "assistant", body: { text: "All handed on.", finish: "stop" } });
    await expect(ada.call("conversations.openHelper", { id, callId, taskId: "b" })).rejects.toMatchObject({ code: "not-found" });
    await expect(ada.call("conversations.stopHelper", { id, callId, taskId: "b" })).rejects.toMatchObject({ code: "not-found" });
    expect(children(server)).toEqual([]);
  });

  it("a restart in the middle leaves an honest result and no helper behind", async () => {
    const server = await start({ script: play([t("a"), t("b", { needs: ["a"] })], { b: slowly }) });
    const ada = await server.administrator();
    const { id } = await agentOf(ada);
    await ada.call("conversations.send", { id, text: "go" });
    await expect.poll(() => server.model.requests.some((request) => opening(request).includes("[b]")), { timeout: 30_000 }).toBe(true);
    // What a crash leaves: the helper's conversation, and a call without a result.
    const space = spaceOf(server);
    const { id: _id, ...left } = children(server)[0] as ReturnType<typeof children>[number];
    const other = await agentOf(ada);
    space.conversations.append(other.id, "user", { text: "go", attachments: [] });
    space.conversations.append(other.id, "assistant", { text: "", reasoning: "", toolCalls: [{ id: "c1", name: "delegate", arguments: "{}" }], model: "m", finish: "tools" });
    space.createConversation({ kind: "agent", pinned: false, incognito: false, projectId: null, workspaceId: left.workspaceId, model: left.model, window: "agent", effort: "off", mode: "ask", instructions: "", title: "Subtask", parentId: other.id });
    running.splice(running.indexOf(server), 1);
    await server.stop();

    const again = await start({ dir: server.dir, model: server.model, modelPort: server.modelPort });
    const client = new TestClient(again.port);
    await client.signIn("signin", { username: "ada", password: client.password });
    await client.connect();
    expect(children(again)).toEqual([]);
    const resultOf = async (conversation: string) => { const view = await client.call("conversations.open", { id: conversation }); expect(view.conversation.activity).toBe("idle"); expect(view.helpers).toBeUndefined(); return view.events.find((event) => event.kind === "tool")?.body; };
    expect(await resultOf(id)).toMatchObject({ ok: false, summary: "1 of 2 helpers done: b stopped" });
    expect(await resultOf(other.id)).toMatchObject({ callId: "c1", ok: false, text: expect.stringContaining("may have been done in part") });
  });
});

import { existsSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import type { FakeReply, FakeRequest } from "../../fixtures/fake-model.ts";
import type { StoredConversation } from "../../../packages/core/src/conversation/store.ts";
import { mayUse } from "../../../packages/core/src/helpers/kinds.ts";
import { type OneTask, provideRunOne, type RunOne, runOneOf, runOneWith } from "../../../packages/core/src/helpers/run-one.ts";
import type { Place } from "../../../packages/core/src/helpers/schedule.ts";
import { DatabaseError } from "../../../packages/core/src/storage/database.ts";
import { delegateTool } from "../../../packages/core/src/tools/delegate.ts";
import { writeTool } from "../../../packages/core/src/tools/files.ts";
import { readTool } from "../../../packages/core/src/tools/read.ts";
import type { Tool, ToolContext } from "../../../packages/core/src/tools/tool.ts";
import { Engines } from "../../../packages/core/src/workspace/engines/engines.ts";
import { Workspaces } from "../../../packages/core/src/workspace/registry.ts";
import { createHarness } from "../../fixtures/harness.ts";

vi.setConfig({ testTimeout: 60_000 });

const outputCap = 1000;
const opening = (request: FakeRequest) => String(request.messages.find((message) => message.role === "user")?.content ?? "");
const turnOf = (request: FakeRequest) => request.messages.filter((message) => message.role === "assistant").length;

/** An agent's conversation, and the way to run one helper for it without the delegate tool. */
async function setup(script: (request: FakeRequest) => FakeReply) {
  const workspaces = new Workspaces(new Engines());
  let tools: Tool[] = [];
  const h = await createHarness(script, { tools: (_space, conversation) => tools.filter((tool) => mayUse(conversation, tool.name)) });
  workspaces.agentFolder = (space) => { const folder = join(h.dir, "work", space.id); mkdirSync(folder, { recursive: true }); return folder; };
  h.connectFiles(workspaces);
  tools = [readTool(h.spaces, workspaces), writeTool(h.spaces, workspaces), delegateTool(h.spaces, workspaces, () => h.engine)];
  /** Every helper's conversation as it was made. */
  const made: StoredConversation[] = [];
  h.ada.createConversation = ((create) => (input: Parameters<typeof create>[0]) => { const conversation = create(input); if (input.parentId) made.push(conversation); return conversation; })(h.ada.createConversation.bind(h.ada));
  const parent = h.create({ kind: "agent", workspaceId: "w", window: "agent", mode: "accept-edits" });
  const stop = new AbortController();
  const context: Pick<ToolContext, "conversation" | "signal" | "outputCap" | "ask"> = { conversation: parent, signal: stop.signal, outputCap, ask: async () => ({ kind: "permission", allow: true }) };
  const place: Place = { signal: stop.signal, away: (wait) => wait() };
  const run = (task: Partial<OneTask>, by: RunOne = runOneWith(h.spaces, workspaces, () => h.engine)) => by(h.ada, context, { kind: "builder", text: "do it", files: null, id: "one", reports: false, ...task }, place);
  /** Nothing of the helper is left. */
  const gone = () => {
    expect(made).toHaveLength(1);
    for (const { id } of made) {
      expect(h.ada.conversations.has(id)).toBe(false);
      expect(h.engine.isRunning(id)).toBe(false);
      expect(workspaces.opened(id)).toBeUndefined();
      expect(existsSync(h.ada.conversationFolder(id))).toBe(false);
    }
  };
  return { ...h, workspaces, parent, stop, made, run, gone };
}

describe("one helper's run", () => {
  it("takes the model and effort of the work that asked", async () => {
    const h = await setup(() => ({ text: "Done." }));
    expect(await h.run({})).toEqual({ state: "done", text: "Done.", turns: 1 });
    expect(h.model.requests.map((request) => request.model)).toEqual(["fake-model"]);
    expect(h.made[0]).toMatchObject({ parentId: h.parent.id, model: h.ref, effort: "off", helper: { kind: "builder", files: null, taskId: "one", reports: false } });
    h.gone();
  });
  it("asks another model when the helper is given one, with the effort it is given", async () => {
    const h = await setup(() => ({ text: "Done." }));
    const other = { ...h.ref, model: "fake-embed" };
    h.connections.updateModel("ada", other, { tools: true, reasoning: true });
    expect(await h.run({ model: other, effort: "high" })).toMatchObject({ state: "done" });
    expect(h.model.requests.map((request) => request.model)).toEqual(["fake-embed"]);
    expect(h.made[0]).toMatchObject({ model: other, effort: "high" });
    expect(h.ada.conversation(h.parent.id)).toMatchObject({ model: h.ref, effort: "off" });
  });
  it("lets the text save something where only the helper reads it", async () => {
    const h = await setup((request) => (turnOf(request) === 0 ? { calls: [{ name: "read", args: { path: /at (\S+)/.exec(opening(request))?.[1] } }] } : { text: "Read it." }));
    const outcome = await h.run({ text: async (child, save) => { expect(child.id).toBe(h.made[0]?.id); return `Look at ${await save("notes", "the whole story")}`; } });
    expect(outcome).toEqual({ state: "done", text: "Read it.", turns: 2 });
    expect(JSON.stringify(h.model.requests[1]?.messages)).toContain("the whole story");
    h.gone();
  });
  it("counts only the steps of the model, not a call that was started for it", async () => {
    const h = await setup(() => ({ text: "Done." }));
    const send = h.engine.send.bind(h.engine);
    h.engine.send = (space, id, body, options) => send(space, id, { ...body, start: { tool: "delegate", arguments: "{}" } }, options);
    expect(await h.run({})).toEqual({ state: "done", text: "Done.", turns: 1 });
  });
  it("cuts a long report of another helper and names a path that the helper who got it can read", async () => {
    const long = `${Array.from({ length: 4000 }, (_, index) => `line ${index} of the report`).join("\n")}\nthe very end`;
    const h = await setup((request) => {
      const first = opening(request);
      if (first.startsWith("[a]")) return { text: long };
      if (first.startsWith("[b]")) return turnOf(request) === 0 ? { calls: [{ name: "read", args: { path: /path (\/spill\/\S+a\.txt)/.exec(first)?.[1], start: 3999 } }] } : { text: "Read it." };
      return turnOf(request) === 0 ? { calls: [{ name: "delegate", args: { tasks: [{ id: "a", helper: "scout", task: "[a]" }, { id: "b", helper: "scout", task: "[b]", needs: ["a"] }] } }] } : { text: "Over." };
    });
    await h.say(h.parent.id, "go");
    const [before, after] = h.model.requests.filter((request) => opening(request).startsWith("[b]"));
    expect(opening(before as FakeRequest)).toContain("line 0 of the report");
    expect(opening(before as FakeRequest)).not.toContain("line 2000 of the report");
    expect(JSON.stringify(after?.messages.at(-1))).toContain("the very end");
  });
});

describe("the end of one helper's run", () => {
  it("leaves nothing behind when the model fails", async () => {
    const h = await setup(() => ({ error: { status: 400, message: "no such thing" } }));
    expect(await h.run({})).toMatchObject({ state: "failed", text: expect.stringContaining("no such thing") });
    h.gone();
  });
  it("leaves nothing behind when its text cannot be made", async () => {
    const h = await setup(() => ({ text: "Done." }));
    expect(await h.run({ text: async (_child, save) => { await save("part", "x"); throw new Error("no room"); } })).toEqual({ state: "failed", text: "The helper could not work: no room", turns: 0 });
    expect(h.model.requests).toEqual([]);
    h.gone();
  });
  it("passes on a fault of the database, and still leaves nothing behind", async () => {
    const h = await setup(() => ({ text: "Done." }));
    const fault = new DatabaseError("The database is gone.", "gone");
    await expect(h.run({ text: async () => { throw fault; } })).rejects.toBe(fault);
    h.gone();
  });
  it("ends when it is stopped and says that its part may be half done", async () => {
    const h = await setup(() => ({ text: "word ".repeat(20_000), delayMs: 20 }));
    const running = h.run({});
    await expect.poll(() => h.model.requests.length, { timeout: 30_000 }).toBe(1);
    h.stop.abort();
    expect(await running).toMatchObject({ state: "stopped", text: expect.stringMatching(/^Stopped before it finished, so its part may be half done\./) });
    h.gone();
  });
  it("does not start in plan mode", async () => {
    const h = await setup(() => ({ text: "Done." }));
    h.ada.conversations.update(h.parent.id, { mode: "plan" });
    expect(await h.run({})).toEqual({ state: "skipped", text: "Not started, because plan mode was switched on.", turns: 0 });
    expect(h.made).toEqual([]);
  });
});

describe("running a helper from elsewhere in the core", () => {
  it("finds the one that belongs to the same server", async () => {
    const [one, two] = [await setup(() => ({ text: "One." })), await setup(() => ({ text: "Two." }))];
    expect(await two.run({}, runOneOf({ spaces: two.spaces }))).toMatchObject({ text: "Two." });
    expect(await one.run({}, runOneOf({ spaces: one.spaces }))).toMatchObject({ text: "One." });
  });
  it("says so when there is none", async () => {
    const { spaces } = await createHarness();
    expect(() => runOneOf({ spaces })).toThrow("no way to run a helper");
    const mine: RunOne = async () => ({ state: "done", text: "", turns: 0 });
    provideRunOne({ spaces }, mine);
    expect(runOneOf({ spaces })).toBe(mine);
  });
});

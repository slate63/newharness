import { describe, expect, it } from "vitest";
import { z } from "zod";
import { nextStep } from "../../../packages/core/src/conversation/render.ts";
import type { EventOf } from "../../../packages/core/src/conversation/store.ts";
import { priority } from "../../../packages/core/src/models/queue.ts";
import { defineTool, type Tool, type ToolContext } from "../../../packages/core/src/tools/tool.ts";
import { UserSpaces } from "../../../packages/core/src/users/space.ts";
import { createHarness } from "../../fixtures/harness.ts";

type Harness = Awaited<ReturnType<typeof createHarness>>;
type Start = NonNullable<EventOf<"user">["body"]["start"]>;

/** Stands in for the real tool of that name, and notes what it was asked and by whom. */
function delegate() {
  const made: { task: string; startedBy: ToolContext["startedBy"] }[] = [];
  const tool = defineTool({
    name: "delegate", description: "Hands work on.", kinds: ["agent"], parameters: z.object({ task: z.string() }),
    run: async ({ task }, { startedBy }) => { made.push({ task, startedBy }); return { text: `report on ${task}`, summary: "done" }; },
  });
  return { made, tool };
}
const starting = (task: unknown): Start => ({ tool: "delegate", arguments: JSON.stringify({ task }) });
const message = (text: string, start?: Start): EventOf<"user">["body"] => ({ text, attachments: [], ...(start ? { start } : {}) });
const say = async (h: Harness, id: string, body: EventOf<"user">["body"]) => { const { event, finished } = await h.engine.send(h.ada, id, body); await finished; return event; };
const path = (h: Harness, id: string) => h.ada.conversations.path(id);
const started = (h: Harness, id: string) => path(h, id).flatMap((event) => (event.kind === "assistant" && event.body.startedBy ? [event] : []));
const results = (h: Harness, id: string) => path(h, id).flatMap((event) => (event.kind === "tool" ? [event.body] : []));

describe("a call that the person starts", () => {
  it("is made before the model is asked, whose first request already holds the result", async () => {
    const { made, tool } = delegate();
    const h = await createHarness(() => ({ text: "Here it is." }), { tools: () => [tool] });
    const { id } = h.create({ kind: "agent" });
    await say(h, id, message("/helper one", starting("one")));
    expect(made).toEqual([{ task: "one", startedBy: "person" }]);
    expect(h.model.requests).toHaveLength(1);
    const sent = h.model.requests[0]?.messages ?? [];
    expect(sent.slice(-3)).toEqual([
      { role: "user", content: expect.stringContaining("/helper one") },
      { role: "assistant", content: "", tool_calls: [{ id: expect.stringMatching(/^[0-9a-z]{9}$/), type: "function", function: { name: "delegate", arguments: '{"task":"one"}' } }] },
      { role: "tool", tool_call_id: expect.any(String), content: "report on one" },
    ]);
    expect(started(h, id)).toMatchObject([{ body: { startedBy: "person", text: "", finish: "tools", toolCalls: [{ name: "delegate" }] } }]);
    expect(h.reply(id)?.body).toMatchObject({ text: "Here it is.", finish: "stop" });
    expect(h.reply(id)?.body.startedBy).toBeUndefined();
    // The next message starts nothing.
    await say(h, id, message("thanks"));
    expect(made).toHaveLength(1);
  });

  it("is told apart from the same call made by the model", async () => {
    const { made, tool } = delegate();
    const h = await createHarness((_r, i) => (i === 0 ? { calls: [{ name: "delegate", args: { task: "two", startedBy: "person" } }] } : { text: "ok" }), { tools: () => [tool] });
    const { id } = h.create({ kind: "agent" });
    await say(h, id, message("go", starting("one")));
    expect(made).toEqual([{ task: "one", startedBy: "person" }, { task: "two", startedBy: undefined }]);
  });

  it("is made once when the server restarts between the message and the call", async () => {
    const { made, tool } = delegate();
    const h = await createHarness(() => ({ text: "ok" }), { tools: () => [tool] });
    const { id } = h.create({ kind: "agent" });
    await say(h, id, message("hello"));
    h.engine.append(h.ada, id, "user", message("go", starting("one")));
    // The same tables opened anew stand in for the restarted server.
    const reopened = new UserSpaces(h.dir, h.tables).get("ada");
    expect(h.engine.needsWork(reopened, id)).toBe(true);
    await h.engine.resume(reopened, id, priority.interactive);
    expect(made).toHaveLength(1);
    expect(h.engine.needsWork(reopened, id)).toBe(false);
    await h.engine.resume(reopened, id, priority.interactive);
    expect(made).toHaveLength(1);
  });

  it("is not made again when the server stopped while it was under way", async () => {
    const { made, tool } = delegate();
    const h = await createHarness(() => ({ text: "ok" }), { tools: () => [tool] });
    const { id } = h.create({ kind: "agent" });
    await say(h, id, message("hello"));
    h.engine.append(h.ada, id, "user", message("go", starting("one")));
    h.engine.append(h.ada, id, "assistant", { text: "", reasoning: "", model: "fake-model", finish: "tools", startedBy: "person", toolCalls: [{ id: "abc123def", name: "delegate", arguments: '{"task":"one"}' }] });
    await say(h, id, message("and now?"));
    expect(made).toHaveLength(0);
    expect(results(h, id)).toMatchObject([{ callId: "abc123def", ok: false }]);
    expect(h.reply(id)?.body.text).toBe("ok");
  });

  it("is made again by Answer again, also with another model", async () => {
    const { made, tool } = delegate();
    const h = await createHarness(() => ({ text: "ok" }), { tools: () => [tool] });
    const { id } = h.create({ kind: "agent" });
    const event = await say(h, id, message("go", starting("one")));
    const calls = [started(h, id)[0]?.body.toolCalls[0]?.id];
    for (const model of [undefined, h.ref]) {
      await h.engine.regenerate(h.ada, id, event.id, model);
      await expect.poll(() => h.engine.isRunning(id)).toBe(false);
      expect(started(h, id)).toHaveLength(1);
      expect(results(h, id)).toMatchObject([{ ok: true, text: "report on one" }]);
      calls.push(started(h, id)[0]?.body.toolCalls[0]?.id);
    }
    expect(made).toHaveLength(3);
    // What each saved goes by its id, so no branch may write over another's.
    expect(new Set(calls).size).toBe(3);
  });

  it("gives the reason as the result when today's definitions refuse it, and the model answers", async () => {
    const { made, tool } = delegate();
    const h = await createHarness(() => ({ text: "That did not work." }), { tools: () => [tool] });
    const { id } = h.create({ kind: "agent" });
    await say(h, id, message("go", { tool: "delegate", arguments: "{}" }));
    await say(h, id, message("go", { tool: "activate_skill", arguments: '{"name":"x"}' }));
    expect(made).toEqual([]);
    expect(results(h, id)).toMatchObject([{ ok: false, text: expect.stringMatching(/Invalid arguments for delegate.*task/) }, { ok: false, text: expect.stringContaining("activate_skill") }]);
    expect(JSON.stringify(h.model.requests[0]?.messages.at(-1))).toContain("Invalid arguments for delegate");
    expect(h.reply(id)?.body).toMatchObject({ text: "That did not work.", finish: "stop" });
  });

  it("does not take a refused call for a mistake of the model", async () => {
    const run = defineTool({ name: "run", description: "", kinds: ["agent"], parameters: z.object({ command: z.string() }), run: async () => ({ text: "", summary: "" }) });
    const h = await createHarness(() => ({ text: "ok" }), { tools: () => [delegate().tool, run] });
    const { id } = h.create({ kind: "agent" });
    for (let i = 0; i < 4; i++) await say(h, id, message("go", { tool: "delegate", arguments: "{}" }));
    expect(path(h, id).filter((event) => event.kind === "prefix")).toHaveLength(1);
  });

  it("goes by the definitions of today, also in a conversation that began with others", async () => {
    const { made, tool } = delegate();
    const old = defineTool({ name: "delegate", description: "", kinds: ["agent"], parameters: z.object({ helper: z.enum(["scout"]) }), run: async () => ({ text: "", summary: "" }) });
    let tools: Tool[] = [old];
    const h = await createHarness(() => ({ text: "ok" }), { tools: () => tools });
    const { id } = h.create({ kind: "agent" });
    await say(h, id, message("hello"));
    tools = [tool];
    await say(h, id, message("go", starting("one")));
    expect(made).toHaveLength(1);
    // What the model may call stays as the conversation began.
    h.model.script = (_r, i) => (i === 2 ? { calls: [{ name: "delegate", args: { task: "two" } }] } : { text: "ok" });
    await say(h, id, message("again"));
    expect(made).toHaveLength(1);
    expect(results(h, id).at(-1)?.ok).toBe(false);
  });

  it("is made for each of two waiting messages, in their order", async () => {
    const { made, tool } = delegate();
    const h = await createHarness((_r, i) => (i === 0 ? { text: "word ".repeat(20), delayMs: 20 } : { text: "both done" }), { tools: () => [tool] });
    const { id } = h.create({ kind: "agent" });
    const { finished } = await h.engine.send(h.ada, id, message("hello"));
    await h.engine.deliver(h.ada, id, message("first", starting("one")));
    await h.engine.deliver(h.ada, id, message("second", starting("two")));
    await finished;
    expect(made.map((call) => call.task)).toEqual(["one", "two"]);
    expect(results(h, id).map((result) => result.text)).toEqual(["report on one", "report on two"]);
    expect(h.model.requests).toHaveLength(2);
    expect(h.model.requests[1]?.messages.slice(-2).map((each) => each.content)).toEqual(["report on one", "report on two"]);
  });

  it("is not refused for being the same as others that the person starts", async () => {
    const { made, tool } = delegate();
    const h = await createHarness(() => ({ text: "ok" }), { tools: () => [tool] });
    const { id } = h.create({ kind: "agent" });
    await say(h, id, message("hello"));
    for (let i = 0; i < 4; i++) h.engine.append(h.ada, id, "user", message("go", starting("one")));
    await say(h, id, message("go", starting("one")));
    expect(made).toHaveLength(5);
  });

  it("reads as output in the plain-text protocol", async () => {
    const { made, tool } = delegate();
    const run = defineTool({ name: "run", description: "", kinds: ["agent"], parameters: z.object({ command: z.string() }), run: async () => ({ text: "", summary: "" }) });
    const h = await createHarness(() => ({ text: "ok" }), { tools: () => [tool, run] });
    h.connections.updateModel("ada", h.ref, { tools: false });
    const { id } = h.create({ kind: "agent" });
    await say(h, id, message("go", starting("one")));
    expect(made).toHaveLength(1);
    expect(path(h, id).find((event) => event.kind === "prefix")?.body).toMatchObject({ protocol: "shell" });
    expect(h.model.requests).toHaveLength(1);
    expect(h.model.requests[0]?.messages.at(-1)).toEqual({ role: "user", content: "<output>\nreport on one\n</output>" });
  });

  it("waits like any other step while the work is held back", async () => {
    const { made, tool } = delegate();
    let held: string | undefined = "The disk is full.";
    const h = await createHarness(() => ({ text: "ok" }), { tools: () => [tool], heldBack: async () => held });
    const { id } = h.create({ kind: "agent" });
    const event = await say(h, id, message("go", starting("one")));
    expect(made).toEqual([]);
    expect(h.reply(id)?.body).toMatchObject({ finish: "stopped", problem: "The disk is full." });
    held = undefined;
    await h.engine.regenerate(h.ada, id, event.id);
    await expect.poll(() => h.reply(id)?.body.text).toBe("ok");
    expect(made).toHaveLength(1);
  });

  it("leaves the limit of steps to the model, which helpers at work side by side share exactly", async () => {
    const { made, tool } = delegate();
    // Both ask whether they may go on before either has made its step.
    const both = Promise.withResolvers<void>();
    let asked = 0;
    const h = await createHarness(() => ({ text: "ok" }), { tools: () => [tool], turnLimit: () => 1, heldBack: async () => { if (++asked === 2) both.resolve(); await both.promise; return undefined; } });
    const turns = { count: 0 };
    const ids = [h.create({ kind: "agent" }).id, h.create({ kind: "agent" }).id];
    // The second finds the limit used up, and then never asks.
    const runs = await Promise.all(ids.map((id) => h.engine.send(h.ada, id, message("go"), { turns })));
    setTimeout(() => both.resolve(), 200);
    await Promise.all(runs.map((run) => run.finished));
    expect(h.model.requests).toHaveLength(1);
    expect(ids.map((id) => h.reply(id)?.body.finish).toSorted()).toEqual(["stop", "stopped"]);
    const { id } = h.create({ kind: "agent" });
    await say(h, id, message("go", starting("one")));
    expect(made).toHaveLength(1);
    expect(h.reply(id)?.body.text).toBe("ok");
  });

  it("can be stopped, and is not made again by the next message", async () => {
    let calls = 0;
    const slow = defineTool({ name: "delegate", description: "", kinds: ["agent"], parameters: z.object({}), run: (_a, { signal }) => { calls++; return new Promise((_r, reject) => signal.addEventListener("abort", () => reject(new Error("aborted")))); } });
    const h = await createHarness(() => ({ text: "ok" }), { tools: () => [slow] });
    const { id } = h.create({ kind: "agent" });
    await h.engine.send(h.ada, id, message("go", { tool: "delegate", arguments: "{}" }));
    await expect.poll(() => calls).toBe(1);
    await h.engine.stop(id);
    expect(results(h, id)).toMatchObject([{ ok: false, text: "Stopped by the user before it finished." }]);
    await say(h, id, message("something else"));
    expect(calls).toBe(1);
  });

  it("counts only while nothing has answered its message", async () => {
    const h = await createHarness(() => ({ error: { status: 400, message: "no" } }));
    const { id } = h.create({ kind: "agent" });
    await say(h, id, message("hello"));
    h.engine.append(h.ada, id, "user", message("go", starting("one")));
    h.engine.append(h.ada, id, "notice", { label: "mode", text: "The mode changed." });
    expect(nextStep(path(h, id))).toEqual({ step: "start", calls: [{ name: "delegate", arguments: '{"task":"one"}' }] });
    h.engine.append(h.ada, id, "assistant", { text: "", reasoning: "", model: "", finish: "failed", toolCalls: [], problem: "It failed." });
    expect(nextStep(path(h, id))).toEqual({ step: "done" });
    h.engine.append(h.ada, id, "user", message("try something else"));
    expect(nextStep(path(h, id))).toEqual({ step: "model" });
  });
});

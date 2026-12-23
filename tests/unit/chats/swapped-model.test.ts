import { type ConversationEvent, otherNames } from "../../../packages/protocol/src/index.ts";
import { describe, expect, it } from "vitest";
import { z } from "zod";
import { createHarness } from "../../fixtures/harness.ts";
import type { EngineHooks } from "../../../packages/core/src/conversation/engine.ts";
import { defineTool } from "../../../packages/core/src/tools/tool.ts";
import type { Script } from "../../fixtures/fake-model.ts";

const command = defineTool({ name: "run", description: "Runs.", kinds: ["chat"], parameters: z.object({ command: z.string() }), run: async () => ({ text: "done", summary: "ran" }) });
const thinks: Script = () => ({ text: "Hello.", reasoning: "Hm." });

async function make(script: Script = thinks, hooks: Partial<EngineHooks> = {}) {
  const h = await createHarness(script, hooks);
  const { id } = h.create();
  const path = () => h.ada.conversations.path(id);
  const say = async (text: string, answersAs?: string) => { h.model.answersAs = answersAs; await h.say(id, text); };
  const begun = () => path().flatMap((event) => (event.kind === "prefix" ? [event.body.reason] : []));
  const lines = () => [...otherNames(path()).values()].map(({ name, asked }) => `${name} for ${asked}`);
  const info = () => h.connections.get("ada", h.ref.connectionId).models.find((model) => model.id === h.ref.model);
  const answeredBy = () => { const reply = h.reply(id); return reply?.kind === "assistant" ? reply.body.answeredBy : "no reply"; };
  /** As after a test of the model that was answered under its own name. */
  const tested = (tools = true, reasoning = true) => { h.connections.updateModel("ada", h.ref, { tools, reasoning }); };
  return { h, id, path, say, begun, lines, info, answeredBy, tested };
}
type Made = Awaited<ReturnType<typeof make>>;
const sent = ({ h }: Made) => JSON.stringify(h.model.requests.at(-1)?.messages);

describe("a program that answers with another model", () => {
  it("is named with the reply, but not when it only writes the same name differently or gives none", async () => {
    const made = await make();
    for (const same of [undefined, "", " ", "fake-model", "someone/Fake-Model.gguf", "fake-model:latest", "fake-model-2026-08-01"]) {
      await made.say("hello", same);
      expect(made.answeredBy()).toBeUndefined();
    }
    expect([made.lines(), made.begun(), made.info()?.tools]).toEqual([[], ["start"], true]);
    await made.say("hello", "other-model");
    expect(made.answeredBy()).toBe("other-model");
    expect(made.h.reply(made.id)?.body).toMatchObject({ model: "fake-model" });
    await made.say("hello", "x".repeat(400));
    expect(made.answeredBy()).toHaveLength(300);
  });
  it("loses what was tested only if another name was heard before", async () => {
    const made = await make();
    await made.say("one", "other-model");
    expect(made.info()).toMatchObject({ tools: true, reasoning: true });
    await made.say("two", "third-model");
    expect(made.info()).toMatchObject({ tools: null, reasoning: null, detail: "" });
  });
  it("keeps what a test found that it answered under that same name", async () => {
    const made = await make();
    const test = () => made.h.connections.probe("ada", made.h.ref, async (_model, work) => work());
    await made.say("one", "fake-model");
    made.h.model.answersAs = "other-model";
    await test();
    expect(made.info()?.tools).toBe(true);
    await made.say("two", "other-model:latest");
    expect(made.info()?.tools).toBe(true);
    await made.say("three", "fake-model");
    expect(made.info()?.tools).toBeNull();
  });
  it("does not lose the reply when the connection is removed while it answers", async () => {
    const made = await make();
    await made.say("one", "fake-model");
    made.h.model.script = () => ({ text: "slow ".repeat(20), delayMs: 10 });
    made.h.model.answersAs = "other-model";
    const { finished } = await made.h.engine.send(made.h.ada, made.id, { text: "two", attachments: [] });
    await expect.poll(() => made.h.model.working.length).toBe(1);
    made.h.connections.delete("ada", made.h.ref.connectionId);
    await finished;
    expect(made.h.reply(made.id)?.body).toMatchObject({ finish: "stop", answeredBy: "other-model" });
  });
});

describe("the beginning of a conversation", () => {
  it("is made anew once at the next message when the other model is sent something else, however often it answers", async () => {
    const made = await make();
    await made.say("before", "fake-model");
    for (let count = 0; count < 10; count++) await made.say(`message ${count}`, "other-model");
    expect(made.lines()).toEqual(["other-model for fake-model"]);
    expect(made.begun()).toEqual(["start", "model"]);
    const prefix = made.path().findLast((event) => event.kind === "prefix");
    expect(prefix?.body).toMatchObject({ reason: "model", model: made.h.ref, from: made.h.ref });
    // It is not known any more whether the model that answers now wants its reasoning back.
    expect(sent(made)).not.toContain("reasoning_content");
    expect(sent(made)).toContain("before");
  });
  it("stays the same to the byte when nothing would come out differently", async () => {
    const made = await make();
    made.tested(true, false);
    await made.say("one", "fake-model");
    const first = made.h.model.requests[0]?.messages[0];
    await made.say("two", "other-model");
    await made.say("three", "other-model");
    expect(made.info()?.tools).toBeNull();
    expect(made.lines()).toHaveLength(1);
    expect(made.begun()).toEqual(["start"]);
    expect(made.h.model.requests.at(-1)?.messages[0]).toEqual(first);
    const [before, after] = made.h.model.requests.slice(-2).map((request) => request.messages);
    expect(after?.slice(0, before?.length)).toEqual(before);
  });
  it("is made anew when the model that answers now can be shown pictures and the earlier one could not", async () => {
    const made = await make();
    made.tested(true, false);
    await made.say("one", "other-model");
    made.h.connections.updateModel("ada", made.h.ref, { vision: true });
    await made.say("two", "other-model");
    expect(made.begun()).toEqual(["start", "model"]);
  });
  it("goes back to tool calls when the model that could make none is gone, and keeps to what the new one could not do", async () => {
    const made = await make(() => ({ text: "Hello." }), { tools: () => [command] });
    made.tested(false, false);
    await made.say("one", "fake-model");
    const protocol = () => { const prefix = made.path().findLast((event) => event.kind === "prefix"); return prefix?.kind === "prefix" && prefix.body.protocol; };
    expect(protocol()).toBe("shell");
    await made.say("two", "other-model");
    await made.say("three", "other-model");
    expect([protocol(), made.begun()]).toEqual(["tools", ["start", "model"]]);

    const failing = await make((_request, index) => (index === 0 || index > 4 ? { text: "Hello." } : { calls: [{ name: "run", args: "{" }] }), { tools: () => [command] });
    failing.tested(true, false);
    await failing.say("one", "fake-model");
    await failing.say("two", "other-model");
    expect(failing.begun()).toEqual(["start", "fallback"]);
    await failing.say("three", "other-model");
    expect(failing.begun()).toEqual(["start", "fallback"]);
  });
  it("changes only at the message after such a line, not when the model is tested later", async () => {
    const made = await make();
    made.tested(true, false);
    await made.say("one", "other-model");
    await made.say("two", "other-model");
    made.tested(true, true);
    await made.say("three", "other-model");
    expect(made.begun()).toEqual(["start"]);
  });
  it("is made anew also when a message was written down unread before the next one", async () => {
    const made = await make();
    await made.say("one", "fake-model");
    await made.say("two", "other-model");
    made.h.engine.append(made.h.ada, made.id, "user", { text: "unread", attachments: [] });
    await made.say("three", "other-model");
    expect(made.begun()).toEqual(["start", "model"]);
  });
});

describe("the line that says so", () => {
  const other = async (made: Made) => {
    const { id: connectionId } = made.h.connections.save("ada", "shared", { name: "Other", kind: "llamacpp", address: "http://other:1", enabled: true, custom: { apiPath: "", modelNames: ["b"], contextSize: 32_768, extraBody: {} } });
    await made.h.connections.refresh("ada", connectionId);
    return { connectionId, model: "b" };
  };
  const again = async (made: Made, model: { connectionId: string; model: string }, answersAs: string) => {
    made.h.model.answersAs = answersAs;
    await made.h.engine.regenerate(made.h.ada, made.id, made.path().at(-1)?.id as string, model);
    await expect.poll(() => made.h.engine.isRunning(made.id)).toBe(false);
    await made.say("next", answersAs);
  };
  it("does not come from a change of the model by choice, also away from one that answered under another name", async () => {
    const made = await make();
    const b = await other(made);
    await made.say("one", "fake-model");
    await again(made, b, "b");
    expect(made.lines()).toEqual([]);
    expect(made.path().findLast((event) => event.kind === "prefix")?.body).toMatchObject({ model: b, from: made.h.ref });
    await again(made, made.h.ref, "other-model");
    expect(made.lines()).toEqual(["other-model for fake-model"]);
    await again(made, b, "b");
    expect(made.lines()).toHaveLength(1);
  });
  it("comes again when the name changes or the asked one is back, and not from a reply that failed or a call by the person", () => {
    const base = { parentId: null, conversationId: "c", seq: 0, at: "" };
    const ref = { connectionId: "1", model: "a" };
    const prefix = (id: string, connectionId = "1"): ConversationEvent => ({ ...base, id, kind: "prefix", body: { reason: "start", model: { ...ref, connectionId }, protocol: "tools", tokens: 0, summary: "" } });
    const reply = (id: string, answeredBy?: string, more: object = {}): ConversationEvent => ({ ...base, id, kind: "assistant", body: { text: "", reasoning: "", toolCalls: [], model: "a", finish: "stop", ...(answeredBy ? { answeredBy } : {}), ...more } });
    const at = (...path: ConversationEvent[]) => [...otherNames(path)].map(([id, { name }]) => `${id} ${name}`);
    expect(at(prefix("p"), reply("1"), reply("2", "x"), reply("3", "x:latest"), reply("3b", "x-2026-08-01"), reply("4", "y"), reply("5"), reply("6"))).toEqual(["2 x", "4 y", "5 a"]);
    expect(at(prefix("p"), reply("1", "x"), reply("2", undefined, { finish: "failed" }), reply("3", undefined, { finish: "stopped" }), reply("4", undefined, { startedBy: "person" }), reply("5", "x"))).toEqual(["1 x"]);
    // The same name on another connection is another model.
    expect(at(prefix("p"), reply("1", "x"), prefix("q", "2"), reply("2"), prefix("r", "2"), reply("3", "x"))).toEqual(["1 x", "3 x"]);
  });
});

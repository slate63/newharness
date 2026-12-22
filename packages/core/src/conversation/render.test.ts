import type { ConversationEvent, ModelRef } from "@newharness/protocol";
import { describe, expect, it } from "vitest";
import { render } from "./render.ts";
import type { EventKind, EventOf, PrefixBody } from "./store.ts";

const one: ModelRef = { connectionId: "c1", model: "alpha" };
const two: ModelRef = { connectionId: "c2", model: "beta" };

/** A branch written by hand. `prefix` takes what differs from a plain beginning. */
function branch() {
  const path: ConversationEvent[] = [];
  const bodies = new Map<string, PrefixBody>();
  const add = <K extends EventKind>(kind: K, body: EventOf<K>["body"]): string => {
    const id = `e${path.length}`;
    path.push({ id, conversationId: "c", seq: path.length, parentId: path.at(-1)?.id ?? null, at: "", kind, body } as unknown as ConversationEvent);
    return id;
  };
  const begin = (model: ModelRef, body: Partial<PrefixBody> = {}, protocol: "tools" | "shell" = "tools") => {
    const id = add("prefix", { reason: path.length ? "model" : "start", model, protocol, tokens: 1, summary: "" });
    bodies.set(id, { system: "system", tools: [], background: "", sampling: {}, resendReasoning: true, window: 8192, askedWindow: 8192, effort: "off", parts: [], instructionsHash: "", ...(path.length > 1 ? { since: "e0" } : {}), ...body });
  };
  const ask = (text: string, picture = false) => add("user", { text, attachments: picture ? [{ id: "a", name: "cat.png", mediaType: "image/png", bytes: 4, private: false, delivery: "image", note: "" }] : [] });
  const reply = (model: ModelRef, text: string, reasoning = "", calls: string[] = []) => add("assistant", { text, reasoning, model: model.model, finish: calls.length ? "tools" : "stop", toolCalls: calls.map((id) => ({ id, name: "read", arguments: '{"path":"a"}' })) });
  const result = (callId: string, text: string) => add("tool", { callId, name: "read", ok: true, text, summary: "read" });
  const messages = () => render(path, (id) => bodies.get(id) as PrefixBody, (event, vision) => (event.body.attachments.length ? [{ type: "text", text: `${event.body.text} (${String(vision)})` }, { type: "image_url", image_url: { url: "data:image/png;base64,AAAA" } }] : event.body.text))?.messages;
  return { begin, ask, reply, result, messages };
}

describe("what the model is sent", () => {
  it("is the same as before for a beginning from an earlier version", () => {
    const b = branch();
    b.begin(one, { background: "background" });
    b.ask("look", true);
    b.reply(one, "I look.", "first thought", ["call_0", "call_1"]);
    b.result("call_0", "zero");
    b.result("call_1", "one");
    b.reply(one, "Done.", "second thought");
    b.begin(two);
    b.ask("more");
    b.reply(two, "Yes.", "third thought", ["call_0"]);
    b.result("call_0", "again");
    const call = (id: string) => ({ id, type: "function", function: { name: "read", arguments: '{"path":"a"}' } });
    expect(b.messages()).toEqual([
      { role: "system", content: "system" },
      { role: "user", content: [{ type: "text", text: "look (undefined)" }, { type: "image_url", image_url: { url: "data:image/png;base64,AAAA" } }] },
      { role: "assistant", content: "I look.", reasoning_content: "first thought", tool_calls: [call("call_0"), call("call_1")] },
      { role: "tool", tool_call_id: "call_0", content: "zero" },
      { role: "tool", tool_call_id: "call_1", content: "one" },
      { role: "assistant", content: "Done.", reasoning_content: "second thought" },
      { role: "user", content: "more" },
      { role: "assistant", content: "Yes.", reasoning_content: "third thought", tool_calls: [call("call_0")] },
      { role: "tool", tool_call_id: "call_0", content: "again" },
    ]);
  });
  it("leaves out the reasoning of another model and keeps its own", () => {
    const b = branch();
    b.begin(one, { vision: false });
    b.ask("a");
    b.reply(one, "one", "thought of one");
    b.begin(two, { vision: false });
    b.ask("b");
    b.reply(two, "two", "thought of two");
    expect(b.messages()?.filter((message) => message.role === "assistant")).toEqual([{ role: "assistant", content: "one" }, { role: "assistant", content: "two", reasoning_content: "thought of two" }]);
    // The same name on another connection is another model.
    b.begin({ ...one, connectionId: "c3" }, { vision: false });
    expect(JSON.stringify(b.messages())).not.toContain("thought of");
    b.begin(one, { vision: false });
    expect(b.messages()?.filter((message) => message.role === "assistant")).toEqual([{ role: "assistant", content: "one", reasoning_content: "thought of one" }, { role: "assistant", content: "two" }]);
    b.begin(one, { vision: false, resendReasoning: false });
    expect(JSON.stringify(b.messages())).not.toContain("thought of");
  });
  it("gives the calls of another model ids that every template takes, and leaves its own", () => {
    const b = branch();
    b.begin(one, { vision: false });
    b.ask("a");
    b.reply(one, "", "", ["call_0"]);
    b.result("call_0", "zero");
    b.reply(one, "one");
    b.begin(two, { vision: false });
    b.ask("b");
    b.reply(two, "", "", ["call_0"]);
    b.result("call_0", "own");
    const ids = () => b.messages()?.flatMap((message) => (message.role === "assistant" ? (message.tool_calls ?? []).map((call) => call.id) : message.role === "tool" ? [message.tool_call_id] : []));
    const first = ids();
    expect(first?.[0]).toMatch(/^[0-9a-f]{9}$/);
    expect(first).toEqual([first?.[0], first?.[0], "call_0", "call_0"]);
    const before = b.messages();
    b.reply(two, "two");
    b.ask("c");
    b.reply(two, "three");
    expect(ids()).toEqual(first);
    expect(b.messages()?.slice(0, before?.length)).toEqual(before);
  });
  it("describes calls as text to a model that cannot make any, also beside a code block", () => {
    const b = branch();
    b.begin(one, { vision: false });
    b.ask("a");
    b.reply(one, "```js\nx\n```", "", ["call_0"]);
    b.result("call_0", "zero");
    b.reply(one, "one");
    b.begin(two, { vision: false, describeCalls: true });
    expect(b.messages()).toEqual([
      { role: "system", content: "system" }, { role: "user", content: "a" },
      { role: "assistant", content: '```js\nx\n```\n[Used read {"path":"a"}]' }, { role: "user", content: "<output>\nzero\n</output>" },
      { role: "assistant", content: "one" },
    ]);
    // In the plain-text protocol the block is the call.
    b.begin(two, { vision: false }, "shell");
    expect(b.messages()?.[2]).toEqual({ role: "assistant", content: "```js\nx\n```" });
  });
});

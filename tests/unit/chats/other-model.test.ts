import type { Attachment, ModelRef } from "../../../packages/protocol/src/index.ts";
import { describe, expect, it } from "vitest";
import { z } from "zod";
import type { FakeRequest, Script } from "../../fixtures/fake-model.ts";
import { Attachments } from "../../../packages/core/src/attachments/attachments.ts";
import type { EngineHooks } from "../../../packages/core/src/conversation/engine.ts";
import { conversationMarkdown } from "../../../packages/core/src/conversation/export.ts";
import { workspaceHandlers } from "../../../packages/core/src/server/workspace-handlers.ts";
import { defineTool } from "../../../packages/core/src/tools/tool.ts";
import { createHarness } from "../../fixtures/harness.ts";

const read = defineTool({ name: "read", description: "Reads.", kinds: ["chat"], parameters: z.object({ path: z.string() }), run: async () => ({ text: "contents", summary: "read" }) });
const picture = (size = 100) => Buffer.alloc(size, 1);
const sentence = (name: string) => `[The user attached ${name}, a picture that you cannot be shown. It is at /attachments/${name}.]`;
const pictures = (request: FakeRequest | undefined) => JSON.stringify(request?.messages).split('"type":"image_url"').length - 1;

/** With attachments as on the server, and a second model on a connection of its own. */
async function make(script?: Script, hooks: Partial<EngineHooks> = {}) {
  let attachments: Attachments | undefined;
  const h = await createHarness(script, { userContent: (space, event, vision) => (attachments as Attachments).content(space, event, vision), ...hooks });
  const files = new Attachments(h.connections, {} as never, () => h.engine);
  attachments = files;
  const { id: connectionId } = h.connections.save("ada", "shared", { name: "Other", kind: "llamacpp", address: "http://other:1", enabled: true, custom: { apiPath: "", modelNames: ["other"], contextSize: 32_768, extraBody: {} } });
  await h.connections.refresh("ada", connectionId);
  const other: ModelRef = { connectionId, model: "other" };
  const sees = (ref: ModelRef, vision: boolean) => h.connections.updateModel("ada", ref, { vision });
  const add = (id: string, name: string, size?: number) => files.add(h.ada, id, name, false, picture(size));
  const send = async (id: string, text: string, sent: Attachment[] = []) => { const { event, finished } = await h.engine.send(h.ada, id, { text, attachments: sent }); await finished; return event; };
  const again = async (id: string, eventId: string, model?: ModelRef) => { await h.engine.regenerate(h.ada, id, eventId, model); await expect.poll(() => h.engine.isRunning(id)).toBe(false); };
  const begun = (id: string) => h.ada.conversations.path(id).flatMap((event) => (event.kind === "prefix" ? [event.body.reason] : []));
  const last = () => h.model.requests.at(-1);
  const named = (id: string) => h.ada.conversation(id).model;
  /** As if the beginning in force came from an earlier version. */
  const older = (id: string) => {
    const event = h.ada.conversations.path(id).findLast((each) => each.kind === "prefix");
    const { vision: _, ...body } = h.ada.conversations.prefix(event?.id as string);
    h.ada.db.run("UPDATE prefixes SET body = ? WHERE event_id = ?", JSON.stringify(body), event?.id as string);
  };
  return { h, other, sees, add, send, again, begun, last, named, older };
}

describe("pictures", () => {
  it("go to a model that sees, and one that cannot see gets the name instead", async () => {
    const { h, other, sees, add, send, again, last } = await make();
    sees(h.ref, true);
    const { id } = h.create();
    const { id: eventId } = await send(id, "what is this?", [await add(id, "cat.png")]);
    expect(pictures(last())).toBe(1);
    await again(id, eventId, other);
    expect(last()?.model).toBe("other");
    expect(pictures(last())).toBe(0);
    expect(last()?.messages.at(-1)?.content).toBe(`what is this?\n\n${sentence("cat.png")}`);
    expect(h.reply(id)?.body).toMatchObject({ finish: "stop" });
  });
  it("added while the model could not see are sent once it sees, but not one that is too large", async () => {
    const { h, sees, add, send, begun, last } = await make();
    const { id } = h.create();
    await send(id, "one", [await add(id, "cat.png"), await add(id, "map.png", 15_000_000)]);
    expect(JSON.stringify(last()?.messages)).toContain(sentence("cat.png"));
    sees(h.ref, true);
    await send(id, "two");
    expect(begun(id)).toEqual(["start", "vision"]);
    expect(pictures(last())).toBe(1);
    expect(JSON.stringify(last()?.messages)).toContain(sentence("map.png"));
  });
  it("make the beginning anew once when the setting changes, and only when the chat holds one", async () => {
    const { h, sees, add, send, begun, last } = await make();
    const { id } = h.create();
    await send(id, "no picture");
    sees(h.ref, true);
    await send(id, "still none");
    expect(begun(id)).toEqual(["start"]);
    // The first picture comes with the message itself, which has no words.
    await send(id, "", [await add(id, "cat.png")]);
    expect(begun(id)).toEqual(["start", "vision"]);
    expect(pictures(last())).toBe(1);
    await send(id, "and again");
    expect(begun(id)).toEqual(["start", "vision"]);
    sees(h.ref, false);
    await send(id, "blind now");
    await send(id, "still blind");
    expect(begun(id)).toEqual(["start", "vision", "vision"]);
    expect(pictures(last())).toBe(0);
  });
  it("of a message sent while the model works count too", async () => {
    const { h, sees, add, send, begun, last } = await make();
    const { id } = h.create();
    await send(id, "hello");
    sees(h.ref, true);
    const file = await add(id, "cat.png");
    h.model.script = () => ({ text: "slow ".repeat(50), delayMs: 20 });
    const { finished } = await h.engine.send(h.ada, id, { text: "go", attachments: [] });
    await h.engine.deliver(h.ada, id, { text: "see this", attachments: [file] });
    h.model.script = () => ({ text: "Seen." });
    await finished;
    expect(begun(id)).toEqual(["start", "vision"]);
    expect(pictures(last())).toBe(1);
  });
  it("in a conversation from an earlier version need a new beginning only for a model that cannot see", async () => {
    const { h, sees, add, send, begun, last, older } = await make();
    sees(h.ref, true);
    const { id } = h.create();
    await send(id, "one", [await add(id, "cat.png"), await add(id, "map.png", 15_000_000)]);
    older(id);
    await send(id, "two");
    expect(begun(id)).toEqual(["start"]);
    expect(pictures(last())).toBe(1);
    expect(JSON.stringify(last()?.messages)).toContain("[The user attached map.png, which cannot be shown to you. It is at /attachments/map.png.]");
    sees(h.ref, false);
    await send(id, "three");
    await send(id, "four");
    expect(begun(id)).toEqual(["start", "vision"]);
    expect(pictures(last())).toBe(0);
  });
});

describe("a model that cannot call tools, where there are no commands", () => {
  it("gets earlier calls and their results as text", async () => {
    const { h, other, send, again, last } = await make((_r, i) => (i === 0 ? { text: "```\ncode\n```", calls: [{ name: "read", args: { path: "a" } }] } : { text: "ok" }), { tools: () => [read] });
    h.connections.updateModel("ada", other, { tools: false });
    const { id } = h.create();
    await send(id, "go");
    await again(id, h.reply(id)?.id as string, other);
    await send(id, "on");
    expect(last()?.model).toBe("other");
    expect(last()?.tools ?? []).toEqual([]);
    expect(last()?.messages.some((message) => message.role === "tool" || "tool_calls" in message)).toBe(false);
    expect(last()?.messages.find((message) => message.role === "assistant")?.content).toBe('```\ncode\n```\n[Used read {"path":"a"}]');
    expect(JSON.stringify(last()?.messages)).toContain("<output>\\ncontents\\n</output>");
  });
});

describe("the model a conversation names", () => {
  it("is the one that answers on the branch in force", async () => {
    const { h, other, send, again, named } = await make();
    const { id } = h.create();
    const { id: eventId, parentId } = await send(id, "one");
    const first = h.reply(id)?.id as string;
    await again(id, eventId, other);
    expect(named(id)).toEqual(other);
    expect(h.pushed.findLast((event) => event.type === "conversation.changed")).toMatchObject({ conversation: { model: other } });
    expect(conversationMarkdown(h.ada.conversation(id), h.ada.conversations.path(id))).toContain("with fake-model.");
    const second = h.reply(id)?.id as string;
    h.engine.selectBranch(h.ada, id, first);
    expect(named(id)).toEqual(h.ref);
    h.engine.selectBranch(h.ada, id, second);
    expect(named(id)).toEqual(other);
    await (await h.engine.send(h.ada, id, { text: "edited", attachments: [] }, { parentId })).finished;
    // The one that was shown when the person edited, also on a branch that another one began.
    expect(h.model.requests.at(-1)?.model).toBe("other");
    expect(named(id)).toEqual(other);
  });
  it("is that of the branch after going back to before the change, and stays where nothing was begun", async () => {
    const { h, other, send, again, named } = await make();
    const { id } = h.create();
    const { id: eventId } = await send(id, "one");
    await again(id, eventId, other);
    const services = { engine: h.engine, bus: h.bus } as never;
    const rewind = async () => { await workspaceHandlers["changes.rewind"]?.run({ conversationId: id, eventId, what: "conversation" }, { space: h.ada } as never, services); };
    h.pushed.length = 0;
    await rewind();
    expect(named(id)).toEqual(h.ref);
    expect(h.pushed.findLast((event) => event.type === "conversation.context")).toMatchObject({ context: { model: h.ref } });
    h.ada.conversations.update(id, { model: other });
    h.ada.db.run("UPDATE events SET parent_id = NULL WHERE id = ?", eventId);
    await rewind();
    expect(named(id)).toEqual(other);
  });
  it("is what it was when another answer or an edit was refused", async () => {
    const { h, other, send, again, named } = await make();
    const { id } = h.create();
    const { id: eventId, parentId } = await send(id, "one");
    const head = h.ada.conversations.head(id);
    const switched = (enabled: boolean) => h.connections.save("ada", "shared", { id: other.connectionId, name: "Other", kind: "llamacpp", address: "http://other:1", enabled });
    switched(false);
    await expect(again(id, eventId, other)).rejects.toThrow(/switched off/);
    expect(named(id)).toEqual(h.ref);
    expect(h.ada.conversations.head(id)).toBe(head);
    switched(true);
    await again(id, eventId, other);
    await expect(h.engine.send(h.ada, id, { text: "long ".repeat(60_000), attachments: [] }, { parentId })).rejects.toThrow(/too long/);
    expect(named(id)).toEqual(other);
  });
});

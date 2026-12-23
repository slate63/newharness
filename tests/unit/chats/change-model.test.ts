import type { Attachment, ConversationEvent, ModelRef } from "../../../packages/protocol/src/index.ts";
import { afterEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import { FakeModel, type FakeRequest, type Script } from "../../fixtures/fake-model.ts";
import { png } from "../../fixtures/pictures.ts";
import { Attachments } from "../../../packages/core/src/attachments/attachments.ts";
import type { EngineHooks } from "../../../packages/core/src/conversation/engine.ts";
import { forkConversation } from "../../../packages/core/src/conversation/fork.ts";
import { Jobs, placeOn } from "../../../packages/core/src/jobs/jobs.ts";
import { workspaceHandlers } from "../../../packages/core/src/server/workspace-handlers.ts";
import { writeUserSettings } from "../../../packages/core/src/storage/settings.ts";
import { defineTool } from "../../../packages/core/src/tools/tool.ts";
import { createHarness } from "../../fixtures/harness.ts";

const isSummary = (request: FakeRequest) => JSON.stringify(request.messages.at(-1)).includes("Write a summary that will replace");
const picturesIn = (request: FakeRequest | undefined) => JSON.stringify(request?.messages).split('"type":"image_url"').length - 1;
const texts = (request: FakeRequest | undefined) => (request?.messages ?? []).map((message) => JSON.stringify(message));
/** More than 95% of the smaller window, and far from filling the larger one. */
const long = "A long answer. ".repeat(2600);
/** More than 80% of the smaller window, and less than 95%. */
const ratherLong = "A long answer. ".repeat(1650);

afterEach(() => { vi.restoreAllMocks(); });

/** A conversation with `model-a`, which takes 32,768 tokens, and a second program with `model-b`, which takes 8,192. Attachments are as on the server. */
async function make({ a = () => ({ text: "From a." }), b = () => ({ text: "From b." }), hooks = {} }: { a?: Script; b?: Script; hooks?: Partial<EngineHooks> } = {}) {
  /** Every request in the order it came: who was asked, and for what. */
  const asked: string[] = [];
  const noted = (script: Script): Script => (request, index) => { asked.push(`${request.model} ${isSummary(request) ? "summary" : "reply"}`); return isSummary(request) ? { text: `Goal: go on. Written by ${request.model}.` } : script(request, index); };
  const second = new FakeModel(noted(b));
  second.modelName = "model-b";
  second.contextSize = 8192;
  let attachments: Attachments | undefined;
  const h = await createHarness(noted(a), { userContent: (space, event, vision, leftOut) => (attachments as Attachments).content(space, event, vision, leftOut), ...hooks }, second);
  const files = new Attachments(h.connections, {} as never, () => h.engine);
  attachments = files;
  h.model.modelName = "model-a";
  await h.connections.refresh("ada", h.connection.id);
  const one: ModelRef = { ...h.ref, model: "model-a" };
  h.connections.updateModel("ada", one, { tools: true, reasoning: true });
  const two = h.other?.ref as ModelRef;
  const { id } = h.create({ model: one });
  const path = () => h.ada.conversations.path(id);
  const begun = () => path().flatMap((event) => (event.kind === "prefix" ? [event.body] : []));
  return {
    h, id, one, two, second, asked, files, path, begun,
    choose: (model: ModelRef) => h.engine.chooseModel(h.ada, id, model),
    say: (text: string) => h.say(id, text),
    send: async (text: string, sent: Attachment[]) => { const { event, finished } = await h.engine.send(h.ada, id, { text, attachments: sent }); await finished; return event; },
    edit: async (text: string, parentId: string | null) => { await (await h.engine.send(h.ada, id, { text, attachments: [] }, { parentId })).finished; },
    again: async (eventId: string, model?: ModelRef) => { await h.engine.regenerate(h.ada, id, eventId, model); await expect.poll(() => h.engine.isRunning(id)).toBe(false); },
    reasons: () => begun().map(({ reason }) => reason),
    use: () => h.engine.contextUse(h.ada, id),
    now: () => { const { model, nextModel } = h.ada.conversation(id); return { model: model.model, next: nextModel?.model ?? null }; },
    settings: (compaction: { automatic: boolean; at: number }) => writeUserSettings(h.ada.db, { compaction }),
  };
}

const stepping = (run: () => Promise<void> = async () => {}) => defineTool({ name: "look", description: "Looks.", kinds: ["chat", "agent"], parameters: z.object({}), run: async () => { await run(); return { text: "seen", summary: "looked" }; } });
/** Calls `look` once for each message, then answers. */
const calling = (text: string): Script => (request) => (request.messages.at(-1)?.role === "tool" ? { text } : { calls: [{ name: "look", args: {} }] });

describe("another model for a conversation", () => {
  it("changes nothing before the next message, and every page is told of the choice and what it costs", async () => {
    const t = await make();
    await t.say("one");
    const before = t.path().map((event) => event.id);
    t.h.pushed.length = 0;
    t.choose(t.two);
    expect(t.path().map((event) => event.id)).toEqual(before);
    expect(t.now()).toEqual({ model: "model-a", next: "model-b" });
    expect(t.use().model).toEqual(t.one);
    expect(t.use().next).toMatchObject({ model: t.two, window: 8192, assumed: false, summary: "none", pictures: 0 });
    expect(t.use().next?.used).toBeGreaterThan(0);
    expect(t.h.pushed.findLast((event) => event.type === "conversation.changed")).toMatchObject({ conversation: { model: t.one, nextModel: t.two } });
    expect(t.h.pushed.findLast((event) => event.type === "conversation.context")).toMatchObject({ context: { next: { model: t.two } } });
    expect(t.asked).toEqual(["model-a reply"]);
  });

  it("answers from the next message on, reads the whole history, and has the next request in its cache", async () => {
    const t = await make();
    await t.say("one");
    const before = t.path();
    t.choose(t.two);
    await t.say("two");
    await t.say("three");
    expect(t.asked).toEqual(["model-a reply", "model-b reply", "model-b reply"]);
    expect(t.begun()).toMatchObject([{ reason: "start", model: t.one }, { reason: "model", model: t.two, from: t.one }]);
    expect(t.now()).toEqual({ model: "model-b", next: null });
    expect(t.use().next).toBeUndefined();
    // The history was only added to.
    expect(t.path().slice(0, before.length)).toEqual(before);
    const [first, second] = t.second.requests;
    expect(JSON.stringify(first?.messages)).toContain("From a.");
    expect(second?.tools).toEqual(first?.tools);
    expect(texts(second).slice(0, first?.messages.length)).toEqual(texts(first));
  });

  it("does not answer in the middle of a reply, which its model finishes", async () => {
    let choose = () => {};
    const t = await make({ a: calling("Done by a."), b: calling("Done by b."), hooks: { tools: () => [stepping(async () => choose())] } });
    choose = () => t.choose(t.two);
    await t.say("one");
    expect(t.asked).toEqual(["model-a reply", "model-a reply"]);
    expect(t.now()).toEqual({ model: "model-a", next: "model-b" });
    choose = () => {};
    await t.say("two");
    expect(t.asked.slice(2)).toEqual(["model-b reply", "model-b reply"]);
    // Its id of the earlier call is one that every template takes.
    expect(JSON.stringify(t.second.requests[0]?.messages)).not.toContain('"id":"call_0"');
  });

  it("answers a message that waited while the earlier one worked", async () => {
    let meanwhile = async () => {};
    const t = await make({ a: calling("Done by a."), b: () => ({ text: "Done by b." }), hooks: { tools: () => [stepping(() => meanwhile())] } });
    meanwhile = async () => { t.choose(t.two); await t.h.engine.deliver(t.h.ada, t.id, { text: "and this", attachments: [] }); };
    await t.say("one");
    expect(t.asked).toEqual(["model-a reply", "model-b reply"]);
    expect(JSON.stringify(t.second.requests[0]?.messages.at(-1))).toContain("and this");
  });

  it("is given up by choosing the earlier one again", async () => {
    const t = await make();
    await t.say("one");
    t.choose(t.two);
    t.choose(t.one);
    expect(t.now()).toEqual({ model: "model-a", next: null });
    await t.say("two");
    expect(t.reasons()).toEqual(["start"]);
    expect(t.asked).toEqual(["model-a reply", "model-a reply"]);
  });

  it("takes the place of the first at once while nothing was said", async () => {
    const t = await make();
    t.choose(t.two);
    expect(t.now()).toEqual({ model: "model-b", next: null });
    await t.say("one");
    expect(t.begun()).toEqual([expect.objectContaining({ reason: "start", model: t.two })]);
    expect(t.asked).toEqual(["model-b reply"]);
  });

  it("chosen while the first message is just being sent is not forgotten", async () => {
    let during = () => {};
    const t = await make({ hooks: { prefixParts: async () => { const now = during; during = () => {}; now(); return []; } } });
    during = () => t.choose(t.two);
    await t.say("one");
    expect(t.asked).toEqual(["model-b reply"]);
    expect(t.now()).toEqual({ model: "model-b", next: null });
  });

  it("is not taken when it cannot chat or its connection is off, and nothing is changed then", async () => {
    const t = await make();
    await t.say("one");
    expect(() => t.choose({ ...t.two, model: "fake-embed" })).toThrow('"fake-embed" is an embedding model, and this needs one that can chat.');
    t.h.connections.save("ada", "shared", { id: t.two.connectionId, name: "Other", kind: "llamacpp", address: "http://other:1", enabled: false });
    expect(() => t.choose(t.two)).toThrow('"model-b" is on the connection "Other", which is switched off.');
    await expect(t.h.engine.regenerate(t.h.ada, t.id, t.path().find((event) => event.kind === "user")?.id as string, t.two)).rejects.toThrow("which is switched off");
    expect(() => t.choose({ connectionId: "none", model: "x" })).toThrow(expect.objectContaining({ code: "not-found" }));
    expect(t.now()).toEqual({ model: "model-a", next: null });
    expect(t.h.reply(t.id)?.body).toMatchObject({ finish: "stop" });
  });

  it("whose connection is gone by then fails with the reason, and the choice can be undone", async () => {
    const t = await make();
    await t.say("one");
    t.choose(t.two);
    t.h.connections.delete("ada", t.two.connectionId);
    await t.say("two");
    expect(t.h.reply(t.id)?.body).toMatchObject({ finish: "failed", problem: expect.stringMatching(/model connection/i) });
    expect(t.now().next).toBe("model-b");
    expect(t.use().next).toMatchObject({ assumed: true });
    t.choose(t.one);
    await t.say("three");
    expect(t.h.reply(t.id)?.body).toMatchObject({ text: "From a.", finish: "stop" });
  });

  it("is not applied by a summary that the person asks for", async () => {
    const t = await make();
    await t.say("one");
    t.choose(t.two);
    await t.h.engine.compactNow(t.h.ada, t.id);
    expect(t.asked).toEqual(["model-a reply", "model-a summary"]);
    expect(t.begun().at(-1)).toMatchObject({ reason: "compaction", model: t.one });
    expect(t.now()).toEqual({ model: "model-a", next: "model-b" });
  });
});

describe("a chat that is too long for the chosen model", () => {
  it("is summarised by the earlier one first, and one beginning carries summary and new model", async () => {
    const t = await make({ a: () => ({ text: long }) });
    await t.say("one");
    t.choose(t.two);
    expect(t.use().next).toMatchObject({ summary: "old" });
    expect(t.use().next?.used).toBeGreaterThan(8192);
    await t.say("two");
    expect(t.asked).toEqual(["model-a reply", "model-a summary", "model-b reply"]);
    expect(t.begun()).toMatchObject([{ reason: "start" }, { reason: "compaction", model: t.two, from: t.one }]);
    const sent = JSON.stringify(t.second.requests[0]?.messages);
    expect(sent).toContain("Written by model-a.");
    expect(sent).toContain("two");
    expect(sent).not.toContain("A long answer.");
    expect(t.now()).toEqual({ model: "model-b", next: null });
  });

  it("is summarised by the new one when the earlier one is away", async () => {
    const t = await make({ a: () => ({ text: long }) });
    await t.say("one");
    t.h.model.away = true;
    t.choose(t.two);
    await expect.poll(() => t.h.pushed.findLast((event) => event.type === "conversation.context")).toMatchObject({ context: { next: { summary: "new" } } });
    const began = Date.now();
    await t.say("two");
    expect(Date.now() - began).toBeLessThan(6000);
    expect(t.asked).toEqual(["model-a reply", "model-b summary", "model-b reply"]);
    expect(t.reasons()).toEqual(["start", "model", "compaction"]);
    expect(t.h.reply(t.id)?.body).toMatchObject({ text: "From b.", finish: "stop" });
  });

  it("goes to the new one also when the earlier one fails at the summary", async () => {
    const t = await make({ a: () => ({ text: long }) });
    await t.say("one");
    t.choose(t.two);
    const script = t.h.model.script;
    t.h.model.script = (request, index) => (isSummary(request) ? { error: { status: 503, message: "busy" } } : script(request, index));
    await t.say("two");
    expect(t.asked).toEqual(["model-a reply", "model-b summary", "model-b reply"]);
    expect(t.reasons()).toEqual(["start", "model", "compaction"]);
  });

  it("is refused in plain words with auto-compact off, and the message and the choice stay", async () => {
    const t = await make({ a: () => ({ text: long }) });
    t.settings({ automatic: false, at: 0.8 });
    await t.say("one");
    t.choose(t.two);
    expect(t.use().next).toMatchObject({ summary: "blocked" });
    await t.say("two");
    expect(t.h.reply(t.id)?.body).toMatchObject({ finish: "failed", problem: "This chat is longer than model-b can take, and auto-compact is off. Compact it, or choose another model." });
    expect(t.asked).toEqual(["model-a reply"]);
    expect([t.reasons(), t.now().next]).toEqual([["start"], "model-b"]);
    expect(t.path().at(-2)).toMatchObject({ kind: "user", body: { text: "two" } });
  });

  it("changes over as it is with auto-compact off while it still fits", async () => {
    const t = await make({ a: () => ({ text: ratherLong }) });
    t.settings({ automatic: false, at: 0.8 });
    await t.say("one");
    t.choose(t.two);
    expect(t.use().next).toMatchObject({ summary: "none" });
    await t.say("two");
    expect(t.asked).toEqual(["model-a reply", "model-b reply"]);
    expect(t.reasons()).toEqual(["start", "model"]);
  });

  it("stays as it was when the person stops during the summary", async () => {
    const t = await make({ a: () => ({ text: long }) });
    await t.say("one");
    t.choose(t.two);
    t.h.model.script = () => ({ text: "Goal: ".repeat(200), delayMs: 20 });
    const { finished } = await t.h.engine.send(t.h.ada, t.id, { text: "two", attachments: [] });
    await expect.poll(() => t.h.model.working.length).toBe(1);
    await t.h.engine.stop(t.id);
    await finished;
    expect(t.reasons()).toEqual(["start"]);
    expect(t.now()).toEqual({ model: "model-a", next: "model-b" });
    expect(t.h.reply(t.id)?.body).toMatchObject({ finish: "stopped" });
    expect(t.second.requests).toEqual([]);
  });

  it("goes on with the earlier model when the choice is undone during the summary", async () => {
    const t = await make({ a: () => ({ text: long }) });
    await t.say("one");
    t.choose(t.two);
    t.h.model.script = (request) => { if (isSummary(request)) t.choose(t.one); return { text: "Still a." }; };
    await t.say("two");
    expect(t.reasons()).toEqual(["start"]);
    expect(t.h.reply(t.id)?.body).toMatchObject({ text: "Still a.", model: "model-a" });
    expect(t.second.requests).toEqual([]);
  });

  it("is refused a message that only the larger of the two windows would take", async () => {
    const t = await make();
    await t.say("one");
    const text = "word ".repeat(4500);
    t.choose(t.two);
    await expect(t.say(text)).rejects.toThrow(/too long for this model's window of 8192/);
    t.choose(t.one);
    await t.say(text);
    expect(t.asked).toEqual(["model-a reply", "model-a reply"]);
  });
});

describe("whether a model can write a summary", () => {
  it("is so when its program lists its models, or does not list them but names were entered by hand", async () => {
    const t = await make();
    const { connections } = t.h;
    expect(await connections.answers("ada", t.two)).toBe(true);
    const { fetch } = t.second;
    Object.assign(t.second, { fetch: async (url: string, init: never) => (new URL(url).pathname === "/v1/models" && !t.second.away ? new Response("", { status: 404 }) : fetch(url, init)) });
    expect(await connections.answers("ada", t.two)).toBe(false);
    const save = (enabled: boolean) => connections.save("ada", "shared", { id: t.two.connectionId, name: "Other", kind: "llamacpp", address: "http://other:1", enabled, custom: { apiPath: "", modelNames: ["model-b"], contextSize: null, extraBody: {} } });
    save(true);
    expect(await connections.answers("ada", t.two)).toBe(true);
    save(false);
    expect(await connections.answers("ada", t.two)).toBe(false);
    save(true);
    t.second.away = true;
    expect(await connections.answers("ada", t.two)).toBe(false);
    connections.delete("ada", t.two.connectionId);
    expect(await connections.answers("ada", t.two)).toBe(false);
  });

  it("is not so when it takes longer than five seconds", async () => {
    const t = await make();
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    try {
      t.second.listingMs = 60_000;
      const answer = t.h.connections.answers("ada", t.two);
      await vi.advanceTimersByTimeAsync(5000);
      expect(await answer).toBe(false);
    } finally { vi.useRealTimers(); }
  });
});

describe("the beginning of a conversation", () => {
  it("is made anew once when the instructions changed and another model was chosen", async () => {
    const t = await make();
    await t.say("one");
    writeUserSettings(t.h.ada.db, { instructions: "Be brief." });
    t.choose(t.two);
    await t.say("two");
    await t.say("three");
    expect(t.reasons()).toEqual(["start", "model"]);
    expect(String(t.second.requests[0]?.messages[0]?.content)).toContain("Be brief.");
  });

  it("is made anew for changed instructions without a choice, as ever", async () => {
    const t = await make();
    await t.say("one");
    writeUserSettings(t.h.ada.db, { instructions: "Be brief." });
    await t.say("two");
    expect(t.reasons()).toEqual(["start", "instructions"]);
  });

  it("is written together with the model or not at all, and no page hears of half a change", async () => {
    const t = await make();
    await t.say("one");
    t.choose(t.two);
    t.h.pushed.length = 0;
    const { update } = t.h.ada.conversations;
    vi.spyOn(t.h.ada.conversations, "update").mockImplementation((id, change, touch) => {
      if (change.model) throw new Error("The disk is full.");
      return update.call(t.h.ada.conversations, id, change, touch);
    });
    await t.say("two");
    expect(t.reasons()).toEqual(["start"]);
    expect(t.now()).toEqual({ model: "model-a", next: "model-b" });
    expect(t.h.pushed.some((event) => event.type === "conversation.event" && event.event.kind === "prefix")).toBe(false);
    expect(t.h.ada.db.get("SELECT count(*) AS count FROM prefixes")?.count).toBe(1);
    vi.restoreAllMocks();
    await t.say("three");
    expect(t.reasons()).toEqual(["start", "model"]);
    expect(t.h.reply(t.id)?.body).toMatchObject({ text: "From b." });
  });
});

describe("the model shown beside the message box", () => {
  /** One message each to the first and to the second model. */
  const changed = async () => { const t = await make(); const first = await t.say("one"); t.choose(t.two); await t.say("two"); t.asked.length = 0; return { t, first }; };

  it("answers an edited message from before the change", async () => {
    const { t, first } = await changed();
    await t.edit("one, edited", first.parentId);
    expect(t.asked).toEqual(["model-b reply"]);
    expect(t.now()).toEqual({ model: "model-b", next: null });
    expect(t.begun()).toMatchObject([{ reason: "start", model: t.one }, { reason: "model", model: t.two, from: t.one }]);
    // Also where nothing stands before it.
    await t.edit("from nothing", null);
    expect(t.begun()).toMatchObject([{ reason: "start", model: t.two }]);
    expect(t.asked).toEqual(["model-b reply", "model-b reply"]);
  });

  it("answers again a message from before the change, unless another one is named", async () => {
    const { t, first } = await changed();
    await t.again(first.id);
    expect(t.asked).toEqual(["model-b reply"]);
    await t.again(first.id, t.one);
    expect(t.asked).toEqual(["model-b reply", "model-a reply"]);
    expect(t.now()).toEqual({ model: "model-a", next: null });
    // It is the one of that beginning, so none is made.
    expect(t.reasons()).toEqual(["start"]);
  });

  it("answers after the conversation was taken back to before the change", async () => {
    const { t, first } = await changed();
    const services = { engine: t.h.engine, bus: t.h.bus } as never;
    const rewind = (eventId: string) => workspaceHandlers["changes.rewind"]?.run({ conversationId: t.id, eventId, what: "conversation" }, { space: t.h.ada } as never, services);
    await rewind(first.id);
    expect(t.now()).toEqual({ model: "model-a", next: "model-b" });
    await t.say("once more");
    expect(t.asked).toEqual(["model-b reply"]);
    expect(t.now()).toEqual({ model: "model-b", next: null });
  });

  it("is what it was after an edit that was refused, and nothing is begun anew", async () => {
    const { t, first } = await changed();
    const before = { head: t.h.ada.conversations.head(t.id), ...t.now() };
    await expect(t.edit("long ".repeat(60_000), first.parentId)).rejects.toThrow(/too long/);
    expect({ head: t.h.ada.conversations.head(t.id), ...t.now() }).toEqual(before);
    const count = t.reasons().length;
    await t.say("three");
    expect(t.reasons()).toHaveLength(count);
    // A choice that was open stays open.
    t.choose(t.one);
    await expect(t.edit("long ".repeat(60_000), first.parentId)).rejects.toThrow(/too long/);
    expect(t.now()).toEqual({ model: "model-b", next: "model-a" });
  });

  it("is that of another branch once the person looks at it, and a choice of the same one ends", async () => {
    const { t, first } = await changed();
    const reply = t.path().find((event) => event.kind === "assistant")?.id as string;
    const tip = t.h.ada.conversations.head(t.id) as string;
    await t.again(first.id, t.one);
    const third = t.h.ada.conversations.head(t.id) as string;
    t.choose(t.two);
    t.h.engine.selectBranch(t.h.ada, t.id, tip);
    expect(t.now()).toEqual({ model: "model-b", next: null });
    t.h.engine.selectBranch(t.h.ada, t.id, third);
    expect(t.now()).toEqual({ model: "model-a", next: null });
    expect(reply).not.toBe(third);
  });
});

describe("pictures in the history", () => {
  const holder = (event: ConversationEvent | undefined) => (event?.kind === "prefix" ? event.body.reason : undefined);
  const setUp = async (more: Parameters<typeof make>[0] = {}) => {
    const t = await make(more);
    t.h.connections.updateModel("ada", t.one, { vision: true });
    const picture = await t.files.add(t.h.ada, t.id, "cat.png", false, png(100, 60));
    return { t, picture };
  };

  it("are named to a model that cannot see and shown again to one that can, and the person reads how many", async () => {
    const { t, picture } = await setUp();
    await t.send("look", [picture]);
    const before = t.path();
    const first = t.h.model.requests.at(-1);
    expect(picturesIn(first)).toBe(1);
    t.choose(t.two);
    expect(t.use().next).toMatchObject({ pictures: 1 });
    await t.say("and now?");
    expect(picturesIn(t.second.requests.at(-1))).toBe(0);
    expect(JSON.stringify(t.second.requests.at(-1)?.messages)).toContain("[The user attached cat.png, a picture that you cannot be shown.");
    t.choose(t.one);
    expect(t.use().next).toMatchObject({ pictures: 0 });
    await t.say("back again");
    await t.say("and on");
    expect(t.reasons()).toEqual(["start", "model", "model"]);
    const [back, on] = t.h.model.requests.slice(-2);
    expect(picturesIn(back)).toBe(1);
    // What it had before comes first again, and then only more is added.
    expect(texts(back).slice(0, first?.messages.length)).toEqual(texts(first));
    expect(texts(on).slice(0, back?.messages.length)).toEqual(texts(back));
    expect(t.path().slice(0, before.length)).toEqual(before);
  });

  it("that the other program refused are shown again to the model that has seen them", async () => {
    const { t, picture } = await setUp({ b: (request) => (picturesIn(request) ? { error: { status: 400, message: "no images" } } : { text: "From b." }) });
    // Said to see by mistake.
    t.h.connections.updateModel("ada", t.two, { vision: true });
    await t.send("look", [picture]);
    t.choose(t.two);
    await t.say("and now?");
    expect(t.second.requests.map(picturesIn)).toEqual([1, 0]);
    t.choose(t.one);
    await t.say("back again");
    const back = t.h.model.requests.at(-1);
    expect(picturesIn(back)).toBe(1);
    expect(JSON.stringify(back?.messages)).not.toContain("did not accept");
    await t.say("on");
    expect(texts(t.h.model.requests.at(-1)).slice(0, back?.messages.length)).toEqual(texts(back));
    // Once more to the other one, which is not tried again.
    t.choose(t.two);
    await t.say("over to you");
    expect(t.second.requests.map(picturesIn)).toEqual([1, 0, 0]);
  });

  it("that a tool showed are named to a model that cannot see and shown again to one that can", async () => {
    let read = async (): Promise<string[]> => [];
    const look = defineTool({ name: "look", description: "Looks.", kinds: ["chat"], parameters: z.object({}), run: async () => ({ text: "seen", summary: "looked", detail: { toModel: await read() } }) });
    let calls = 1;
    const { t } = await setUp({ a: () => (calls-- > 0 ? { calls: [{ name: "look", args: {} }] } : { text: "From a." }), hooks: { tools: () => [look], recorded: (space, id, event) => t.h.spaces.made.recorded(space, id, event) } });
    t.h.connectFiles({} as never);
    read = async () => {
      const kept = await t.h.spaces.made.keep(t.h.ada, t.id, { name: "chart.png", bytes: png(100, 60), eventId: null, place: "tool" });
      const said = await t.h.spaces.pictures.forModel(t.h.ada, t.id, kept.id, new AbortController().signal);
      return said.ok ? [kept.id] : [];
    };
    await t.say("look at the chart");
    const before = t.path();
    const first = t.h.model.requests.at(-1);
    expect(picturesIn(first)).toBe(1);
    t.choose(t.two);
    expect(t.use().next).toMatchObject({ pictures: 1 });
    await t.say("and now?");
    await t.say("and then?");
    expect(t.second.requests.map(picturesIn)).toEqual([0, 0]);
    const [told, later] = t.second.requests;
    expect(JSON.stringify(told?.messages)).toContain("[Pictures from the results above that you cannot be shown: chart.png.]");
    expect(texts(later).slice(0, told?.messages.length)).toEqual(texts(told));
    t.choose(t.one);
    await t.say("back again");
    const back = t.h.model.requests.at(-1);
    expect(picturesIn(back)).toBe(1);
    expect(texts(back).slice(0, first?.messages.length)).toEqual(texts(first));
    expect(t.reasons()).toEqual(["start", "model", "model"]);
    expect(t.path().slice(0, before.length)).toEqual(before);
  });

  it("added while a choice is open are judged by the chosen model, and so are long files", async () => {
    const { t } = await setUp();
    await t.say("one");
    const add = (name: string, bytes: Buffer) => t.files.add(t.h.ada, t.id, name, false, bytes);
    const text = Buffer.from("word ".repeat(1500));
    expect([(await add("a.png", png(10, 10))).delivery, (await add("a.txt", text)).delivery]).toEqual(["image", "text"]);
    t.choose(t.two);
    expect([(await add("b.png", png(10, 10))).delivery, (await add("b.txt", text)).delivery]).toEqual(["unreadable", "stored"]);
  });

  it("make one beginning when the setting changes and another model is chosen at the same time", async () => {
    const { t, picture } = await setUp();
    await t.send("look", [picture]);
    t.h.connections.updateModel("ada", t.one, { vision: false });
    t.h.connections.updateModel("ada", t.two, { vision: true });
    t.choose(t.two);
    await t.say("and now?");
    expect(t.path().map(holder).filter(Boolean)).toEqual(["start", "model"]);
    expect(picturesIn(t.second.requests.at(-1))).toBe(1);
  });
});

describe("who gets the next request", () => {
  it("is both models while a choice is open, with the smaller window and the tools of the one to come", async () => {
    const t = await make();
    await t.say("one");
    expect(t.h.engine.answering(t.h.ada, t.id)).toEqual({ models: [t.one], window: 32_768, callsTools: true });
    t.h.connections.updateModel("ada", t.two, { tools: false });
    t.choose(t.two);
    expect(t.h.engine.answering(t.h.ada, t.id)).toEqual({ models: [t.one, t.two], window: 8192, callsTools: false });
    await t.say("two");
    expect(t.h.engine.answering(t.h.ada, t.id)).toEqual({ models: [t.two], window: 8192, callsTools: false });
  });
});

describe("what goes on from a conversation", () => {
  it("takes the open choice along: a copy has it too, and agent work begins with it", async () => {
    const t = await make();
    await t.say("one");
    t.choose(t.two);
    const fork = await forkConversation(t.h.ada, t.id, async () => () => {});
    expect(fork).toMatchObject({ model: t.one, nextModel: t.two });
    await t.h.say(fork.id, "two");
    expect(t.asked).toEqual(["model-a reply", "model-b reply"]);
    const services = { engine: t.h.engine, bus: t.h.bus, workspaceManager: { folder: () => "/none" }, settings: () => ({ web: {} }) } as never;
    const agent = await workspaceHandlers["conversations.continueAsAgent"]?.run({ id: t.id, workspaceId: "w" }, { space: t.h.ada } as never, services);
    expect(agent).toMatchObject({ kind: "agent", model: t.two, nextModel: null });
    expect(t.asked.at(-1)).toBe("model-a summary");
  });
});

describe("a job", () => {
  const usual = { apiPath: "", modelNames: [], contextSize: null, extraBody: {} };
  const working = { text: "Still at it. ".repeat(3000), delayMs: 20 };
  async function withJobs(a: Script) {
    let jobs: Jobs | undefined;
    const t = await make({ a, b: () => working, hooks: { recorded: (space, id, event) => jobs?.recorded(space, id, event) } });
    const made = new Jobs({
      spaces: t.h.spaces, engine: t.h.engine, userIds: () => ["ada"], push: () => undefined, log: (line) => t.h.log.push(line),
      settings: () => ({ limits: { turns: 40, minutes: 240, runningJobs: 3 } }) as never, workspaceExists: () => true, place: placeOn(t.h.connections),
      createConversation: (space, input) => t.h.create({ kind: "agent", workspaceId: input.workspaceId, window: "agent", mode: input.mode, model: input.model ?? t.one }, space),
    });
    jobs = made;
    made.start();
    const create = (title: string, model = t.one) => made.create(t.h.ada, { kind: "agent", prompt: title, title, workspaceId: "w", mode: "ask", model });
    const running = () => made.list(t.h.ada).filter((job) => job.state === "running").map((job) => job.title).sort();
    return { t, jobs: made, create, running, close: async () => { made.close(); await t.h.engine.stopAll(); } };
  }

  it("leaves its place on the first machine to the next one as soon as it has changed over", async () => {
    let answer = false;
    const { t, create, running, close } = await withJobs((request) => (JSON.stringify(request.messages).includes("first") ? { text: "Working. ".repeat(answer ? 1 : 40), delayMs: 5 } : working));
    try {
      const first = create("first");
      create("second");
      expect(running()).toEqual(["first"]);
      await expect.poll(() => t.h.model.working.length).toBe(1);
      t.h.engine.chooseModel(t.h.ada, first.conversationId, t.two);
      answer = true;
      await t.h.engine.deliver(t.h.ada, first.conversationId, { text: "go on", attachments: [] });
      await expect.poll(() => running(), { timeout: 10_000 }).toEqual(["first", "second"]);
      expect(t.h.ada.conversation(first.conversationId)).toMatchObject({ model: t.two, nextModel: null });
      const stored = String(t.h.ada.db.get("SELECT body FROM jobs WHERE id = ?", first.id)?.body);
      for (const machine of ["fake:1", "other:1", t.one.connectionId, t.two.connectionId]) expect(stored).not.toContain(machine);
    } finally { await close(); }
  });

  it("counts for the chosen machine when it is resumed, and for both while a choice is open", async () => {
    const { t, jobs, create, running, close } = await withJobs(() => working);
    try {
      const first = create("first");
      await expect.poll(() => t.h.model.working.length).toBe(1);
      await jobs.pause(t.h.ada, first.id);
      const second = create("second");
      expect(running()).toEqual(["second"]);
      t.h.engine.chooseModel(t.h.ada, first.conversationId, t.two);
      jobs.resume(t.h.ada, first.id);
      expect(running()).toEqual(["first", "second"]);
      await expect.poll(() => t.second.working.length).toBe(1);
      expect(t.h.ada.conversation(first.conversationId)).toMatchObject({ model: t.two, nextModel: null });

      // The second one is about to move there too, so it holds a place on both machines.
      await jobs.cancel(t.h.ada, first.id);
      t.h.engine.chooseModel(t.h.ada, second.conversationId, t.two);
      create("third", t.two);
      create("fourth", t.one);
      expect(running()).toEqual(["second"]);
      t.h.engine.chooseModel(t.h.ada, second.conversationId, t.one);
      jobs.tick();
      expect(running()).toEqual(["second", "third"]);
    } finally { await close(); }
  });

  it("holds one place when the chosen model is on the same machine", async () => {
    const { t, jobs, create, running, close } = await withJobs(() => working);
    try {
      const { id, name, kind, address } = t.h.connection;
      t.h.connections.save("ada", "shared", { id, name, kind, address, enabled: true, custom: { ...usual, requestsAtOnce: 2 } });
      const first = create("first");
      t.h.engine.chooseModel(t.h.ada, first.conversationId, { ...t.one, model: "another" });
      create("second");
      expect(running()).toEqual(["first", "second"]);
      expect(jobs.list(t.h.ada)).toHaveLength(2);
    } finally { await close(); }
  });
});

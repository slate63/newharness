import type { Fetch } from "../../../packages/runtime/src/index.ts";
import { afterEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import type { FakeReply, FakeRequest } from "../../fixtures/fake-model.ts";
import { summaryMessages } from "../../../packages/core/src/conversation/summary-messages.ts";
import { characters, tokensFor } from "../../../packages/core/src/conversation/tokens.ts";
import { defineTool } from "../../../packages/core/src/tools/tool.ts";
import { createHarness } from "../../fixtures/harness.ts";

type Harness = Awaited<ReturnType<typeof createHarness>>;
afterEach(() => { vi.useRealTimers(); });
const minutes = (count: number) => vi.setSystemTime(Date.now() + count * 60_000);
const summarising = (request: FakeRequest) => JSON.stringify(request.messages.at(-1)).includes("about to be shortened");
const long = (request: FakeRequest): FakeReply => (summarising(request) ? { text: "Goal: go on." } : { text: "word ".repeat(3000) });
/** As the backends count here: by the same estimate as the core. */
const tokens = (request: FakeRequest) => tokensFor(characters(request.messages, request.tools), "fake-model");
const listed = (h: Harness) => h.connections.get("ada", h.connection.id).models.find((model) => model.id === "fake-model");
const compactions = (h: Harness, id: string) => h.ada.conversations.path(id).filter((event) => event.kind === "prefix" && event.body.reason === "compaction").length;
/** Answers some addresses in place of the fake model's own, and counts what is asked. */
function answers(h: Harness, replace: (path: string, body: string, port: string) => unknown) {
  const own = h.model.fetch;
  const asked: string[] = [];
  const fetch: Fetch = async (url, init) => {
    const { pathname, port } = new URL(url);
    asked.push(pathname);
    const answer = await replace(pathname, String(init?.body ?? ""), port);
    return answer === undefined ? own(url, init) : answer instanceof Response ? answer : Response.json(answer);
  };
  Object.assign(h.model, { fetch });
  return asked;
}

describe("a length that changes", () => {
  it("counts at once when it shrinks: the meter, the output limit, and a summary first instead of a failure", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    const h = await createHarness((request) => (tokens(request) > h.model.contextSize ? { error: { status: 400, message: "request exceeds the available context size" } } : long(request)));
    const { id } = h.create();
    for (let i = 0; i < 4; i++) await h.say(id, `message ${i}`);
    expect(h.engine.contextUse(h.ada, id)).toMatchObject({ window: 32_768 });
    expect(h.engine.contextUse(h.ada, id).used).toBeGreaterThan(12_000);
    expect(compactions(h, id)).toBe(0);
    const before = h.model.requests.length;
    h.model.contextSize = 8192;
    minutes(4);
    await h.say(id, "go on");
    expect(h.reply(id)?.body).toMatchObject({ finish: "stop" });
    expect(compactions(h, id)).toBe(1);
    const sent = h.model.requests.slice(before);
    // Nothing was refused on the way.
    expect(sent).toHaveLength(2);
    expect(Math.max(...sent.map(tokens))).toBeLessThan(8192);
    expect(sent.at(-1)?.max_tokens).toBe(2048);
    expect(h.engine.contextUse(h.ada, id)).toMatchObject({ window: 8192 });
    expect(listed(h)?.contextSize).toBe(8192);
    expect(h.pushed.find((event) => event.type === "conversation.context" && event.context.window === 8192)).toBeTruthy();
  });
  it("counts when it grows, without a new prefix", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    const h = await createHarness();
    h.model.contextSize = 8192;
    await h.connections.refresh("ada", h.connection.id);
    const { id } = h.create();
    expect(h.engine.contextUse(h.ada, id).window).toBe(8192);
    await h.say(id, "one");
    h.model.contextSize = 16_384;
    // A test by hand counts in conversations that are under way.
    await h.connections.refresh("ada", h.connection.id);
    expect(h.engine.contextUse(h.ada, id).window).toBe(16_384);
    h.model.contextSize = 65_536;
    minutes(4);
    await h.say(id, "two");
    expect(h.engine.contextUse(h.ada, id).window).toBe(65_536);
    expect(h.model.requests.map((request) => request.max_tokens)).toEqual([2048, 8192]);
    expect(h.model.requests[1]?.messages.slice(0, 2)).toEqual(h.model.requests[0]?.messages);
    expect(h.ada.conversations.path(id).filter((event) => event.kind === "prefix")).toHaveLength(1);
  });
  it.each(["chat", "agent"] as const)("is used in full in a %s, however large, and only guessed when the program says nothing", async (kind) => {
    vi.useFakeTimers({ toFake: ["Date"] });
    const h = await createHarness((request) => (request.messages.length < 4 ? { calls: [{ name: "flood", args: {} }] } : { text: "done" }), {
      tools: () => [defineTool({ name: "flood", description: "x", kinds: ["chat", "agent"], parameters: z.object({}), run: async () => ({ text: "word ".repeat(100_000), summary: "flood" }) })],
      spill: async () => "/spill/x",
    });
    h.model.contextSize = 262_144;
    await h.connections.refresh("ada", h.connection.id);
    const { id } = h.create({ kind, window: kind });
    expect(h.engine.contextUse(h.ada, id)).toMatchObject({ window: 262_144, assumed: false });
    await h.say(id, "one");
    expect(h.engine.contextUse(h.ada, id)).toMatchObject({ window: 262_144, compactAt: 262_144 * 0.8, assumed: false });
    // A hosted model refuses to be asked for a longer reply than it can give, so that does not grow along; nor does one tool's result.
    expect(h.model.requests[0]?.max_tokens).toBe(kind === "chat" ? 8192 : 16_384);
    expect(h.engine.contextUse(h.ada, id).used).toBeLessThan(30_000);
    const silent = await createHarness();
    silent.model.contextSize = undefined as never;
    silent.connections.updateModel("ada", silent.ref, { contextSize: null });
    expect(silent.engine.contextUse(silent.ada, silent.create({ kind, window: kind }).id)).toMatchObject({ window: kind === "chat" ? 32_768 : 65_536, assumed: true });
  });
  it("is asked again only after a few minutes", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    const h = await createHarness();
    const asked = answers(h, () => undefined);
    const { id } = h.create();
    for (let i = 0; i < 3; i++) await h.say(id, `message ${i}`);
    expect(asked.filter((path) => path === "/props")).toHaveLength(0);
    minutes(4);
    for (let i = 0; i < 3; i++) await h.say(id, `message ${i}`);
    expect(asked.filter((path) => path === "/props")).toHaveLength(1);
  });
  it("refuses a length too small to work with, in words", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    const h = await createHarness();
    const { id } = h.create();
    await h.say(id, "one");
    h.model.contextSize = 2048;
    minutes(4);
    await h.say(id, "two");
    expect(h.reply(id)?.body).toMatchObject({ finish: "failed", problem: expect.stringContaining("only 2048 tokens") });
  });
  it.each(["does not answer", "fails", "hangs"])("neither fails nor holds up a turn when the program %s", async (how) => {
    vi.useFakeTimers({ toFake: ["Date"] });
    const h = await createHarness();
    const { id } = h.create();
    await h.say(id, "one");
    answers(h, (path) => (path !== "/props" && path !== "/v1/models" ? undefined : how === "hangs" ? new Promise(() => undefined) : how === "fails" ? new Response("no", { status: 500 }) : Promise.reject(new Error("closed"))));
    minutes(4);
    const from = performance.now();
    await h.say(id, "two");
    expect(performance.now() - from).toBeLessThan(2500);
    expect(h.reply(id)?.body).toMatchObject({ text: "Hello.", finish: "stop" });
    expect(h.engine.contextUse(h.ada, id).window).toBe(32_768);
    expect(listed(h)?.contextSize).toBe(32_768);
  });
});

describe("a model that is not loaded", () => {
  it("is known by its maximum only, and asked again right after the first reply", async () => {
    const h = await createHarness();
    let loaded: { name: string; context_length: number }[] = [];
    answers(h, (path) => {
      if (path === "/api/ps") return { models: loaded };
      if (path === "/api/show") return { model_info: { "general.architecture": "x", "x.context_length": 131_072 } };
      if (path === "/v1/chat/completions") loaded = [{ name: "fake-model:latest", context_length: 8192 }];
      return undefined;
    });
    h.connections.save("ada", "shared", { id: h.connection.id, name: "Fake", kind: "ollama", address: "http://fake:2", enabled: true });
    await h.connections.refresh("ada", h.connection.id);
    expect(listed(h)).toMatchObject({ contextSize: null, contextMaximum: 131_072 });
    const { id } = h.create();
    await h.say(id, "one");
    expect(h.model.requests[0]?.max_tokens).toBe(8192);
    await expect.poll(() => listed(h)).toMatchObject({ contextSize: 8192, contextMaximum: 131_072 });
    await expect.poll(() => h.pushed.findLast((event) => event.type === "conversation.context")).toMatchObject({ context: { window: 8192 } });
    await h.say(id, "two");
    expect(h.model.requests[1]?.max_tokens).toBe(2048);
    // Unloaded after a pause, it keeps the length it had, which is the best guess for the next time.
    loaded = [];
    await h.connections.refresh("ada", h.connection.id);
    expect(listed(h)).toMatchObject({ contextSize: 8192, contextMaximum: 131_072 });
  });
  it("is noticed when it is loaded elsewhere, without a message or a test", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    const h = await createHarness();
    let size: number | undefined;
    // As LM Studio answers.
    const asked = answers(h, (path) => (path === "/api/v1/models" ? { models: [{ key: "fake-model", loaded_instances: size ? [{ id: "fake-model", config: { context_length: size } }] : [], max_context_length: 262_144 }] } : path === "/props" ? { error: "Unexpected endpoint" } : undefined));
    h.connections.save("ada", "shared", { id: h.connection.id, name: "Fake", kind: "openai", address: "http://fake:3", enabled: true });
    await h.connections.refresh("ada", h.connection.id);
    const { id } = h.create();
    expect(h.engine.contextUse(h.ada, id)).toMatchObject({ window: 32_768, assumed: true });
    size = 262_144;
    await h.connections.checkLengths("ada", h.connection.id, "fake-model");
    expect(h.engine.contextUse(h.ada, id)).toMatchObject({ window: 262_144, assumed: false });
    // Many pages can ask at once.
    asked.length = 0;
    await h.connections.checkLengths("ada", h.connection.id, "fake-model");
    expect(asked).toEqual([]);
    // For a whole list, and loaded again with another length.
    size = 65_536;
    minutes(1);
    await h.connections.checkLengths("ada", h.connection.id);
    expect(listed(h)).toMatchObject({ contextSize: 65_536, contextMaximum: 262_144 });
    // Unloaded, or without an answer, it stays.
    size = undefined;
    minutes(1);
    await h.connections.checkLengths("ada", h.connection.id);
    Object.assign(h.model, { fetch: async () => { throw new Error("nobody there"); } });
    minutes(1);
    await h.connections.checkLengths("ada", h.connection.id);
    await h.connections.checkLengths("ada", h.connection.id, "fake-model");
    expect(listed(h)).toMatchObject({ contextSize: 65_536, contextMaximum: 262_144 });
  });
  it("is noticed for each connection, also when two lead to the same program", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    const h = await createHarness();
    const own = h.connections.save("ada", "personal", { name: "Mine", kind: "llamacpp", address: "http://fake:1", enabled: true });
    await h.connections.refresh("ada", own.id);
    h.model.contextSize = 8192;
    minutes(1);
    for (const id of [h.connection.id, own.id]) await h.connections.checkLengths("ada", id);
    for (const id of [h.connection.id, own.id]) expect(h.connections.lengthOf("ada", { connectionId: id, model: "fake-model" })?.size).toBe(8192);
    // Nor does what the first was told keep a turn on the second from asking.
    h.model.contextSize = 16_384;
    minutes(4);
    await h.connections.checkLengths("ada", h.connection.id);
    expect(await h.connections.learnContextSize("ada", await h.connections.resolve("ada", { connectionId: own.id, model: "fake-model" }))).toBe(16_384);
  });
  it("is known to be the wrong one to ask about once another model answers", async () => {
    const h = await createHarness();
    const { id } = h.create();
    expect(h.engine.contextUse(h.ada, id).model).toEqual(h.ref);
    await h.say(id, "one");
    const other = { ...h.ref, model: "other" };
    await h.engine.regenerate(h.ada, id, h.ada.conversations.path(id).findLast((event) => event.kind === "user")?.id as string, other);
    await expect.poll(() => h.engine.contextUse(h.ada, id).model).toEqual(other);
    expect(h.ada.conversation(id).model).toEqual(other);
    await expect.poll(() => h.reply(id)?.body.model).toBe("other");
  });
  it.each(["fake-model", undefined])("is not worth asking about again when its program answers without any length (%s)", async (only) => {
    vi.useFakeTimers({ toFake: ["Date"] });
    const h = await createHarness();
    let answer: () => unknown = () => ({ data: [{ id: "fake-model" }] });
    answers(h, (path) => (path === "/v1/models" ? answer() : new Response("", { status: 404 })));
    h.connections.save("ada", "shared", { id: h.connection.id, name: "Fake", kind: "openai", address: "http://fake:5", enabled: true });
    await h.connections.refresh("ada", h.connection.id);
    const check = () => { minutes(1); return h.connections.checkLengths("ada", h.connection.id, only); };
    expect(await check()).toBe(true);
    // Asked too soon, it goes by the last answer.
    expect(await h.connections.checkLengths("ada", h.connection.id, only)).toBe(true);
    // One that is busy or gone may still say, and so may one that gives a maximum.
    answer = () => new Response("", { status: 503 });
    expect(await check()).toBe(false);
    answer = () => { throw new Error("nobody there"); };
    expect(await check()).toBe(false);
    answer = () => ({ data: [{ id: "fake-model", max_context_length: 8192 }] });
    expect(await check()).toBe(false);
  });
  it("counts for a message sent soon after it was loaded", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    const h = await createHarness();
    let loaded: object[] = [];
    answers(h, (path) => (path === "/api/v1/models" ? { models: [{ key: "fake-model", loaded_instances: loaded, max_context_length: 262_144 }] } : path === "/props" ? { error: "Unexpected endpoint" } : undefined));
    h.connections.save("ada", "shared", { id: h.connection.id, name: "Fake", kind: "lmstudio", address: "http://fake:4", enabled: true });
    await h.connections.refresh("ada", h.connection.id);
    loaded = [{ id: "fake-model", config: { context_length: 8192 } }];
    vi.setSystemTime(Date.now() + 15_000);
    await h.say(h.create().id, "one");
    expect(h.model.requests[0]?.max_tokens).toBe(2048);
  });
  it("is assumed to take no more than its maximum", async () => {
    const h = await createHarness();
    answers(h, (path) => (path === "/api/ps" ? { models: [] } : path === "/api/show" ? { model_info: { "general.architecture": "x", "x.context_length": 8192 } } : undefined));
    h.connections.save("ada", "shared", { id: h.connection.id, name: "Fake", kind: "ollama", address: "http://fake:2", enabled: true });
    await h.connections.refresh("ada", h.connection.id);
    const { id } = h.create();
    await h.say(id, "one");
    expect(h.engine.contextUse(h.ada, id).window).toBe(8192);
  });
});

describe("a program like LM Studio, which answers to names it does not list", () => {
  const gemma = "google/gemma-4-12b";
  const glm = "zai-org/glm-4.7-flash";
  const custom = (...modelNames: string[]) => ({ apiPath: "", modelNames, contextSize: null, extraBody: {} });
  /** Its three addresses, and replies that name the model that really answers. */
  async function lmStudio(kind: "ollama" | "openai" | "lmstudio", names: string[], inUse: Record<string, number>) {
    const h = await createHarness();
    /** `busy`: its own address gives no answer. `hold`: the next question there waits. `identifier`: what a loaded model is called in replies. */
    const state: { inUse: Record<string, number>; answers: string; busy?: boolean; hold?: Promise<void> | undefined; identifier?: string } = { inUse, answers: gemma };
    const plain = h.model.fetch;
    const asked = answers(h, async (path, body, port) => {
      if (path === "/v1/models") return { data: [gemma, glm].map((id) => ({ id, object: "model" })) };
      if (path === "/api/v1/models") {
        const [loaded, busy, hold] = [port === "9" ? { [gemma]: 8192 } : state.inUse, state.busy, state.hold];
        state.hold = undefined;
        await hold;
        if (busy) return new Response("busy", { status: 503 });
        return { models: [gemma, glm].map((key) => ({ type: "llm", key, loaded_instances: loaded[key] ? [{ id: state.identifier ?? key, config: { context_length: loaded[key] } }] : [], max_context_length: 262_144 })) };
      }
      if (path !== "/v1/chat/completions") return { error: "Unexpected endpoint or method." };
      return plain(`http://fake${path}`, { body }).then(async (reply) => new Response((await reply.text()).replaceAll("data: {", `data: {"model":"${state.answers}",`), { headers: { "content-type": "text/event-stream" } }));
    });
    h.connections.save("ada", "shared", { id: h.connection.id, name: "Fake", kind, address: "http://fake:7", enabled: true, custom: custom(...names) });
    await h.connections.refresh("ada", h.connection.id);
    const model = (id: string) => h.connections.get("ada", h.connection.id).models.find((each) => each.id === id);
    const chat = (id: string) => h.create({ model: { connectionId: h.connection.id, model: id } }).id;
    return { h, state, asked, model, chat };
  }
  it.each(["ollama", "openai", "lmstudio"] as const)("has its length found with a short name and a connection that says %s", async (kind) => {
    const { h, model, chat } = await lmStudio(kind, ["gemma-4-12b"], { [gemma]: 100_000 });
    expect(model(gemma)).toMatchObject({ contextSize: 100_000, contextMaximum: 262_144, listedAs: null });
    expect(model("gemma-4-12b")).toMatchObject({ contextSize: 100_000, contextMaximum: 262_144, listedAs: gemma });
    expect(h.engine.contextUse(h.ada, chat("gemma-4-12b"))).toMatchObject({ window: 100_000, assumed: false });
  });
  it("has it found from a reply, when nothing but that says which model answers", async () => {
    const { h, state, asked, model, chat } = await lmStudio("openai", ["house-model"], { [gemma]: 100_000, [glm]: 8192 });
    expect(model("house-model")).toMatchObject({ contextSize: null, listedAs: null });
    const id = chat("house-model");
    expect(h.engine.contextUse(h.ada, id)).toMatchObject({ window: 32_768, assumed: true });
    await h.say(id, "one");
    await expect.poll(() => model("house-model")).toMatchObject({ contextSize: 100_000, listedAs: gemma });
    await expect.poll(() => h.pushed.findLast((event) => event.type === "conversation.context")).toMatchObject({ context: { window: 100_000, assumed: false } });
    // It stays known after a test, and nothing is asked about while the same model answers.
    await h.connections.refresh("ada", h.connection.id);
    expect(model("house-model")).toMatchObject({ contextSize: 100_000, listedAs: gemma });
    asked.length = 0;
    await h.say(id, "two");
    await h.say(id, "three");
    expect(asked.filter((path) => path !== "/v1/chat/completions")).toEqual([]);
    // Another one is loaded in the program, and answers to the same name.
    state.answers = glm;
    await h.say(id, "four");
    await expect.poll(() => model("house-model")).toMatchObject({ contextSize: 8192, listedAs: glm });
    expect(h.engine.contextUse(h.ada, id).window).toBe(8192);
  });
  it("does not give the length of one model to another", async () => {
    const { h, state, model } = await lmStudio("openai", ["house-model"], { [gemma]: 100_000 });
    expect(model("house-model")).toMatchObject({ contextSize: 100_000, listedAs: gemma });
    state.inUse = {};
    await h.connections.refresh("ada", h.connection.id);
    // Only unloaded: most likely it is loaded the same way again.
    expect(model("house-model")).toMatchObject({ contextSize: 100_000, listedAs: gemma });
    await h.connections.learnAfterReply("ada", await h.connections.resolve("ada", { connectionId: h.connection.id, model: "house-model" }), glm);
    expect(model("house-model")).toMatchObject({ contextSize: null, contextMaximum: 262_144, listedAs: glm });
  });
  it("is not asked again and again when a reply names something that is on no list", async () => {
    const { h, state, asked, model, chat } = await lmStudio("openai", ["house-model"], { [gemma]: 100_000, [glm]: 8192 });
    state.answers = "/models/house.gguf";
    const id = chat("house-model");
    await h.say(id, "one");
    await expect.poll(() => asked.filter((path) => path === "/v1/models").length).toBeGreaterThan(1);
    await new Promise((resolve) => setTimeout(resolve, 20));
    asked.length = 0;
    await h.say(id, "two");
    expect(asked.filter((path) => path !== "/v1/chat/completions")).toEqual([]);
    expect(model("house-model")).toMatchObject({ contextSize: null, listedAs: null });
  });
  describe("whose models take turns", () => {
    const switched = async (kind: "ollama" | "openai" | "lmstudio") => {
      vi.useFakeTimers({ toFake: ["Date"] });
      const studio = await lmStudio(kind, ["house-model"], { [gemma]: 100_000, [glm]: 8192 });
      const id = studio.chat("house-model");
      const reply = async (by: string, length: number) => { studio.state.answers = by; await studio.h.say(id, "go on"); await expect.poll(() => studio.model("house-model")).toMatchObject({ contextSize: length, listedAs: by }); };
      return { ...studio, id, reply };
    };
    // After some minutes the program is asked before a turn too, and not only after a reply.
    it.each((["ollama", "openai", "lmstudio"] as const).flatMap((kind) => [[kind, 0], [kind, 4]] as const))("has the right length each time, also when one was unloaded meanwhile (%s, %i minutes between)", async (kind, between) => {
      const { h, state, reply } = await switched(kind);
      await reply(glm, 8192);
      state.inUse = { [gemma]: 100_000 };
      minutes(between);
      await reply(gemma, 100_000);
      state.inUse = { [gemma]: 100_000, [glm]: 8192 };
      minutes(between);
      await reply(glm, 8192);
      minutes(between);
      await reply(gemma, 100_000);
      await reply(glm, 8192);
      expect(h.connections.lengthOf("ada", { connectionId: h.connection.id, model: "house-model" })?.size).toBe(8192);
    });
    it("is corrected by a later reply when the program was busy just after the switch", async () => {
      const { h, state, asked, id, model, reply } = await switched("lmstudio");
      await reply(gemma, 100_000);
      state.busy = true;
      state.answers = glm;
      await h.say(id, "one");
      await expect.poll(() => asked.at(-1)).toBe("/v1/models");
      // It is left in peace for a moment, not asked after every step.
      asked.length = 0;
      await h.say(id, "two");
      expect(asked).toEqual(["/v1/chat/completions"]);
      state.busy = false;
      minutes(2);
      await h.say(id, "three");
      await expect.poll(() => model("house-model")).toMatchObject({ contextSize: 8192, listedAs: glm });
    });
    it("is corrected when a page's slow question ends after that of a reply", async () => {
      const { h, state, reply } = await switched("lmstudio");
      await reply(gemma, 100_000);
      minutes(1);
      let answer = (): void => undefined;
      state.hold = new Promise((resolve) => { answer = resolve; });
      const page = h.connections.checkLengths("ada", h.connection.id);
      await expect.poll(() => state.hold === undefined).toBe(true);
      await reply(glm, 8192);
      answer();
      await page;
      await reply(glm, 8192);
    });
    it("is asked about once when several replies name the new one at the same time", async () => {
      const { h, asked, model, reply } = await switched("lmstudio");
      await reply(gemma, 100_000);
      asked.length = 0;
      const house = await h.connections.resolve("ada", { connectionId: h.connection.id, model: "house-model" });
      await Promise.all(Array.from({ length: 8 }, () => h.connections.learnAfterReply("ada", house, glm)));
      expect(asked.filter((path) => path === "/api/v1/models")).toHaveLength(1);
      expect(model("house-model")).toMatchObject({ contextSize: 8192, listedAs: glm });
    });
    it("does not have a question that waited put the old program's length on a changed connection", async () => {
      const { h, state, model, reply } = await switched("lmstudio");
      await reply(gemma, 100_000);
      const house = await h.connections.resolve("ada", { connectionId: h.connection.id, model: "house-model" });
      let answer = (): void => undefined;
      state.hold = new Promise((resolve) => { answer = resolve; });
      minutes(4);
      const turn = h.connections.learnContextSize("ada", house);
      await expect.poll(() => state.hold === undefined).toBe(true);
      const waiting = h.connections.learnAfterReply("ada", house, glm);
      h.connections.save("ada", "shared", { id: h.connection.id, name: "Fake", kind: "lmstudio", address: "http://fake:9", enabled: true, custom: custom("house-model") });
      await h.connections.refresh("ada", h.connection.id);
      expect(model("house-model")).toMatchObject({ contextSize: 8192, listedAs: gemma });
      answer();
      await Promise.all([turn, waiting]);
      expect(model("house-model")).toMatchObject({ contextSize: 8192, listedAs: gemma });
    });
  });
  it("is not asked after every reply when each names something else and no length is known", async () => {
    const h = await createHarness();
    const names = ["azure/one", "azure/two"];
    let turn = 0;
    const plain = h.model.fetch;
    const asked = answers(h, (path, body) => {
      if (path === "/v1/models") return { data: [{ id: "house" }] };
      if (path !== "/v1/chat/completions") return new Response("no", { status: 404 });
      const name = names[turn++ % names.length];
      return plain(`http://fake${path}`, { body }).then(async (reply) => new Response((await reply.text()).replaceAll("data: {", `data: {"model":"${name}",`), { headers: { "content-type": "text/event-stream" } }));
    });
    h.connections.save("ada", "shared", { id: h.connection.id, name: "Fake", kind: "openai", address: "http://fake:7", enabled: true, custom: custom() });
    await h.connections.refresh("ada", h.connection.id);
    const { id } = h.create({ model: { connectionId: h.connection.id, model: "house" } });
    for (const text of ["one", "two", "three"]) { await h.say(id, text); await new Promise((resolve) => setTimeout(resolve, 20)); }
    asked.length = 0;
    for (const text of ["four", "five", "six", "seven"]) { await h.say(id, text); await new Promise((resolve) => setTimeout(resolve, 20)); }
    expect(asked.filter((path) => path !== "/v1/chat/completions")).toEqual([]);
  });
  it("keeps its name and maximum through a refusal, and its length after a test", async () => {
    const { h, model, chat } = await lmStudio("openai", ["house-model"], { [gemma]: 100_000, [glm]: 8192 });
    await h.say(chat("house-model"), "one");
    await expect.poll(() => model("house-model")).toMatchObject({ contextSize: 100_000, contextMaximum: 262_144, listedAs: gemma });
    h.connections.learnFromRefusal("ada", await h.connections.resolve("ada", { connectionId: h.connection.id, model: "house-model" }), 10_000);
    expect(model("house-model")).toMatchObject({ contextSize: 10_000, contextMaximum: 262_144, listedAs: gemma });
    await h.connections.refresh("ada", h.connection.id);
    expect(model("house-model")).toMatchObject({ contextSize: 100_000, contextMaximum: 262_144, listedAs: gemma });
  });
  it("keeps the length of a model that was loaded under a name of its own when it is unloaded", async () => {
    const { h, state, model, chat } = await lmStudio("lmstudio", ["gemma-4-12b"], { [gemma]: 100_000 });
    state.identifier = "fast";
    state.answers = "fast";
    await h.connections.refresh("ada", h.connection.id);
    await h.say(chat("gemma-4-12b"), "one");
    await expect.poll(() => model("gemma-4-12b")).toMatchObject({ contextSize: 100_000, listedAs: gemma });
    state.inUse = {};
    await h.connections.refresh("ada", h.connection.id);
    expect(model("gemma-4-12b")).toMatchObject({ contextSize: 100_000, contextMaximum: 262_144, listedAs: gemma });
  });
  it("tells a test the length at once", async () => {
    const { h, model } = await lmStudio("ollama", ["house-model"], { [gemma]: 100_000, [glm]: 8192 });
    const tested = await h.connections.probe("ada", { connectionId: h.connection.id, model: "house-model" }, (_model, work) => work());
    expect(tested).toMatchObject({ tools: true, contextSize: 100_000, listedAs: gemma });
    expect(model("house-model")).toEqual(tested);
  });
  it("is checked for a page too when it cannot list its models", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    const h = await createHarness();
    let size: number | undefined;
    answers(h, (path) => (path === "/props" && size ? { default_generation_settings: { n_ctx: size } } : new Response("no", { status: 404 })));
    h.connections.save("ada", "shared", { id: h.connection.id, name: "Fake", kind: "openai", address: "http://fake:8", enabled: true, custom: custom("fake-model") });
    await h.connections.refresh("ada", h.connection.id);
    expect(listed(h)?.contextSize).toBeNull();
    size = 8192;
    minutes(61);
    await h.connections.checkLengths("ada", h.connection.id);
    expect(listed(h)?.contextSize).toBe(8192);
  });
});

describe("a refresh of the list", () => {
  const busy = () => new Response("busy", { status: 503 });
  it("keeps what is known when only the addresses for the length do not answer", async () => {
    const h = await createHarness();
    let answering = true;
    answers(h, (path) => (!path.startsWith("/api/") ? undefined : !answering ? busy() : path === "/api/ps" ? { models: [{ name: "fake-model:latest", context_length: 8192 }] } : { model_info: { "general.architecture": "x", "x.context_length": 131_072 } }));
    h.connections.save("ada", "shared", { id: h.connection.id, name: "Fake", kind: "ollama", address: "http://fake:2", enabled: true });
    await h.connections.refresh("ada", h.connection.id);
    expect(listed(h)).toMatchObject({ contextSize: 8192, contextMaximum: 131_072 });
    answering = false;
    await h.connections.refresh("ada", h.connection.id);
    expect(listed(h)).toMatchObject({ contextSize: 8192, contextMaximum: 131_072 });
    expect(h.engine.contextUse(h.ada, h.create().id).window).toBe(8192);
  });
  it("keeps it for a model named by hand when the list does not answer either", async () => {
    const h = await createHarness();
    const custom = { apiPath: "", modelNames: ["fake-model"], contextSize: null, extraBody: {} };
    h.connections.save("ada", "shared", { id: h.connection.id, name: "Fake", kind: "openai", address: "http://fake:1", enabled: true, custom });
    answers(h, (path) => (path === "/v1/models" ? busy() : new Response("no", { status: 404 })));
    await h.connections.refresh("ada", h.connection.id);
    expect(listed(h)?.contextSize).toBe(32_768);
  });
  it("forgets it when the program answers and no longer states one", async () => {
    const h = await createHarness();
    answers(h, (path) => (path === "/v1/models" ? { data: [{ id: "fake-model" }] } : new Response("no", { status: 404 })));
    await h.connections.refresh("ada", h.connection.id);
    expect(listed(h)).toMatchObject({ contextSize: null, contextMaximum: null });
  });
});

describe("a refusal that states the limit", () => {
  const strict = (limit: number, seen: FakeRequest[] = []) => (request: FakeRequest): FakeReply => {
    seen.push(request);
    return tokens(request) > limit ? { error: { status: 400, message: `This model's maximum context length is ${limit} tokens. However, you requested ${tokens(request)} tokens.` } } : long(request);
  };
  it("teaches the length, then summarises within it and tries once more", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    const h = await createHarness(strict(10_000));
    const { id } = h.create();
    for (let i = 0; i < 6; i++) { await h.say(id, `message ${i}`); expect(h.reply(id)?.body.finish).toBe("stop"); }
    expect(compactions(h, id)).toBeGreaterThan(0);
    expect(listed(h)?.contextSize).toBe(10_000);
    expect(h.engine.contextUse(h.ada, id).window).toBe(10_000);
    expect(h.model.requests.filter((request) => tokens(request) > 10_000)).toHaveLength(1);
    // The program goes on saying what was wrong before, so the refusal still counts.
    minutes(4);
    await h.say(id, "again");
    expect(listed(h)?.contextSize).toBe(10_000);
    // Until it says something else.
    h.model.contextSize = 9000;
    minutes(4);
    await h.say(id, "again");
    expect(listed(h)?.contextSize).toBe(9000);
  });
  it.each(["the program answers", "it is silent before the second", "it is silent after the second", "a refresh finds it busy"])("holds after a second refusal when %s", async (how) => {
    vi.useFakeTimers({ toFake: ["Date"] });
    const h = await createHarness();
    const model = await h.connections.resolve("ada", h.ref);
    let silent = false;
    answers(h, (path) => (silent && (path === "/props" || path === "/v1/models") ? (how.startsWith("a refresh") && path === "/v1/models" ? { data: [{ id: "fake-model" }] } : new Response("busy", { status: 503 })) : undefined));
    const ask = async (quiet = false) => { silent = quiet; minutes(6); const size = await h.connections.learnContextSize("ada", { ...model, endpoint: { ...model.endpoint, fetch: h.model.fetch } }); silent = false; return size; };
    h.connections.learnFromRefusal("ada", model, 10_000);
    expect(await ask(how.includes("before"))).toBe(10_000);
    h.connections.learnFromRefusal("ada", model, 9000);
    if (how.startsWith("a refresh")) { silent = true; await h.connections.refresh("ada", h.connection.id); }
    expect(await ask(how.includes("after"))).toBe(9000);
    expect(await ask()).toBe(9000);
    h.model.contextSize = 16_384;
    expect(await ask()).toBe(16_384);
  });
  it("does not replace a length set by hand, but the reply still comes", async () => {
    const h = await createHarness(strict(10_000));
    const custom = { apiPath: "", modelNames: [], contextSize: 30_000, extraBody: {} };
    h.connections.save("ada", "shared", { id: h.connection.id, name: "Fake", kind: "llamacpp", address: "http://fake:1", enabled: true, custom });
    const { id } = h.create();
    for (let i = 0; i < 4; i++) { await h.say(id, `message ${i}`); expect(h.reply(id)?.body.finish).toBe("stop"); }
    expect(compactions(h, id)).toBeGreaterThan(0);
    expect(listed(h)?.contextSize).toBe(30_000);
    expect(h.engine.contextUse(h.ada, id).window).toBe(30_000);
  });
  it("is tried only once more", async () => {
    const h = await createHarness((request) => (summarising(request) ? { text: "Goal: go on." } : { error: { status: 400, message: "maximum context length is 8192 tokens" } }));
    const { id } = h.create();
    await h.say(id, "one");
    expect(h.model.requests.filter((request) => !summarising(request))).toHaveLength(2);
    expect(h.reply(id)?.body).toMatchObject({ finish: "failed", problem: expect.stringContaining("no longer fits") });
  });
});

it("a length set by hand is not asked about at all", async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  const h = await createHarness();
  const custom = { apiPath: "", modelNames: [], contextSize: 12_000, extraBody: {} };
  h.connections.save("ada", "shared", { id: h.connection.id, name: "Fake", kind: "llamacpp", address: "http://fake:1", enabled: true, custom });
  const { id } = h.create();
  await h.say(id, "one");
  const asked = answers(h, () => undefined);
  minutes(10);
  await h.say(id, "two");
  expect(asked.filter((path) => path === "/props" || path === "/v1/models")).toEqual([]);
  expect(h.model.requests.at(-1)?.max_tokens).toBe(3000);
});

it("an agent's long results are shortened before the summary, when the model came back smaller", async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  const lookup = defineTool({ name: "lookup", description: "Looks something up.", kinds: ["chat"], parameters: z.object({ n: z.number() }), run: async ({ n }) => { if (n === 7) { h.model.contextSize = 6000; minutes(4); } return { text: `record ${n} ${"x".repeat(5000)}`, summary: `looked up ${n}` }; } });
  const h: Harness = await createHarness((request, index) => {
    if (tokens(request) > h.model.contextSize) return { error: { status: 400, message: "request exceeds the available context size" } };
    return summarising(request) ? { text: "Goal: go on." } : index < 8 ? { calls: [{ name: "lookup", args: { n: index } }] } : { text: "Done." };
  }, { tools: () => [lookup] });
  const { id } = h.create();
  await h.say(id, "look things up");
  expect(h.reply(id)?.body).toMatchObject({ text: "Done.", finish: "stop" });
  const summary = h.model.requests.find(summarising);
  expect(JSON.stringify(summary?.messages)).toContain("look things up");
  // Every result still follows its call.
  summary?.messages.forEach((message, index) => { if (message.role === "tool") expect(["assistant", "tool"]).toContain(summary.messages[index - 1]?.role); });
});

describe("the request for a summary", () => {
  const history = [{ role: "system" as const, content: "s" }, ...Array.from({ length: 10 }, (_, i) => ([{ role: "user" as const, content: `q${i} ${"y".repeat(2000)}` }, { role: "assistant" as const, content: "", tool_calls: [{ id: `${i}`, type: "function" as const, function: { name: "f", arguments: "{}" } }] }, { role: "tool" as const, tool_call_id: `${i}`, content: "z".repeat(2000) }])).flat()];
  it("leaves a history that fits exactly as it is", () => {
    const { messages, cut } = summaryMessages(history, "Sum up.", [], "m1", 1_000_000);
    expect(cut).toBe(false);
    expect(messages.slice(0, -1)).toEqual(history);
    expect(messages.at(-1)).toEqual({ role: "user", content: "Sum up." });
  });
  it.each([8000, 4000, 1500, 700])("fits %i tokens, keeps the newest, and never starts with a result", (room) => {
    const { messages, tokens: size, cut } = summaryMessages(history, "Sum up.", [], "m1", room);
    expect(cut).toBe(true);
    expect(size).toBeLessThanOrEqual(room);
    expect(messages[0]).toEqual(history[0]);
    expect(messages[1]?.role).toBe("user");
    expect(String(messages.at(-1)?.content)).toMatch(/Sum up\.$/);
  });
  it("shortens one message that is too long by itself, and keeps the request whole", () => {
    const { messages, tokens: size } = summaryMessages([{ role: "system", content: "s" }, { role: "user", content: "y".repeat(100_000) }], "Sum up.", [], "m1", 2000);
    expect(size).toBeLessThanOrEqual(2050);
    expect(String(messages.at(-1)?.content)).toMatch(/y\n\nSum up\.$/);
  });
});

describe("a length set by hand for one model", () => {
  it("wins over what the program says and over the connection's, and is given up again", async () => {
    const h = await createHarness();
    h.model.contextSize = 8192;
    await h.connections.refresh("ada", h.connection.id);
    expect(listed(h)).toMatchObject({ contextSize: 8192, contextByHand: null });
    const asked = answers(h, () => undefined);
    expect(h.connections.setLength("ada", h.ref, 100_000)).toMatchObject({ contextSize: 100_000, contextByHand: 100_000 });
    const { id } = h.create();
    expect(h.engine.contextUse(h.ada, id)).toMatchObject({ window: 100_000, assumed: false });
    // Nothing is asked for it, and an answer about the others does not replace it.
    await h.say(id, "one");
    expect(await h.connections.checkLengths("ada", h.connection.id, "fake-model", true)).toBe(false);
    expect(asked.filter((path) => path !== "/v1/chat/completions")).toEqual([]);
    await h.connections.refresh("ada", h.connection.id);
    expect(listed(h)).toMatchObject({ contextSize: 100_000, contextByHand: 100_000 });
    h.connections.save("ada", "shared", { id: h.connection.id, name: "Fake", kind: "llamacpp", address: "http://fake:1", enabled: true, custom: { apiPath: "", modelNames: [], contextSize: 4096, extraBody: {} } });
    expect(listed(h)?.contextSize).toBe(100_000);
    h.connections.save("ada", "shared", { id: h.connection.id, name: "Fake", kind: "llamacpp", address: "http://fake:1", enabled: true, custom: { apiPath: "", modelNames: [], contextSize: null, extraBody: {} } });
    // Given up: the program is asked at once.
    h.connections.setLength("ada", h.ref, null);
    await expect.poll(() => listed(h)).toMatchObject({ contextSize: 8192, contextByHand: null });
  });
});

describe("a gateway in front of the model program", () => {
  const model = "LM Studio/google/gemma-4-12b";
  const custom = { apiPath: "", modelNames: [], contextSize: null, extraBody: {}, programAddress: "http://studio:1234" };
  /** The gateway lists its own names and knows no lengths. The program behind it is at port 1234. */
  async function behindGateway() {
    const h = await createHarness();
    let loaded: object[] = [];
    const keys: (string | undefined)[] = [];
    const own = h.model.fetch;
    const asked: string[] = [];
    Object.assign(h.model, { fetch: (async (url, init) => {
      const { pathname, port } = new URL(url);
      asked.push(`${port}${pathname}`);
      if (port === "1234") {
        keys.push(init?.headers?.authorization);
        if (pathname === "/api/v1/models") return Response.json({ models: [{ type: "llm", key: "google/gemma-4-12b", loaded_instances: loaded, max_context_length: 262_144 }, { type: "llm", key: "google/gemma-4-12b-qat", loaded_instances: [], max_context_length: 131_072 }] });
        if (pathname === "/v1/models") return Response.json({ data: [{ id: "google/gemma-4-12b" }, { id: "google/gemma-4-12b-qat" }] });
        return Response.json({ error: "Unexpected endpoint or method." }, { status: 404 });
      }
      if (pathname === "/v1/models") return Response.json({ data: [{ id: model }, { id: "LM Studio/google/gemma-4-12b-qat" }] });
      if (pathname !== "/v1/chat/completions") return Response.json({ error: { message: "Route not found" } }, { status: 404 });
      return own(url, init);
    }) satisfies Fetch });
    h.connections.save("ada", "shared", { id: h.connection.id, name: "Gateway", kind: "openai", address: "http://gateway:4000", key: "secret-key", enabled: true, custom });
    await h.connections.refresh("ada", h.connection.id);
    const of = (name = model) => h.connections.get("ada", h.connection.id).models.find((each) => each.id === name);
    return { h, of, asked, keys, load: (length: number) => { loaded = [{ id: "google/gemma-4-12b", config: { context_length: length } }]; } };
  }
  it("has the length asked from the program itself, under the name it has there, and never sends it the gateway's key", async () => {
    const { h, of, keys, load } = await behindGateway();
    expect(of()).toMatchObject({ contextSize: null, contextMaximum: 262_144, listedAs: "google/gemma-4-12b" });
    expect(of("LM Studio/google/gemma-4-12b-qat")).toMatchObject({ contextSize: null, contextMaximum: 131_072 });
    load(100_000);
    // Asked by a person, so at once, however lately it was asked before.
    await h.connections.checkLengths("ada", h.connection.id, model, true);
    expect(of()).toMatchObject({ contextSize: 100_000, contextMaximum: 262_144 });
    expect(keys.length).toBeGreaterThan(0);
    expect(keys.every((key) => key === undefined)).toBe(true);
    expect(h.connections.addresses(["ada"]).toSorted()).toEqual(["gateway:4000", "studio:1234"]);
  });
  it("asks nothing there once the address is taken away", async () => {
    const { h, of, asked, load } = await behindGateway();
    h.connections.save("ada", "shared", { id: h.connection.id, name: "Gateway", kind: "openai", address: "http://gateway:4000", enabled: true, custom: { ...custom, programAddress: "" } });
    await h.connections.refresh("ada", h.connection.id);
    asked.length = 0;
    load(100_000);
    await h.connections.checkLengths("ada", h.connection.id, model, true);
    expect(asked.filter((path) => path.startsWith("1234"))).toEqual([]);
    expect(of()?.contextSize).toBeNull();
    expect(h.connections.addresses(["ada"])).toEqual(["gateway:4000"]);
  });
});

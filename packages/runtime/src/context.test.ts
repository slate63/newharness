import { createServer, type Server } from "node:http";
import { afterEach, describe, expect, it, vi } from "vitest";
import { contextLength, contextLengths, type ContextLength, listedLength, programOffers, statedLimit } from "./context.ts";
import { readFailure } from "./http.ts";
import type { ConnectionKind, ModelEndpoint } from "./types.ts";

type Answer = unknown | ((body: Record<string, unknown>) => unknown);
type Asked = { method: string; path: string; key: string | undefined };
const running: Server[] = [];
afterEach(() => { vi.useRealTimers(); for (const server of running.splice(0)) { server.closeAllConnections(); server.close(); } });
const hang = Symbol("hang");
const busy = Symbol("busy");
let connections = 0;

/** A scripted program over real HTTP. What it does not know is 404, or 200 with an error in words, as LM Studio answers. */
async function program(answers: Record<string, Answer>, options: { polite?: boolean } = {}) {
  const asked: Asked[] = [];
  const known = new Map(Object.entries(answers));
  const server = createServer((request, response) => {
    void (async () => {
      let body = "";
      for await (const chunk of request) body += chunk;
      const path = request.url?.split("?")[0] ?? "";
      asked.push({ method: request.method ?? "", path, key: request.headers.authorization ?? (request.headers["x-api-key"] as string | undefined) });
      const given = known.get(path);
      const answer = typeof given === "function" ? (given as (body: unknown) => unknown)(JSON.parse(body || "{}")) : given;
      if (answer === hang) return;
      if (answer === busy) { response.writeHead(503).end(JSON.stringify({ error: { message: "Loading model" } })); return; }
      if (answer === undefined) response.writeHead(options.polite ? 200 : 404).end(JSON.stringify({ error: "Unexpected endpoint or method." }));
      else response.writeHead(200, { "content-type": "application/json" }).end(typeof answer === "string" ? answer : JSON.stringify(answer));
    })();
  });
  running.push(server);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const baseUrl = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  const connection = `c${connections++}`;
  const endpoint = (kind: ConnectionKind, model: string, more: Partial<ModelEndpoint> = {}): ModelEndpoint => ({ connection, kind, model, baseUrl, fetch: (url, init) => fetch(url, init), ...more });
  return { asked, endpoint, server, paths: () => asked.map((each) => each.path).toSorted() };
}
const list = (...data: unknown[]) => ({ "/v1/models": { object: "list", data } });

const lmStudioNow = (loaded: { id: string; length: unknown }[], more: object = {}) => ({ "/api/v1/models": { models: [
  { type: "llm", key: "other/model", loaded_instances: [], max_context_length: 1000 },
  { type: "llm", key: "google/gemma-4-12b", loaded_instances: loaded.map(({ id, length }) => ({ id, config: { context_length: length, parallel: 4 } })), max_context_length: 262_144, ...more },
] } });
const ollamaWith = (running: unknown[], shown: object) => ({ "/api/ps": { models: running }, "/api/show": shown });
const gemma = { "general.architecture": "gemma4", "gemma4.context_length": 131_072 };

describe("what each program states", () => {
  const cases: [string, ConnectionKind, string, Record<string, Answer>, ContextLength][] = [
    ["llama.cpp's list, per slot", "llamacpp", "a.gguf", list({ id: "a.gguf", meta: { n_ctx: 8192, n_ctx_train: 131_072 } }), { size: 8192, maximum: 131_072 }],
    ["llama.cpp's properties", "llamacpp", "a.gguf", { ...list({ id: "a.gguf", meta: { n_ctx_train: 131_072 } }), "/props": { default_generation_settings: { n_ctx: 4096 }, total_slots: 4 } }, { size: 4096, maximum: 131_072 }],
    ["llama.cpp without a list", "llamacpp", "a.gguf", { "/props": { default_generation_settings: { n_ctx: 4096 } } }, { size: 4096 }],
    ["llama.cpp with several models, loaded", "llamacpp", "org/m-GGUF:Q4_K_M", list({ id: "x", context_length: 1 }, { id: "org/m-GGUF:Q4_K_M", status: { value: "loaded" }, context_length: 16_384, meta: { n_ctx: 16_384, n_ctx_train: 32_768 } }), { size: 16_384, maximum: 32_768 }],
    ["llama.cpp with several models, not loaded", "llamacpp", "org/m-GGUF:Q4_K_M", { ...list({ id: "org/m-GGUF:Q4_K_M", status: { value: "unloaded" }, context_length: 16_384 }), "/props": { role: "router", default_generation_settings: { n_ctx: 0 } } }, { maximum: 16_384 }],
    ["Ollama, loaded", "ollama", "gemma4", ollamaWith([{ name: "gemma4:latest", model: "gemma4:latest", context_length: 4096 }], { model_info: gemma }), { size: 4096, maximum: 131_072 }],
    ["Ollama, not loaded", "ollama", "gemma4:latest", ollamaWith([{ name: "other:latest", context_length: 9 }], { model_info: gemma }), { maximum: 131_072 }],
    ["Ollama, a tag that is not the loaded one", "ollama", "gemma4:12b", ollamaWith([{ name: "gemma4:latest", context_length: 4096 }], { model_info: gemma }), { maximum: 131_072 }],
    ["Ollama, a length set for the whole program", "ollama", "gemma4", ollamaWith([], { model_info: gemma, serving_context_length: 64_000 }), { size: 64_000, maximum: 131_072 }],
    ["Ollama, a length set for the model", "ollama", "hf.co/org/m:Q4", ollamaWith([], { model_info: gemma, parameters: 'stop                           "x"\nnum_ctx                        8192' }), { size: 8192, maximum: 131_072 }],
    ["Ollama, loaded longer for somebody else", "ollama", "gemma4", ollamaWith([{ name: "gemma4:latest", context_length: 65_536 }], { model_info: gemma, serving_context_length: 8192 }), { size: 8192, maximum: 131_072 }],
    ["Ollama, a model that runs elsewhere", "ollama", "big:cloud", ollamaWith([], { model_info: gemma, remote_host: "https://example.com" }), { size: 131_072, maximum: 131_072 }],
    ["LM Studio, loaded", "lmstudio", "google/gemma-4-12b", lmStudioNow([{ id: "google/gemma-4-12b", length: 4096 }]), { size: 4096, maximum: 262_144 }],
    ["LM Studio, not loaded", "lmstudio", "google/gemma-4-12b", lmStudioNow([]), { maximum: 262_144 }],
    ["LM Studio, one of two instances", "lmstudio", "google/gemma-4-12b:2", lmStudioNow([{ id: "google/gemma-4-12b", length: 4096 }, { id: "google/gemma-4-12b:2", length: 32_768 }]), { size: 32_768, maximum: 262_144 }],
    ["LM Studio, instances with names of their own", "lmstudio", "google/gemma-4-12b", lmStudioNow([{ id: "one", length: 32_768 }, { id: "two", length: 8192 }]), { size: 8192, maximum: 262_144 }],
    ["LM Studio before 0.4, loaded", "lmstudio", "m", { "/api/v0/models": { data: [{ id: "m", state: "loaded", max_context_length: 32_768, loaded_context_length: 4096 }] } }, { size: 4096, maximum: 32_768 }],
    ["LM Studio before 0.4, not loaded", "lmstudio", "m", { "/api/v0/models": { data: [{ id: "m", state: "not-loaded", max_context_length: 32_768 }] } }, { maximum: 32_768 }],
    ["vLLM", "vllm", "org/model", list({ id: "org/model", max_model_len: 40_960 }), { size: 40_960 }],
    ["an adapter in vLLM", "vllm", "sql-lora", list({ id: "org/model", max_model_len: 40_960 }, { id: "sql-lora", parent: "org/model", max_model_len: null }), { size: 40_960 }],
    ["OpenRouter, where the provider gives less", "openai", "org/m:free", list({ id: "org/m:free", context_length: 131_072, top_provider: { context_length: 32_768 } }), { size: 32_768 }],
    ["a list with a context window", "openai", "m", list({ id: "m", context_window: 8192 }), { size: 8192 }],
    ["a list with only a maximum", "openai", "m", list({ id: "m", max_context_length: 32_768 }), { maximum: 32_768 }],
    ["the Anthropic-style list", "anthropic", "claw", list({ id: "claw", type: "model", max_input_tokens: 200_000, max_tokens: 64_000 }), { size: 200_000 }],
    ["Text Generation Inference", "openai", "org/m", { ...list({ id: "org/m" }), "/info": { model_id: "org/m", max_input_tokens: 1024, max_total_tokens: 2048 } }, { size: 2048 }],
  ];
  it.each(cases)("%s", async (_name, kind, model, answers, expected) => {
    const { endpoint } = await program(answers);
    expect(await contextLength(endpoint(kind, model))).toEqual(expected);
  });
  it.each(cases.filter(([, kind]) => ["llamacpp", "ollama", "lmstudio"].includes(kind)))("%s, behind an OpenAI-style and an Anthropic-style connection", async (_name, _kind, model, answers, expected) => {
    const { endpoint } = await program({ ...list({ id: model }), ...answers }, { polite: true });
    for (const kind of ["openai", "anthropic"] as const) expect(await contextLength(endpoint(kind, model))).toEqual(expected);
  });
  it("gives a whole list at once, with one question for each model that needs it", async () => {
    const { endpoint, asked } = await program(ollamaWith([{ name: "b:latest", context_length: 4096 }], (body: { model: string }) => ({ model_info: { "general.architecture": "x", "x.context_length": body.model === "a:1" ? 10_000 : 20_000 } })) as never);
    const found = await contextLengths(endpoint("ollama", ""), ["a:1", "b", "c", "d", "e", "f"], new Map([["c", { size: 5 }]]));
    expect(Object.fromEntries(found)).toMatchObject({ "a:1": { maximum: 10_000 }, b: { size: 4096, maximum: 20_000 }, c: { size: 5 }, f: { maximum: 20_000 } });
    expect(asked.filter((each) => each.path === "/api/show")).toHaveLength(5);
  });
});

const kinds: ConnectionKind[] = ["llamacpp", "ollama", "lmstudio", "vllm", "openai", "anthropic"];
/** As LM Studio 0.4 answered on 2026-12-22 with one model loaded, shortened. It has all three lists. */
const lmStudio = (loaded: Record<string, number>) => {
  const all = ["google/gemma-4-12b", "google/gemma-4-12b-qat", "zai-org/glm-4.7-flash"];
  return {
    ...list(...[...all, "text-embedding-nomic-embed-text-v1.5"].map((id) => ({ id, object: "model", owned_by: "organization_owner" }))),
    "/api/v1/models": { models: [
      ...all.map((key) => ({ type: "llm", key, loaded_instances: loaded[key] ? [{ id: key, config: { context_length: loaded[key], parallel: 3 } }] : [], max_context_length: 262_144, variants: [`${key}@q6_k`] })),
      { type: "embedding", key: "text-embedding-nomic-embed-text-v1.5", loaded_instances: [{ id: "text-embedding-nomic-embed-text-v1.5", config: { context_length: 2048 } }], max_context_length: 2048 },
    ] },
    "/api/v0/models": { data: all.map((id) => ({ id, type: "vlm", state: loaded[id] ? "loaded" : "not-loaded", max_context_length: 262_144, ...(loaded[id] ? { loaded_context_length: loaded[id] } : {}) })) },
  };
};

describe("a connection of the wrong type", () => {
  it.each(kinds)("still finds the length when it says %s", async (kind) => {
    const programs: [string, Record<string, Answer>, ContextLength][] = [
      ["google/gemma-4-12b", lmStudio({ "google/gemma-4-12b": 100_000 }), { size: 100_000, maximum: 262_144 }],
      ["gemma4", { ...list({ id: "gemma4:latest" }), ...ollamaWith([{ name: "gemma4:latest", context_length: 4096 }], { model_info: gemma }) }, { size: 4096, maximum: 131_072 }],
      ["a.gguf", { ...list({ id: "a.gguf", meta: { n_ctx_train: 131_072 } }), "/props": { default_generation_settings: { n_ctx: 8192 } } }, { size: 8192, maximum: 131_072 }],
      ["org/model", list({ id: "org/model", max_model_len: 40_960 }), { size: 40_960 }],
    ];
    for (const [model, answers, expected] of programs) for (const polite of [true, false]) {
      const { endpoint } = await program(answers, { polite });
      expect(await contextLength(endpoint(kind, model)), model).toEqual(expected);
    }
  });
  it("has nobody else asked while its own program is only busy", async () => {
    for (const [kind, answers] of [["ollama", { "/api/ps": busy }], ["lmstudio", { "/api/v1/models": busy }], ["llamacpp", { "/props": busy }]] as const) {
      const { endpoint, paths } = await program({ ...list({ id: "m" }), ...answers });
      expect(await contextLength(endpoint(kind, "m")), kind).toEqual({ unsure: true });
      expect(paths(), kind).toEqual([...Object.keys(answers), ...(kind === "lmstudio" ? ["/api/v0/models"] : []), "/v1/models"].toSorted());
    }
  });
  it("does not have the others asked while its own program is there", async () => {
    const { endpoint, paths } = await program({ ...list({ id: "gemma4" }), ...ollamaWith([], { model_info: gemma }) });
    expect(await contextLength(endpoint("ollama", "gemma4"))).toEqual({ maximum: 131_072 });
    expect(paths()).toEqual(["/api/ps", "/api/show"]);
  });
  it("does not have its own program wait for a list that is slow", async () => {
    const slow = { "/v1/models": hang };
    const ollama = await program({ ...slow, ...ollamaWith([{ name: "m:latest", context_length: 4096 }], { model_info: gemma }) });
    expect(await contextLength(ollama.endpoint("ollama", "m"))).toEqual({ size: 4096, maximum: 131_072 });
    const studio = await program({ ...lmStudio({ "google/gemma-4-12b": 100_000 }), ...slow });
    expect(await contextLength(studio.endpoint("lmstudio", "google/gemma-4-12b"))).toEqual({ size: 100_000, maximum: 262_144 });
    expect([...ollama.paths(), ...studio.paths()]).toEqual(["/api/ps", "/api/show", "/api/v1/models"]);
    // Under another name the list has to be waited for, but its silence does not take away what the program says.
    expect(await contextLength(studio.endpoint("lmstudio", "gemma-4-12b"))).toEqual({ size: 100_000, maximum: 262_144, as: "google/gemma-4-12b", unsure: true });
  });
});

describe("a name the program does not list, but answers to", () => {
  const as = "google/gemma-4-12b";
  it.each(["gemma-4-12b", "Gemma-4-12B", "gemma-4-12b.gguf", "google/gemma-4-12b@q6_k", "somebody/gemma-4-12b"])("is recognised as %s", async (name) => {
    for (const kind of kinds) expect(await contextLength((await program(lmStudio({ [as]: 100_000 }), { polite: true })).endpoint(kind, name)), kind).toEqual({ size: 100_000, maximum: 262_144, as });
    const { "/api/v1/models": _, ...before } = lmStudio({ [as]: 100_000 });
    expect(await contextLength((await program(before)).endpoint("lmstudio", name)), "before 0.4").toEqual({ size: 100_000, maximum: 262_144, vision: true, as });
  });
  it("is recognised in a list that states the length itself", async () => {
    const { endpoint } = await program(list({ id: "org/Model-7B", max_model_len: 40_960 }, { id: "org/other", max_model_len: 5 }));
    expect(await contextLength(endpoint("openai", "model-7b"))).toEqual({ size: 40_960, as: "org/Model-7B" });
    expect(await contextLength(endpoint("openai", "my-model"))).toEqual({});
    expect(await contextLength(endpoint("openai", "my-model"), "org/other")).toEqual({ size: 5, as: "org/other" });
  });
  it("is not guessed between two that are alike", async () => {
    const { endpoint } = await program(list({ id: "one/model", max_model_len: 1000 }, { id: "two/model", max_model_len: 2000 }));
    expect(await contextLength(endpoint("openai", "model"))).toEqual({});
    expect(await contextLength(endpoint("openai", "model"), "two/model")).toEqual({ size: 2000, as: "two/model" });
    expect(await contextLength(endpoint("openai", "one/model"), "two/model")).toEqual({ size: 1000 });
  });
  it("is what LM Studio has loaded, because that is what answers there", async () => {
    const at = async (name: string, loaded: Record<string, number>, answered?: string) => contextLength((await program(lmStudio(loaded))).endpoint("openai", name), answered);
    expect(await at("whatever", { [as]: 100_000 })).toEqual({ size: 100_000, maximum: 262_144, as });
    // With two of them only a reply tells which.
    const two = { [as]: 100_000, "zai-org/glm-4.7-flash": 5000 };
    expect(await at("whatever", two)).toEqual({});
    expect(await at("whatever", two, "zai-org/glm-4.7-flash")).toEqual({ size: 5000, maximum: 262_144, as: "zai-org/glm-4.7-flash" });
    // What answered before may have been unloaded since.
    expect(await at("gemma-4-12b", { [as]: 100_000 }, "zai-org/glm-4.7-flash")).toEqual({ size: 100_000, maximum: 262_144, as });
    expect(await at("whatever", { [as]: 100_000 }, "zai-org/glm-4.7-flash")).toEqual({ size: 100_000, maximum: 262_144, as });
    expect(await at("whatever", {})).toEqual({});
    expect(await at("gemma-4-12b", {})).toEqual({ maximum: 262_144, as });
    // A name it does list, or nearly, means that model, loaded or not.
    expect(await at("gemma-4-12b-qat", { [as]: 100_000 })).toEqual({ maximum: 262_144, as: "google/gemma-4-12b-qat" });
    expect(await at("google/gemma-4-12b-qat", { [as]: 100_000 }, as)).toEqual({ maximum: 262_144 });
  });
  it("is not taken for the only loaded model when the list has it", async () => {
    // A gateway: the list is another program's, and everything else leads to LM Studio.
    for (const kind of kinds) for (const model of ["small-8k", "house/Gemma-4-12B"]) {
      const { endpoint } = await program({ ...lmStudio({ [as]: 100_000 }), ...list({ id: as }, { id: "small-8k" }, { id: "house/Gemma-4-12B" }) });
      expect(await contextLength(endpoint(kind, model)), `${kind} ${model}`).toEqual({ as: null });
      // Not even when it was taken for that one before, but when a reply says so.
      expect(await contextLength(endpoint(kind, model), undefined, as), `${kind} ${model}, known`).toEqual({ as: null });
      expect(await contextLength(endpoint(kind, model), as), `${kind} ${model}, answered`).toEqual({ size: 100_000, maximum: 262_144, as });
    }
  });
  it("is known by the model's name, whichever of its copies answers", async () => {
    const { endpoint } = await program(lmStudioNow([{ id: as, length: 100_000 }, { id: `${as}:2`, length: 8192 }, { id: "fast", length: 50_000 }]));
    const at = async (name: string, answered?: string, known?: string) => contextLength(endpoint("lmstudio", name), answered, known);
    // Nothing says which copy it will be, so the smallest counts. That it was this model before does not say so either.
    expect(await at("gemma-4-12b")).toEqual({ size: 8192, maximum: 262_144, as });
    expect(await at("whatever", undefined, as)).toEqual({ size: 8192, maximum: 262_144, as });
    // A reply does.
    for (const [answered, size] of [[as, 100_000], [`${as}:2`, 8192], ["fast", 50_000]] as const) expect(await at("whatever", answered), answered).toEqual({ size, maximum: 262_144, as });
    // So does the name itself.
    for (const [name, size] of [[as, 100_000], [`${as}:2`, 8192], ["fast", 50_000]] as const) expect(await at(name), name).toEqual({ size, maximum: 262_144 });
  });
  it("is found for a whole list at once", async () => {
    const { endpoint } = await program(lmStudio({ [as]: 100_000 }));
    const found = await contextLengths(endpoint("ollama", ""), [as, "gemma-4-12b", "glm-4.7-flash"], new Map([[as, {}]]), { answered: new Map([["gemma-4-12b", as]]) });
    expect(Object.fromEntries(found)).toEqual({ [as]: { size: 100_000, maximum: 262_144 }, "gemma-4-12b": { size: 100_000, maximum: 262_144, as }, "glm-4.7-flash": { maximum: 262_144, as: "zai-org/glm-4.7-flash" } });
  });
});

describe("values that cannot be right", () => {
  it.each([0, -1, 4096.5, 1e30, "4096", null, true, [4096], {}])("ignores %j wherever it stands", async (bad) => {
    for (const field of ["max_input_tokens", "max_model_len", "context_length", "context_window", "max_context_length"]) expect(listedLength({ id: "m", [field]: bad }), field).toEqual({});
    expect(listedLength({ id: "m", meta: { n_ctx: bad, n_ctx_train: bad }, top_provider: { context_length: bad } })).toEqual({});
    const at = async (kind: ConnectionKind, model: string, answers: Record<string, Answer>) => contextLength((await program(answers)).endpoint(kind, model));
    expect(await at("llamacpp", "m", { "/props": { default_generation_settings: { n_ctx: bad } } })).toEqual({});
    expect(await at("ollama", "m", ollamaWith([{ name: "m:latest", context_length: bad }], { model_info: { "general.architecture": "x", "x.context_length": bad }, serving_context_length: bad }))).toEqual({});
    expect(await at("lmstudio", "google/gemma-4-12b", lmStudioNow([{ id: "x", length: bad }], { max_context_length: bad }))).toEqual({});
    expect(await at("lmstudio", "m", { "/api/v0/models": { data: [{ id: "m", state: "loaded", loaded_context_length: bad, max_context_length: bad }] } })).toEqual({});
  });
  it.each([null, "words", 5, [], { data: "x" }, { data: [null, 5, "x", { id: 7 }] }, { models: [null, 5] }, { models: {} }, "<html>hello</html>"])("survives %j as an answer", async (answer) => {
    const { endpoint } = await program({ "/v1/models": answer, "/props": answer, "/api/ps": answer, "/api/show": answer, "/api/v1/models": answer, "/api/v0/models": answer, "/info": answer });
    for (const kind of ["llamacpp", "ollama", "lmstudio", "vllm", "openai", "anthropic"] as const) expect(await contextLength(endpoint(kind, "m")), kind).toEqual({});
  });
  it.each([":", "@", "/", ".gguf"])("is not held up by a program whose names repeat %j", async (part) => {
    const name = `${part.repeat(100_000)}/x@`;
    const { endpoint } = await program({ ...list({ id: name }), ...ollamaWith([{ name, model: name, context_length: 4096 }], { model_info: gemma }), ...lmStudioNow([{ id: name, length: 4096 }]) });
    const from = performance.now();
    for (const kind of ["ollama", "lmstudio", "openai"] as const) await contextLength(endpoint(kind, "m"), name);
    expect(performance.now() - from).toBeLessThan(1500);
  });
});

describe("asking", () => {
  const guesses = ["/api/ps", "/api/v0/models", "/api/v1/models", "/info", "/props"];
  it("remembers for an hour what is not there, and asks at once when a person tests the connection", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    const { endpoint, asked, paths } = await program(list({ id: "m" }), { polite: true });
    const target = endpoint("openai", "m");
    expect(await contextLength(target)).toEqual({});
    expect(paths()).toEqual([...guesses, "/v1/models"]);
    asked.length = 0;
    vi.setSystemTime(Date.now() + 3_500_000);
    await contextLength(target);
    expect(paths()).toEqual(["/v1/models"]);
    asked.length = 0;
    await contextLengths(target, ["m"], new Map(), { again: true });
    expect(paths()).toEqual(guesses);
    asked.length = 0;
    vi.setSystemTime(Date.now() + 3_700_000);
    await contextLength(target);
    expect(paths()).toEqual([...guesses, "/v1/models"]);
  });
  it("asks nothing more when the list says it", async () => {
    const { endpoint, paths } = await program(list({ id: "m", max_model_len: 4096 }));
    await contextLength(endpoint("openai", "m"));
    expect(paths()).toEqual(["/v1/models"]);
  });
  it.each<[string, ConnectionKind, Record<string, Answer>, ContextLength]>([
    ["busy", "ollama", { "/api/ps": busy, "/api/show": busy }, { unsure: true }],
    ["busy with one of its two addresses", "ollama", { "/api/ps": { models: [{ name: "m:latest", context_length: 4096 }] }, "/api/show": busy }, { size: 4096, unsure: true }],
    ["still loading", "llamacpp", { "/props": busy }, { unsure: true }],
    ["busy, behind an OpenAI-style connection", "openai", { "/api/ps": busy }, { unsure: true }],
    ["there without a length", "openai", {}, {}],
    ["found although another address is busy", "openai", { "/info": busy, "/props": { default_generation_settings: { n_ctx: 4096 } } }, { size: 4096 }],
  ])("tells a program that is %s from one that has nothing to say", async (_name, kind, answers, expected) => {
    const { endpoint } = await program(answers);
    expect((await contextLengths(endpoint(kind, "m"), ["m"], new Map(), { again: true })).get("m")).toEqual(expected);
  });
  it("gives up on an address that hangs, and leaves it alone for a while", async () => {
    const { endpoint } = await program({ ...list({ id: "m" }), "/props": hang, "/api/v1/models": { models: [{ key: "m", loaded_instances: [{ id: "m", config: { context_length: 4096 } }] }] } });
    const from = performance.now();
    expect(await contextLength(endpoint("openai", "m"))).toEqual({ size: 4096 });
    expect(performance.now() - from).toBeLessThan(4500);
    const then = performance.now();
    expect(await contextLength(endpoint("openai", "m"))).toEqual({ size: 4096 });
    expect(performance.now() - then).toBeLessThan(1000);
  });
  it("still counts an address that gave no answer as one that may know more, while it is left alone", async () => {
    const { endpoint, asked, paths } = await program({ ...list({ id: "m" }), "/props": busy });
    const target = endpoint("openai", "m");
    expect(await contextLength(target)).toEqual({ unsure: true });
    asked.length = 0;
    expect(await contextLength(target)).toEqual({ unsure: true });
    expect(paths()).toEqual(["/v1/models"]);
  });
  it("does not take a list that is busy for one without a length", async () => {
    const { endpoint } = await program({ "/v1/models": busy });
    expect(await contextLength(endpoint("openai", "m"))).toEqual({ unsure: true });
  });
  it("does not mark a program that is not running as one without these addresses", async () => {
    const { endpoint, server } = await program({ ...list({ id: "m" }), "/props": { default_generation_settings: { n_ctx: 4096 } } });
    const target = endpoint("openai", "m");
    const { port } = server.address() as { port: number };
    await new Promise((resolve) => { server.close(resolve); server.closeAllConnections(); });
    expect(await contextLength(target)).toEqual({ unsure: true });
    await new Promise<void>((resolve) => server.listen(port, "127.0.0.1", resolve));
    expect(await contextLength(target)).toEqual({ size: 4096 });
  });
  it("goes only to the connection's own address, with its key", async () => {
    const { endpoint, asked } = await program(list({ id: "m" }));
    const urls: string[] = [];
    const target = endpoint("openai", "m", { key: "k-1", apiPath: "/api/v3", fetch: (url, init) => { urls.push(url); return fetch(url, init); } });
    await contextLength(target);
    expect(urls.every((url) => url.startsWith(`${target.baseUrl}/`))).toBe(true);
    expect(urls).toContain(`${target.baseUrl}/api/v3/models`);
    expect(asked.every((each) => each.key === "Bearer k-1")).toBe(true);
  });
});

describe("the limit in a refusal", () => {
  it.each([
    ["request (70012 tokens) exceeds the available context size (65536 tokens), try increasing it", 65_536],
    ["input (5000 tokens) is larger than the max context size (4096 tokens). skipping", 4096],
    ["This model's maximum context length is 4096 tokens. However, you requested 5000 tokens (3976 in the messages, 1024 in the completion).", 4096],
    ["This endpoint's maximum context length is 131,072 tokens. However, you requested about 200000 tokens", 131_072],
    ["Input length (5000) exceeds model's maximum context length (4096).", 4096],
    ["The decoder prompt (length 5000) is longer than the maximum model length of 4096. Make sure that `max_model_len` is no smaller", 4096],
    ["The input (5000 tokens) is longer than the model's context length (4096 tokens).", 4096],
    ["prompt is too long: 210000 tokens > 200000 maximum", 200_000],
    ["input length and `max_tokens` exceed context limit: 188240 + 21333 > 200000, decrease input length or `max_tokens` and try again", 200_000],
    ["The number of tokens to keep from the initial prompt is greater than the context length (n_keep: 5000>= n_ctx: 4096). Try to load the model with a larger context length", 4096],
    ["The number of tokens to keep from the initial prompt is greater than the context length. Try to load the model with a larger context length", undefined],
    ["prompt too long; exceeded max context length by 512 tokens", undefined],
    ["maximum context length is 0 tokens", undefined],
    ["Input validation error: `inputs` tokens + `max_new_tokens` must be <= 4096. Given: 4000 `inputs` tokens and 1024 `max_new_tokens`", 4096],
    ["Input validation error: `inputs` must have less than 4095 tokens. Given: 5000", 4095],
  ])("%s", async (message, limit) => {
    expect(statedLimit(message)).toBe(limit);
    expect(await readFailure(Response.json({ error: { message } }, { status: 400 }))).toMatchObject({ code: "overflow", limit });
  });
  it("is not seen in other refusals of the same program", async () => {
    for (const error of ["Input validation error: `max_new_tokens` must be <= 512. Given: 1024", "Input validation error: `inputs` cannot be empty"]) {
      expect(await readFailure(Response.json({ error, error_type: "validation" }, { status: 422 }))).toMatchObject({ code: "refused", limit: undefined });
    }
  });
  it("is taken from llama.cpp's own field first, and only from an overflow", async () => {
    expect(await readFailure(Response.json({ error: { message: "exceeds the available context size", n_ctx: 8192 } }, { status: 400 }))).toMatchObject({ code: "overflow", limit: 8192 });
    expect(await readFailure(Response.json({ error: { message: "No such thing.", n_ctx: 8192 } }, { status: 400 }))).toMatchObject({ code: "refused", limit: undefined });
  });
});

describe("how many requests at once a program offers", () => {
  const props = (total_slots?: unknown) => ({ "/props": { default_generation_settings: { n_ctx: 4096 }, ...(total_slots === undefined ? {} : { total_slots }) } });
  it.each<[string, ConnectionKind, Record<string, Answer>, number | null | undefined]>([
    ["llama.cpp", "llamacpp", props(4), 4],
    ["llama.cpp, saved as something else", "openai", props(2), 2],
    ["llama.cpp with several models", "llamacpp", { "/props": { role: "router", default_generation_settings: { n_ctx: 0 } } }, null],
    ["a program without that address", "vllm", {}, null],
    ["one that is still loading", "llamacpp", { "/props": busy }, undefined],
    ["Ollama, which has no such number", "ollama", props(4), null],
  ])("%s", async (_name, kind, answers, expected) => {
    const { endpoint } = await program(answers);
    expect((await programOffers(endpoint(kind, "m"))).slots).toBe(expected);
  });
  it("ignores a number that makes no sense", async () => {
    for (const bad of [0, -1, 1.5, "4", null, 1e9]) expect((await programOffers((await program(props(bad))).endpoint("llamacpp", "m"))).slots, String(bad)).toBeNull();
  });
  it("leaves the length as it is, because it is stated per slot", async () => {
    const { endpoint } = await program(props(4));
    expect(await contextLength(endpoint("llamacpp", "m"))).toEqual({ size: 4096 });
  });
});

describe("a name that a gateway has put its own word in front of", () => {
  it("is the model of the rest of the name, and no other that only ends alike", async () => {
    const { endpoint } = await program({ ...lmStudioNow([{ id: "google/gemma-4-12b", length: 50_000 }]), ...list({ id: "google/gemma-4-12b" }, { id: "other/model" }, { id: "gemma-4-12b" }) });
    expect(await contextLength(endpoint("openai", "LM Studio/google/gemma-4-12b"))).toEqual({ size: 50_000, maximum: 262_144, as: "google/gemma-4-12b" });
  });
  it("is told apart from a model that has only the last part of the name", async () => {
    const { endpoint } = await program(list({ id: "org/m", max_model_len: 1000 }, { id: "m", max_model_len: 2000 }));
    expect(await contextLength(endpoint("openai", "gateway/org/m"))).toEqual({ size: 1000, as: "org/m" });
  });
});

describe("whether a model sees", () => {
  const as = "google/gemma-4-12b";
  const props = (modalities?: unknown) => ({ "/props": { default_generation_settings: { n_ctx: 4096 }, ...(modalities === undefined ? {} : { modalities }) } });
  const before = (type?: unknown) => ({ "/api/v0/models": { data: [{ id: as, state: "not-loaded", max_context_length: 32_768, ...(type === undefined ? {} : { type }) }] } });
  const cases: [string, ConnectionKind, Record<string, Answer>, boolean | undefined][] = [
    ["LM Studio with a model that sees and is not loaded", "lmstudio", lmStudioNow([], { capabilities: { vision: true, trained_for_tool_use: true } }), true],
    ["LM Studio with a loaded one that does not", "lmstudio", lmStudioNow([{ id: as, length: 4096 }], { capabilities: { vision: false, trained_for_tool_use: true } }), false],
    ["LM Studio without a word about it", "lmstudio", lmStudioNow([]), undefined],
    ["LM Studio before 0.4 with one that sees", "lmstudio", before("vlm"), true],
    ["LM Studio before 0.4 with one that does not", "lmstudio", before("llm"), false],
    ["LM Studio before 0.4 without a type", "lmstudio", before(), undefined],
    ["Ollama with one that sees", "ollama", ollamaWith([], { model_info: gemma, capabilities: ["completion", "vision"] }), true],
    ["Ollama with one that does not", "ollama", ollamaWith([], { model_info: gemma, capabilities: ["completion", "tools"] }), false],
    ["Ollama without abilities", "ollama", ollamaWith([], { model_info: gemma }), undefined],
    ["Ollama that knows of no abilities", "ollama", ollamaWith([], { model_info: gemma, capabilities: [] }), undefined],
    ["llama.cpp with one that sees", "llamacpp", props({ vision: true, audio: false }), true],
    ["llama.cpp with one that does not", "llamacpp", props({ vision: false }), false],
    ["llama.cpp without a word about it", "llamacpp", props(), undefined],
    ["vLLM, which states only a length", "vllm", list({ id: as, max_model_len: 4096 }), undefined],
  ];
  it.each(cases)("is asked from %s", async (_name, kind, answers, expected) => {
    // The type of the connection may be wrong, as for the length.
    for (const asked of [kind, "openai"] as const) {
      const { endpoint } = await program({ ...list({ id: as }), ...answers });
      expect((await contextLength(endpoint(asked, as), undefined, undefined, false, true)).vision, asked).toBe(expected);
      expect((await contextLengths(endpoint(asked, ""), [as], new Map([[as, {}]]), { alone: true })).get(as)?.vision, asked).toBe(expected);
    }
  });
  it("is not known from a value that makes no sense", async () => {
    for (const bad of ["yes", 1, null, {}, []]) for (const [kind, answers] of [
      ["lmstudio", lmStudioNow([], { capabilities: { vision: bad } })], ["lmstudio", lmStudioNow([], { capabilities: bad })], ["lmstudio", before(bad)],
      ["ollama", ollamaWith([], { model_info: gemma, capabilities: bad })], ["llamacpp", props({ vision: bad })], ["llamacpp", props(bad)],
    ] as const) expect(await contextLength((await program(answers)).endpoint(kind, as), undefined, undefined, false, true), JSON.stringify([kind, bad])).not.toHaveProperty("vision");
  });
  it("is told of the model that a name means, and of no other", async () => {
    const answers = { "/api/v1/models": { models: [
      { type: "llm", key: as, loaded_instances: [{ id: as, config: { context_length: 4096 } }], max_context_length: 262_144, capabilities: { vision: true } },
      { type: "llm", key: "org/blind", loaded_instances: [], max_context_length: 8192, capabilities: { vision: false } },
    ] }, ...list({ id: as }, { id: "org/blind" }, { id: "listed-elsewhere" }) };
    const sees = async (name: string) => (await contextLength((await program(answers)).endpoint("lmstudio", name))).vision;
    expect([await sees(as), await sees("gemma-4-12b"), await sees("blind"), await sees("listed-elsewhere")]).toEqual([true, true, false, undefined]);
  });
  it("is not taken from llama.cpp for one of several models, because it speaks only of the one it has loaded", async () => {
    const { endpoint } = await program({ ...list({ id: "a" }, { id: "b" }), ...props({ vision: true }) });
    expect(await contextLength(endpoint("llamacpp", "a"))).toEqual({ size: 4096 });
    expect(Object.fromEntries(await contextLengths(endpoint("llamacpp", ""), ["a", "b"], new Map([["a", {}], ["b", {}]])))).toEqual({ a: { size: 4096 }, b: { size: 4096 } });
  });
  it("comes with the number of requests at once, in one answer", async () => {
    const { endpoint, paths } = await program({ "/props": { default_generation_settings: { n_ctx: 4096 }, total_slots: 4, modalities: { vision: true } } });
    expect(await programOffers(endpoint("llamacpp", "m"))).toEqual({ slots: 4, vision: true });
    expect(await programOffers(endpoint("ollama", "m"))).toEqual({ slots: null });
    expect(paths()).toEqual(["/props"]);
    expect(await programOffers((await program({ "/props": busy })).endpoint("llamacpp", "m"))).toEqual({ slots: undefined });
  });
  it("is kept from an answer that came along when the list states the length", async () => {
    const { endpoint, paths } = await program({ ...list({ id: "a", meta: { n_ctx: 8192 } }), ...props({ vision: true }) });
    expect(await contextLength(endpoint("llamacpp", "a"), undefined, undefined, false, true)).toEqual({ size: 8192, vision: true });
    expect(paths()).toEqual(["/props", "/v1/models"]);
  });
});

import { describe, expect, it } from "vitest";
import { anthropicBody, type ChatDelta, type ChatMessage, type ChatRequest, completeChat, type Fetch, headersFor, listModels, type ModelEndpoint, promptTokensOf, streamChat, type ToolDefinition, toTurns } from "./index.ts";

/*
 * The streams below were recorded on 2026-12-21 from llama.cpp (Qwen3.6 35B A3B) and LM Studio (Bonsai 27B), with
 * runs of similar pieces shortened. Where a shape was written by hand from the published format, the test says so.
 */
type Json = Record<string, unknown>;
type Sent = { url: string; headers: Record<string, string>; body: Json };
type Answer = { status?: number; events?: unknown[]; json?: unknown; raw?: string; dies?: boolean };

const sse = (events: unknown[]) => events.map((event) => `event: ${(event as { type?: string }).type ?? "message"}\ndata: ${JSON.stringify(event)}\n\n`).join("");
let nextModel = 0;
/** An endpoint that answers from a list. Each has its own model name, because refusals are remembered per model. */
function backend(answers: Answer[] | ((sent: Sent, index: number) => Answer), extra: Partial<ModelEndpoint> = {}) {
  const sent: Sent[] = [];
  const fetch: Fetch = async (url, init) => {
    const request = { url, headers: init?.headers ?? {}, body: JSON.parse(String(init?.body ?? "{}")) as Json };
    sent.push(request);
    const answer = typeof answers === "function" ? answers(request, sent.length - 1) : answers[sent.length - 1];
    if (!answer) throw new Error("one request too many");
    if (answer.json !== undefined) return Response.json(answer.json, { status: answer.status ?? 200 });
    const bytes = new TextEncoder().encode(answer.raw ?? sse(answer.events ?? []));
    let at = 0;
    // Seven bytes at a time, so lines and characters are cut anywhere.
    return new Response(new ReadableStream({
      pull(controller) {
        if (init?.signal?.aborted) return controller.error(init.signal.reason);
        if (at < bytes.length) { controller.enqueue(bytes.slice(at, at + 7)); at += 7; } else if (answer.dies) controller.error(new Error("socket hang up")); else controller.close();
      },
    }), { status: answer.status ?? 200, headers: { "content-type": "text/event-stream" } });
  };
  const endpoint: ModelEndpoint = { kind: "anthropic", baseUrl: "http://model:1", model: `m${nextModel++}`, fetch, ...extra };
  return { endpoint, sent };
}
const hi: ChatMessage[] = [{ role: "user", content: "hi" }];
const ask = (answers: Parameters<typeof backend>[0], request: Partial<ChatRequest> = {}, extra: Partial<ModelEndpoint> = {}) => {
  const { endpoint, sent } = backend(answers, extra);
  return { sent, endpoint, reply: completeChat(endpoint, { messages: hi, ...request }) };
};

const start = (usage: Json = { cache_read_input_tokens: 0, input_tokens: 18, output_tokens: 0 }) => ({ type: "message_start", message: { id: "chatcmpl-1", type: "message", role: "assistant", content: [], model: "m", stop_reason: null, stop_sequence: null, usage } });
const open = (index: number, content_block: Json) => ({ type: "content_block_start", index, content_block });
const piece = (index: number, delta: Json) => ({ type: "content_block_delta", index, delta });
const text = (index: number, value: string) => piece(index, { type: "text_delta", text: value });
const thought = (index: number, value: string) => piece(index, { type: "thinking_delta", thinking: value });
const args = (index: number, value: string) => piece(index, { type: "input_json_delta", partial_json: value });
const close = (index: number) => ({ type: "content_block_stop", index });
const end = (stop_reason: string, usage: Json = { output_tokens: 4 }) => [{ type: "message_delta", delta: { stop_reason, stop_sequence: null }, usage }, { type: "message_stop" }];
const plain = (value = "ok") => [start(), open(0, { type: "text", text: "" }), text(0, value), close(0), ...end("end_turn")];

const weather: ToolDefinition = { type: "function", function: { name: "get_weather", description: "Weather.", parameters: { type: "object", properties: { city: { type: "string" } }, required: ["city"] } } };

describe("reading a reply", () => {
  it("reads text, and passes it on as it comes", async () => {
    const { endpoint } = backend([{ events: [start(), open(0, { type: "text", text: "" }), text(0, "Hello"), text(0, " to"), text(0, " yöu ✅"), close(0), ...end("end_turn")] }]);
    const deltas: ChatDelta[] = [];
    for await (const delta of streamChat(endpoint, { messages: hi })) deltas.push(delta);
    expect(deltas.slice(0, 3)).toEqual(["Hello", " to", " yöu ✅"].map((part) => ({ type: "text", text: part })));
    expect(deltas.at(-1)).toEqual({ type: "done", message: { content: "Hello to yöu ✅", reasoning: "", toolCalls: [] }, finish: "stop", usage: { promptTokens: 18, completionTokens: 4, cachedTokens: 0 }, model: "m" });
  });
  it("keeps thinking apart when its block is closed after the text began, as llama.cpp does", async () => {
    const { reply } = ask([{ events: [start(), open(0, { type: "thinking", thinking: "" }), thought(0, "Two and"), thought(0, " three."), open(1, { type: "text", text: "" }), text(1, "5"),
      piece(0, { type: "signature_delta", signature: "" }), close(0), close(1), ...end("end_turn")] }]);
    expect((await reply).message).toEqual({ content: "5", reasoning: "Two and three.", toolCalls: [] });
  });
  it("reads several calls in pieces, all closed at the end, as llama.cpp sends them", async () => {
    const { reply } = ask([{ events: [start(), open(0, { type: "tool_use", id: "0wED", name: "get_weather" }), args(0, "{"), args(0, "\"city\":\""), args(0, "Os"), args(0, "lo"), args(0, "\""), args(0, "}"),
      open(1, { type: "tool_use", id: "4qEL", name: "get_weather" }), args(1, "{\"city\":\""), args(1, "Lima\"}"), close(0), close(1), ...end("tool_use")] }]);
    expect(await reply).toMatchObject({ finish: "tool_calls", message: { content: "", toolCalls: [
      { id: "0wED", type: "function", function: { name: "get_weather", arguments: '{"city":"Oslo"}' } }, { id: "4qEL", function: { arguments: '{"city":"Lima"}' } }] } });
  });
  it("sorts pieces of calls that arrive mixed (written by hand)", async () => {
    const { reply } = ask([{ events: [start(), open(0, { type: "tool_use", id: "a", name: "x" }), open(1, { type: "tool_use", id: "b", name: "y" }), args(1, "{\"n\":"), args(0, "{\"m\":"), args(1, "2}"), args(0, "1}"), close(1), close(0), ...end("tool_use")] }]);
    expect((await reply).message.toolCalls.map((call) => call.function.arguments)).toEqual(['{"m":1}', '{"n":2}']);
  });
  it("reads whole arguments with an empty start and text between calls, as LM Studio sends them", async () => {
    const { reply } = ask([{ events: [start(), open(0, { type: "tool_use", id: "135", name: "get_weather", input: {} }), args(0, '{"city":"Oslo"}'), close(0), open(1, { type: "text", text: "" }), text(1, "\n"), close(1),
      open(2, { type: "tool_use", id: "692", name: "get_weather", input: {} }), args(2, '{"city":"Lima"}'), close(2), ...end("tool_use")] }]);
    expect((await reply).message.toolCalls.map((call) => [call.id, call.function.arguments])).toEqual([["135", '{"city":"Oslo"}'], ["692", '{"city":"Lima"}']]);
  });
  it.each([["no input", {}], ["an empty input", { input: {} }], ["null", { input: null }]])("takes a call without arguments: %s", async (_name, block) => {
    const { reply } = ask([{ events: [start(), open(0, { type: "tool_use", id: "a", name: "now", ...block }), close(0), ...end("tool_use")] }]);
    expect((await reply).message.toolCalls[0]?.function).toEqual({ name: "now", arguments: "{}" });
  });
  it("takes arguments given whole at the start, even when every block has the same or no index (written by hand)", async () => {
    const block = (id: string, city: string) => ({ type: "content_block_start", content_block: { type: "tool_use", id, name: "get_weather", input: { city } } });
    const { reply } = ask([{ events: [start(), block("a", "Oslo"), block("b", "Lima"), ...end("tool_use")] }]);
    expect((await reply).message.toolCalls.map((call) => call.function.arguments)).toEqual(['{"city":"Oslo"}', '{"city":"Lima"}']);
  });
  it("makes an id where there is none, and says a call was made whatever the stop reason", async () => {
    const { reply } = ask([{ events: [start(), open(0, { type: "tool_use", name: "now", input: {} }), close(0), ...end("end_turn")] }]);
    const { message, finish } = await reply;
    expect(message.toolCalls[0]?.id).toMatch(/^call_\w+$/);
    expect(finish).toBe("tool_calls");
  });
  it("passes over pings, comments, unknown events and broken lines", async () => {
    const { reply } = ask([{ raw: `: keep-alive\n\n${sse([start(), { type: "ping" }, open(0, { type: "text", text: "" }), { type: "ping" }, { type: "something_new", index: 9 }])}data: {broken\n\n${sse([text(0, "fine"), close(0), ...end("end_turn")])}` }]);
    expect((await reply).message.content).toBe("fine");
  });
  it("reads a reply that was not streamed", async () => {
    const { reply } = ask([{ json: { id: "msg_1", type: "message", role: "assistant", content: [{ type: "thinking", thinking: "Hm." }, { type: "text", text: "Looking." }, { type: "tool_use", id: "775", name: "get_weather", input: { city: "Oslo" } }], model: "m", stop_reason: "tool_use", stop_sequence: null, usage: { input_tokens: 341, output_tokens: 27, cache_read_input_tokens: 256 } } }]);
    expect(await reply).toMatchObject({ finish: "tool_calls", message: { content: "Looking.", reasoning: "Hm.", toolCalls: [{ id: "775", function: { arguments: '{"city":"Oslo"}' } }] }, usage: { completionTokens: 27, cachedTokens: 256 }, model: "m" });
  });
  it("says so when the answer is in another format", async () => {
    await expect(ask([{ json: { object: "chat.completion", choices: [{ message: { content: "hi" } }] } }]).reply).rejects.toMatchObject({ code: "refused", message: expect.stringContaining("messages format") });
  });
  it("reports the length limit", async () => {
    expect((await ask([{ events: [start(), open(0, { type: "text", text: "" }), text(0, "Here is the"), close(0), ...end("max_tokens", { output_tokens: 3 })] }]).reply).finish).toBe("length");
    expect((await ask([{ events: [start(), open(0, { type: "text", text: "" }), text(0, "x"), close(0), ...end("model_context_window_exceeded")] }]).reply).finish).toBe("length");
  });
  it("reports a refusal, but keeps what was said before it (written by hand)", async () => {
    await expect(ask([{ events: [start(), ...end("refusal")] }]).reply).rejects.toMatchObject({ code: "refused", message: "The model declined to answer." });
    expect(await ask([{ events: [start(), open(0, { type: "text", text: "" }), text(0, "I cannot"), close(0), ...end("refusal")] }]).reply).toMatchObject({ finish: "stop", message: { content: "I cannot" } });
  });
});

describe("failures", () => {
  it("throws the message of an error in mid-stream (written by hand)", async () => {
    await expect(ask([{ events: [start(), open(0, { type: "text", text: "" }), text(0, "Hel"), { type: "error", error: { type: "overloaded_error", message: "Overloaded" } }] }]).reply).rejects.toMatchObject({ code: "refused", message: "Overloaded" });
  });
  it("counts an error as a refusal of the request only while nothing of the reply has come (written by hand)", async () => {
    const error = { type: "error", error: { type: "api_error", message: "cannot decode image" } };
    await expect(ask([{ events: [start(), error] }]).reply).rejects.toMatchObject({ code: "refused", status: 400 });
    await expect(ask([{ events: [start(), open(0, { type: "text", text: "" }), text(0, "Hel"), error] }]).reply).rejects.toMatchObject({ code: "refused", status: undefined });
    await expect(ask([{ events: [start(), open(0, { type: "thinking", thinking: "" }), thought(0, "Hm"), error] }]).reply).rejects.toMatchObject({ code: "refused", status: undefined });
    await expect(ask([{ status: 415, json: error }]).reply).rejects.toMatchObject({ code: "refused", status: 415 });
  });
  it.each([["closed early", {}], ["broken off", { dies: true }]])("a stream %s is not a finished reply", async (_name, how) => {
    await expect(ask([{ events: [start(), open(0, { type: "text", text: "" }), text(0, "Hel")], ...how }]).reply).rejects.toMatchObject({ code: "unreachable", message: expect.stringContaining("mid-reply") });
  });
  it("an unreachable program is reported as such", async () => {
    const { endpoint } = backend([]);
    await expect(completeChat(endpoint, { messages: hi })).rejects.toMatchObject({ code: "unreachable", message: expect.stringContaining("could not be reached") });
  });
  it.each(["breaks", "ends"])("a stop by the user is no failure when the stream then %s", async (how) => {
    const abort = new AbortController();
    const { endpoint } = backend([], { fetch: async () => new Response(new ReadableStream({
      start(controller) { controller.enqueue(new TextEncoder().encode(sse(plain().slice(0, 3)))); abort.signal.addEventListener("abort", () => (how === "breaks" ? controller.error(new Error("aborted")) : controller.close())); },
    })) });
    const run = async () => { for await (const delta of streamChat(endpoint, { messages: hi, signal: abort.signal })) if (delta.type === "text") abort.abort(); };
    await expect(run()).rejects.toMatchObject({ code: "interrupted" });
  });
  it.each<[string, Answer]>([
    ["llama.cpp", { status: 400, json: { error: { code: 400, message: "request (70012 tokens) exceeds the available context size (65536 tokens), try increasing it", type: "exceed_context_size_error", n_prompt_tokens: 70012, n_ctx: 65536 } } }],
    ["LM Studio, inside the stream", { events: [{ type: "error", error: { type: "api_error", message: "The number of tokens to keep from the initial prompt is greater than the context length. Try to load the model with a larger context length, or provide a shorter input" } }] }],
    ["the published format", { status: 400, json: { type: "error", error: { type: "invalid_request_error", message: "prompt is too long: 210000 tokens > 200000 maximum" } } }],
  ])("recognises an overflow: %s", async (_name, answer) => {
    const { reply, sent } = ask([answer], { reasoning: "low" });
    await expect(reply).rejects.toMatchObject({ code: "overflow" });
    expect(sent).toHaveLength(1);
  });
  it.each<[string, unknown, string]>([
    ["a detail in words", { detail: "Method not allowed here" }, "Method not allowed here"],
    ["a bare message", { message: "Unauthorized" }, "Unauthorized"],
    ["an error in words", { error: "model not found" }, "model not found"],
  ])("shows %s", async (_name, json, message) => {
    await expect(ask([{ status: 404, json }]).reply).rejects.toMatchObject({ code: "refused", message });
  });
});

describe("usage", () => {
  it("adds the cached part where the program leaves it out, as llama.cpp does", async () => {
    const { reply } = ask([{ events: [start({ cache_read_input_tokens: 299, input_tokens: 17, output_tokens: 0 }), open(0, { type: "text", text: "" }), text(0, "x"), close(0), ...end("end_turn", { output_tokens: 27 })] }]);
    expect((await reply).usage).toEqual({ promptTokens: 316, completionTokens: 27, cachedTokens: 299 });
  });
  it("does not count it twice where it is included, as in LM Studio", () => {
    expect(promptTokensOf({ input_tokens: 422, cache_read_input_tokens: 256 }, 1500)).toBe(422);
    expect(promptTokensOf({ input_tokens: 5000, cache_read_input_tokens: 4000 }, 31_000)).toBe(9000);
    expect(promptTokensOf({ input_tokens: 10, cache_read_input_tokens: 20, cache_creation_input_tokens: 5 }, 100)).toBe(35);
    expect(promptTokensOf({ input_tokens: 10, cache_read_input_tokens: null }, 100)).toBe(10);
  });
  it("learns how an endpoint counts from the answers that cannot be read two ways", () => {
    // Text such as Chinese has far more tokens per character than the usual guess allows for.
    const known = {};
    expect(promptTokensOf({ input_tokens: 14_000 }, 20_000, known)).toBe(14_000);
    expect(promptTokensOf({ input_tokens: 8000, cache_read_input_tokens: 6000 }, 20_000, known)).toBe(14_000);
    const excludes = {};
    promptTokensOf({ input_tokens: 10, cache_read_input_tokens: 900 }, 3000, excludes);
    expect(promptTokensOf({ input_tokens: 5000, cache_read_input_tokens: 4900 }, 17_000, excludes)).toBe(9900);
  });
  it("is not misled by the length of an image", async () => {
    const events = (usage: Json) => [start(usage), open(0, { type: "text", text: "" }), text(0, "x"), close(0), ...end("end_turn", usage)];
    const image: ChatMessage[] = [{ role: "user", content: [{ type: "text", text: "y".repeat(1500) }, { type: "image_url", image_url: { url: `data:image/png;base64,${"A".repeat(200_000)}` } }] }];
    expect((await ask([{ events: events({ input_tokens: 1500, output_tokens: 1, cache_read_input_tokens: 1400 }) }], { messages: image }).reply).usage?.promptTokens).toBe(1500);
  });
  it("keeps the larger count when LM Studio leaves the image out of the last one", async () => {
    const { reply } = ask([{ events: [start({ input_tokens: 81, output_tokens: 0, cache_read_input_tokens: 0 }), open(0, { type: "text", text: "" }), text(0, "red"), close(0), ...end("max_tokens", { input_tokens: 18, output_tokens: 20, cache_read_input_tokens: 0 })] }]);
    expect((await reply).usage).toMatchObject({ promptTokens: 81, completionTokens: 20 });
  });
  it("is left out when the program does not count", async () => {
    expect((await ask([{ events: [{ type: "message_start", message: {} }, open(0, { type: "text", text: "x" }), { type: "message_stop" }] }]).reply).usage).toBeUndefined();
  });
});

const call = (id: string, city: string, argumentText = JSON.stringify({ city })) => ({ id, type: "function" as const, function: { name: "get_weather", arguments: argumentText } });
const story: ChatMessage[] = [
  { role: "system", content: "Be brief." }, { role: "user", content: "Weather in Oslo and Lima?" },
  { role: "assistant", content: "", reasoning_content: "Two calls.", tool_calls: [call("a", "Oslo"), call("b", "Lima")] },
  { role: "tool", tool_call_id: "a", content: "4 degrees" }, { role: "tool", tool_call_id: "b", content: "21 degrees" },
  { role: "assistant", content: "Oslo 4, Lima 21." }, { role: "user", content: "And Rome?" },
  { role: "assistant", content: "\n", tool_calls: [call("c", "Rome")] }, { role: "tool", tool_call_id: "c", content: "" }, { role: "user", content: "<notice>Two steps left.</notice>" },
  { role: "assistant", content: "Nothing came back." }, { role: "user", content: "Thanks" },
];

describe("writing a request", () => {
  it("puts all results of one round in the one user turn after it", () => {
    const { system, turns } = toTurns(story, true);
    expect(system).toBe("Be brief.");
    expect(turns.map((turn) => turn.role)).toEqual(["user", "assistant", "user", "assistant", "user", "assistant", "user", "assistant", "user"]);
    expect(turns[1]?.content).toEqual([{ type: "thinking", thinking: "Two calls.", signature: "" }, { type: "tool_use", id: "a", name: "get_weather", input: { city: "Oslo" } }, { type: "tool_use", id: "b", name: "get_weather", input: { city: "Lima" } }]);
    expect(turns[2]?.content).toEqual([{ type: "tool_result", tool_use_id: "a", content: "4 degrees" }, { type: "tool_result", tool_use_id: "b", content: "21 degrees" }]);
    expect(turns[6]?.content.map((block) => block.type)).toEqual(["tool_result", "text"]);
  });
  it("leaves out text that is only white space, which strict programs refuse", () => {
    expect(toTurns(story, true).turns[5]?.content.map((block) => block.type)).toEqual(["tool_use"]);
    expect(toTurns([{ role: "user", content: [{ type: "text", text: " " }, { type: "text", text: "x" }] }], true).turns[0]?.content).toEqual([{ type: "text", text: "x" }]);
  });
  it("is append-only: each turn's request begins with the one before, up to its last user turn", () => {
    for (const withThinking of [true, false]) {
      const ends = story.flatMap((message, index) => (message.role === "user" || (message.role === "tool" && story[index + 1]?.role !== "tool") ? [index + 1] : []));
      let before: ReturnType<typeof toTurns> | undefined;
      for (const length of ends) {
        const now = toTurns(story.slice(0, length), withThinking);
        if (before) {
          expect(now.system).toBe(before.system);
          expect(JSON.stringify(now.turns.slice(0, before.turns.length - 1))).toBe(JSON.stringify(before.turns.slice(0, -1)));
          // The last user turn may only have grown at its end.
          const last = before.turns.at(-1)?.content ?? [];
          expect(now.turns[before.turns.length - 1]?.content.slice(0, last.length)).toEqual(last);
        }
        before = now;
      }
    }
  });
  it("sends images as base64, or by address", () => {
    const { turns } = toTurns([{ role: "user", content: [{ type: "text", text: "What?" }, { type: "image_url", image_url: { url: "data:image/png;base64,iVBORw0KGgo=" } }, { type: "image_url", image_url: { url: "http://pictures/a.png" } }] }], true);
    expect(turns[0]?.content).toEqual([{ type: "text", text: "What?" }, { type: "image", source: { type: "base64", media_type: "image/png", data: "iVBORw0KGgo=" } }, { type: "image", source: { type: "url", url: "http://pictures/a.png" } }]);
  });
  it.each([["", {}], ["{}", {}], ['{"city":"Os', { invalid_arguments: '{"city":"Os' }], ["[1]", { value: [1] }], ["null", { value: null }]])("always sends stored arguments as an object: %s", (stored, input) => {
    expect(toTurns([...hi, { role: "assistant", content: "", tool_calls: [call("a", "", stored)] }], true).turns[1]?.content[0]).toMatchObject({ type: "tool_use", input });
  });
  it("names the tools and the choice the way the format does", () => {
    const { endpoint } = backend([]);
    const body = anthropicBody(endpoint, { messages: story, tools: [weather], toolChoice: "required", maxTokens: 500, sampling: { temperature: 0.6, top_p: 0.95, top_k: 20, min_p: 0.1, presence_penalty: 1 } });
    expect(body).toMatchObject({ system: "Be brief.", stream: true, max_tokens: 500, temperature: 0.6, top_p: 0.95, top_k: 20, tool_choice: { type: "any" }, tools: [{ name: "get_weather", description: "Weather.", input_schema: weather.function.parameters }] });
    for (const name of ["min_p", "presence_penalty", "thinking", "chat_template_kwargs"]) expect(body).not.toHaveProperty(name);
    expect(anthropicBody(endpoint, { messages: hi })).not.toHaveProperty("tools");
  });
  it("switches reasoning on and off, always below the reply's own limit", () => {
    const { endpoint } = backend([]);
    const of = (request: Partial<ChatRequest>) => anthropicBody(endpoint, { messages: hi, ...request });
    expect(of({ reasoning: "off" })).toMatchObject({ thinking: { type: "disabled" }, chat_template_kwargs: { enable_thinking: false } });
    expect(of({ reasoning: "low", maxTokens: 16_000 })).toMatchObject({ thinking: { type: "enabled", budget_tokens: 1024 }, chat_template_kwargs: { enable_thinking: true } });
    expect(of({ reasoning: "high", maxTokens: 64_000 })).toMatchObject({ thinking: { budget_tokens: 16_384 } });
    for (const maxTokens of [1025, 1500, 4000, 16_384]) expect((of({ reasoning: "high", maxTokens }).thinking as { budget_tokens: number }).budget_tokens).toBeLessThan(maxTokens);
    expect(of({ reasoning: "high", maxTokens: 1000 })).not.toHaveProperty("thinking");
  });
  it("asks in words for an answer in a given shape", () => {
    const { endpoint } = backend([]);
    const messages = anthropicBody(endpoint, { messages: hi, responseSchema: { type: "object" } }).messages as { content: { text?: string }[] }[];
    expect(messages).toHaveLength(1);
    expect(messages[0]?.content[1]?.text).toContain('{"type":"object"}');
  });
});

describe("custom settings", () => {
  it("uses the path, headers, key and extra fields", async () => {
    const { reply, sent, endpoint } = ask([{ events: plain() }, { json: { data: [{ id: "m" }] } }], { reasoning: "off" }, { apiPath: "/api/v3", key: "k1", headers: { "X-Team": "blue" }, extraBody: { max_tokens: 77, service: { tier: 1 }, thinking: { type: "adaptive" } } });
    await reply;
    expect(sent[0]).toMatchObject({ url: "http://model:1/api/v3/messages", body: { max_tokens: 77, service: { tier: 1 }, thinking: { type: "adaptive" }, model: endpoint.model } });
    expect(Object.fromEntries(new Headers(sent[0]?.headers))).toEqual({ "content-type": "application/json", "anthropic-version": "2023-06-01", "x-api-key": "k1", "x-team": "blue" });
    await listModels(endpoint);
    expect(sent[1]?.url).toBe("http://model:1/api/v3/models?limit=1000");
  });
  it("a header set by hand replaces the usual one, however it is written", () => {
    const { endpoint } = backend([]);
    expect(new Headers(headersFor({ ...endpoint, key: "k1", headers: { "X-Api-Key": "mine", "Anthropic-Version": "2024-01-01" } })).get("x-api-key")).toBe("mine");
    expect(new Headers(headersFor({ ...endpoint, headers: { "Anthropic-Version": "2024-01-01" } })).get("anthropic-version")).toBe("2024-01-01");
    expect(new Headers(headersFor({ ...endpoint, kind: "openai", key: "k1", headers: { Authorization: "Basic abc" } })).get("authorization")).toBe("Basic abc");
  });
});

describe("optional fields a program refuses", () => {
  const no = (message: string, status = 400): Answer => ({ status, json: { type: "error", error: { type: "invalid_request_error", message } } });
  const full: Partial<ChatRequest> = { messages: story, reasoning: "low", sampling: { temperature: 0.6, top_p: 0.9 } };
  const hasThinkingBlock = (body: Json | undefined) => JSON.stringify(body?.messages).includes('"type":"thinking"');

  it.each<[string, string, (body: Json) => boolean]>([
    ["the template switch", "chat_template_kwargs: Extra inputs are not permitted", (body) => "chat_template_kwargs" in body],
    ["thinking", "request.thinking.type: Invalid discriminator value. Expected 'enabled'", (body) => "thinking" in body],
    ["sampling", "`temperature` may only be set to 1 when thinking is enabled.", (body) => "temperature" in body || "top_p" in body],
    ["replayed thinking", "messages.1.content.0.thinking.signature: Field required", hasThinkingBlock],
    ["replayed thinking, not named", "request.messages.1.content.0.type: Invalid discriminator value. Expected 'text' | 'image' | 'tool_use'", hasThinkingBlock],
  ])("drops only %s, once, and remembers", async (_name, message, has) => {
    const { endpoint, sent } = backend(({ body }) => (has(body) ? no(message) : { events: plain() }));
    await completeChat(endpoint, { messages: hi, ...full });
    expect(sent.map(({ body }) => has(body))).toEqual([true, false]);
    const others = [(b: Json) => "chat_template_kwargs" in b, (b: Json) => "thinking" in b, (b: Json) => "temperature" in b, hasThinkingBlock].filter((check) => check(sent[1]?.body as Json));
    expect(others).toHaveLength(3);
    await completeChat(endpoint, { messages: hi, ...full });
    expect(sent).toHaveLength(3);
    // Another model there may well take it.
    await completeChat({ ...endpoint, model: `${endpoint.model}-other` }, { messages: hi, ...full });
    expect(sent).toHaveLength(5);
  });
  it("copes with one refusal after another, also with status 422", async () => {
    const { endpoint, sent } = backend(({ body }) => {
      const extra = ["chat_template_kwargs", "thinking", "temperature"].find((name) => name in body);
      return extra ? { status: 422, json: { detail: [{ type: "extra_forbidden", loc: ["body", extra], msg: "Extra inputs are not permitted" }] } } : { events: plain() };
    });
    await completeChat(endpoint, { messages: hi, ...full });
    expect(sent).toHaveLength(4);
  });
  it("does not fail a request that was under way while another found out", async () => {
    const { endpoint, sent } = backend(({ body }) => ("chat_template_kwargs" in body ? no("chat_template_kwargs is unknown") : { events: plain() }));
    const both = await Promise.all([1, 2].map(() => completeChat(endpoint, { messages: hi, reasoning: "off" })));
    expect(both.map((reply) => reply.message.content)).toEqual(["ok", "ok"]);
    expect(sent).toHaveLength(4);
  });
  it.each([400, 422, 500, 401])("never retries for ever (status %s)", async (status) => {
    const { endpoint, sent } = backend(() => no("thinking temperature chat_template_kwargs signature", status));
    await expect(completeChat(endpoint, { messages: hi, ...full })).rejects.toMatchObject({ code: "refused" });
    expect(sent.length).toBeLessThanOrEqual(5);
    if (status !== 400 && status !== 422) expect(sent).toHaveLength(1);
  });
  it("gives up when the refused field was set by hand, and says why", async () => {
    const { endpoint, sent } = backend(({ body }) => ("thinking" in body ? no("thinking: not supported") : { events: plain() }), { extraBody: { thinking: { type: "adaptive" } } });
    await expect(completeChat(endpoint, { messages: hi })).rejects.toThrow("thinking: not supported");
    expect(sent.length).toBeLessThanOrEqual(2);
  });
  it("does not retry a refusal about something else", async () => {
    const { reply, sent } = ask([no("model: not found")], full);
    await expect(reply).rejects.toThrow("model: not found");
    expect(sent).toHaveLength(1);
  });
});

it("does not learn from a field somebody set by hand, nor from another connection", async () => {
  const sampling = { temperature: 0.1 };
  const refusing = (sent: Sent): Answer => (typeof (sent.body as Json).temperature === "string" ? { status: 400, json: { error: { message: "temperature must be a number" } } } : { events: plain() });
  const shared = { baseUrl: "http://shared-by-two", model: "shared-by-two", connection: "one" };
  const mine = backend(refusing, { ...shared, connection: "two", extraBody: { temperature: "x" } });
  await expect(completeChat(mine.endpoint, { messages: hi, sampling })).rejects.toMatchObject({ code: "refused" });
  expect(mine.sent).toHaveLength(1);
  const theirs = backend(refusing, shared);
  await completeChat(theirs.endpoint, { messages: hi, sampling });
  expect(theirs.sent[0]?.body).toMatchObject({ temperature: 0.1 });
});

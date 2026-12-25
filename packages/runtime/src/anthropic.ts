import { randomUUID } from "node:crypto";
import { eventData } from "./events.ts";
import { apiUrl, headersFor, readFailure, refusal, statusInStream } from "./http.ts";
import type { ChatDelta, ChatMessage, ChatRequest, ContentPart, ModelEndpoint, ToolCall, Usage } from "./types.ts";
import { ModelError } from "./types.ts";

/*
 * The Anthropic-style messages format, as local model programs serve it. Shapes were taken from real streams of
 * llama.cpp, LM Studio and Ollama; where they differ from the published format, the comment says how.
 */

type Block =
  | { type: "text"; text: string }
  | { type: "thinking"; thinking: string; signature: string }
  | { type: "image"; source: { type: "base64"; media_type: string; data: string } | { type: "url"; url: string } }
  | { type: "tool_use"; id: string; name: string; input: unknown }
  | { type: "tool_result"; tool_use_id: string; content: string };
type Turn = { role: "user" | "assistant"; content: Block[] };

const isObject = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);
/** A call's arguments must be an object here. Text that is not one is kept, so the model sees what it wrote. */
function inputOf(text: string): unknown {
  try { const value: unknown = JSON.parse(text || "{}"); return isObject(value) ? value : { value }; } catch { return { invalid_arguments: text }; }
}
function blocksOf(content: string | ContentPart[]): Block[] {
  // Text that is only white space is refused by programs that keep to the format; LM Studio's own replies contain it.
  const textBlock = (text: string): Block[] => (text.trim() ? [{ type: "text", text }] : []);
  if (typeof content === "string") return textBlock(content);
  return content.flatMap((part): Block[] => {
    if (part.type === "text") return textBlock(part.text);
    const data = /^data:([^;,]+);base64,(.*)$/s.exec(part.image_url.url);
    return [{ type: "image", source: data ? { type: "base64", media_type: data[1] as string, data: data[2] as string } : { type: "url", url: part.image_url.url } }];
  });
}

/** Turns the conversation into alternating turns. Results of one round of calls must all sit in the one user turn after it. */
export function toTurns(messages: readonly ChatMessage[], withThinking: boolean): { system: string; turns: Turn[] } {
  let lead = 0;
  while (messages[lead]?.role === "system") lead++;
  const system = messages.slice(0, lead).map((message) => message.content as string).join("\n\n");
  const turns: Turn[] = [];
  const add = (role: Turn["role"], blocks: Block[]) => {
    if (!blocks.length) return;
    const last = turns.at(-1);
    if (last?.role === role) last.content.push(...blocks); else turns.push({ role, content: blocks });
  };
  for (const message of messages.slice(lead)) {
    if (message.role === "assistant") {
      add("assistant", [
        ...(withThinking && message.reasoning_content ? [{ type: "thinking" as const, thinking: message.reasoning_content, signature: "" }] : []),
        ...blocksOf(message.content),
        ...(message.tool_calls ?? []).map((call) => ({ type: "tool_use" as const, id: call.id, name: call.function.name, input: inputOf(call.function.arguments) })),
      ]);
    } else if (message.role === "tool") add("user", [{ type: "tool_result", tool_use_id: message.tool_call_id, content: message.content }]);
    else add("user", blocksOf(message.content));
  }
  return { system, turns };
}

const budgets = { low: 1024, medium: 4096, high: 16_384 } as const;

/** Parts of a request that not every program takes. What one refuses is left out for it from then on. */
type Extra = "chat_template_kwargs" | "thinking" | "replayed thinking" | "sampling";
const refused = new Map<string, Set<Extra>>();
const extrasFor = (endpoint: ModelEndpoint): Set<Extra> => {
  const key = `${endpoint.connection ?? ""} ${endpoint.baseUrl}${endpoint.apiPath ?? ""} ${endpoint.model}`;
  let known = refused.get(key);
  if (!known) refused.set(key, (known = new Set()));
  return known;
};

export function anthropicBody(endpoint: ModelEndpoint, request: ChatRequest, without: ReadonlySet<Extra> = new Set()): Record<string, unknown> {
  const { system, turns } = toTurns(request.messages, !without.has("replayed thinking"));
  if (request.responseSchema) {
    // The format's own option for this is ignored by the local programs tested, so the model is asked in words.
    const ask: Block = { type: "text", text: `Answer with one JSON value that matches this schema, and nothing else:\n${JSON.stringify(request.responseSchema)}` };
    if (turns.at(-1)?.role === "user") turns.at(-1)?.content.push(ask); else turns.push({ role: "user", content: [ask] });
  }
  const maxTokens = request.maxTokens ?? 8192;
  const { temperature, top_p, top_k } = request.sampling ?? {};
  const thinking = !request.reasoning ? undefined
    : request.reasoning === "off" ? { type: "disabled" }
    : maxTokens > 1024 ? { type: "enabled", budget_tokens: Math.min(budgets[request.reasoning], Math.max(1024, Math.floor(maxTokens / 2))) } : undefined;
  return {
    model: endpoint.model, max_tokens: maxTokens, stream: true, messages: turns,
    ...(system ? { system } : {}),
    ...(request.tools?.length ? {
      tools: request.tools.map(({ function: { name, description, parameters } }) => ({ name, description, input_schema: parameters })),
      tool_choice: { type: request.toolChoice === "required" ? "any" : (request.toolChoice ?? "auto") },
    } : {}),
    ...(without.has("sampling") ? {} : { ...(temperature === undefined ? {} : { temperature }), ...(top_p === undefined ? {} : { top_p }), ...(top_k === undefined ? {} : { top_k }) }),
    ...(thinking && !without.has("thinking") ? { thinking } : {}),
    // llama.cpp does not act on `thinking: disabled`; this is its own switch.
    ...(request.reasoning && !without.has("chat_template_kwargs") ? { chat_template_kwargs: { enable_thinking: request.reasoning !== "off" } } : {}),
    ...endpoint.extraBody,
  };
}

/** Which optional part a refusal is about, if any is left to drop. */
function toDrop(message: string, body: Record<string, unknown>, known: ReadonlySet<Extra>, replays: boolean, own: Record<string, unknown> = {}): Extra | undefined {
  // A field the person set by hand is theirs to correct.
  const sends = (name: string) => name in body && !(name in own);
  const mentions: [Extra, RegExp, boolean][] = [
    ["chat_template_kwargs", /chat_template_kwargs/i, sends("chat_template_kwargs")],
    // Some only say that a block of an earlier message has a type they do not know.
    ["replayed thinking", /signature|thinking.{0,40}block|messages\.\d+.{0,40}thinking|messages\.\d+\.content\.\d+(\.type)?: (invalid|input tag)/i, replays],
    // Before thinking, because a refused temperature is often explained by it.
    ["sampling", /temperature|top_p|top_k/i, ["temperature", "top_p", "top_k"].some(sends)],
    ["thinking", /thinking|budget_tokens/i, sends("thinking")],
  ];
  return mentions.find(([extra, pattern, sent]) => sent && !known.has(extra) && pattern.test(message))?.[0];
}

type WireUsage = { input_tokens?: number; output_tokens?: number; cache_read_input_tokens?: number | null; cache_creation_input_tokens?: number | null };
type Event = {
  type?: string; index?: number;
  message?: { usage?: WireUsage; model?: unknown };
  content_block?: { type?: string; id?: string; name?: string; input?: unknown; text?: string; thinking?: string };
  delta?: { type?: string; text?: string; thinking?: string; partial_json?: string; stop_reason?: string | null };
  usage?: WireUsage;
  error?: { type?: string; message?: string } | string;
};

/** What an endpoint's earlier answers showed about how it counts. */
export type Counting = { excludesCache?: boolean; perCharacter?: number };
const countings = new Map<string, Counting>();
const countingFor = (endpoint: ModelEndpoint): Counting => {
  const key = `${endpoint.baseUrl} ${endpoint.model}`;
  let known = countings.get(key);
  if (!known) countings.set(key, (known = {}));
  return known;
};

/**
 * The format says `input_tokens` leaves out what came from the cache. LM Studio includes it.
 * An answer that cannot be read both ways settles it for that endpoint. Until then, the one closer to what
 * the request's length suggests is taken, using what an answer without any cache showed for this model.
 */
export function promptTokensOf(usage: WireUsage, characters: number, known: Counting = {}): number {
  const input = usage.input_tokens ?? 0;
  const cached = (usage.cache_read_input_tokens ?? 0) + (usage.cache_creation_input_tokens ?? 0);
  if (!cached) { if (input > 200 && characters) known.perCharacter = input / characters; return input; }
  if (input < cached) known.excludesCache = true;
  if (known.excludesCache) return input + cached;
  const expected = characters * (known.perCharacter ?? 0.29);
  return Math.abs(input + cached - expected) < Math.abs(input - expected) ? input + cached : input;
}

/** Counts are running totals, so later ones replace earlier ones. LM Studio leaves images out of the last prompt count, so the larger one is kept. */
function addUsage(before: WireUsage | undefined, counted: WireUsage): WireUsage {
  const next: WireUsage = { ...before, ...Object.fromEntries(Object.entries(counted).filter(([, value]) => typeof value === "number")) };
  if (before?.input_tokens !== undefined) next.input_tokens = Math.max(before.input_tokens, next.input_tokens ?? 0);
  return next;
}
const imageCharacters = (messages: readonly ChatMessage[]): number =>
  messages.flatMap((message) => (typeof message.content === "string" ? [] : message.content)).reduce((sum, part) => sum + (part.type === "image_url" ? part.image_url.url.length : 0), 0);

/** Any other stop reason is told apart by whether a call was made, because not every program says `tool_use`. */
const cutShort = new Set(["max_tokens", "model_context_window_exceeded"]);

export async function* streamMessages(endpoint: ModelEndpoint, request: ChatRequest): AsyncGenerator<ChatDelta> {
  const known = extrasFor(endpoint);
  const replays = request.messages.some((message) => message.role === "assistant" && message.reasoning_content);
  // This request's own view: another one may add to what is known while this one is under way.
  const without = new Set(known);
  // Pictures are not in the length, so nothing about tokens per character is learned from such a request.
  const pictures = imageCharacters(request.messages);
  let response: Response;
  let size: number;
  for (;;) {
    const body = anthropicBody(endpoint, request, without);
    const text = JSON.stringify(body);
    size = text.length - pictures;
    try {
      response = await endpoint.fetch(apiUrl(endpoint, "/messages"), { method: "POST", headers: headersFor(endpoint), body: text, ...(request.signal ? { signal: request.signal } : {}) });
    } catch (error) {
      if (request.signal?.aborted) throw new ModelError("interrupted", "Stopped.");
      throw error;
    }
    if (response.ok && response.body) break;
    const failure = await readFailure(response);
    const drop = (response.status === 400 || response.status === 422) && failure.code === "refused" ? toDrop(failure.message, body, without, replays, endpoint.extraBody) : undefined;
    if (!drop) throw failure;
    without.add(drop);
    known.add(drop);
  }

  /** The call each open block belongs to, and what each call was given at its start. */
  const blocks = new Map<number, ToolCall | undefined>();
  const calls: ToolCall[] = [];
  const given = new Map<ToolCall, unknown>();
  let content = "";
  let reasoning = "";
  let stop = "";
  let ended = false;
  let usage: WireUsage | undefined;
  let model = "";
  const events = response.headers.get("content-type")?.includes("application/json") ? wholeReply(await response.text()) : eventData(response.body as ReadableStream<Uint8Array>);
  for await (const data of events) {
    let event: Event;
    try { event = JSON.parse(data) as Event; } catch { continue; }
    if (event.type === "error" || event.error) {
      const message = typeof event.error === "string" ? event.error : (event.error?.message ?? "The model backend failed.");
      throw refusal(message, { status: content || reasoning || calls.length ? undefined : statusInStream(event.error ?? {}) });
    }
    if (typeof event.message?.model === "string") model ||= event.message.model;
    const counted = event.message?.usage ?? event.usage;
    if (counted) usage = addUsage(usage, counted);
    const index = event.index ?? 0;
    if (event.type === "content_block_start" && event.content_block) {
      const block = event.content_block;
      blocks.set(index, undefined);
      if (block.type === "tool_use") {
        const call: ToolCall = { id: block.id || `call_${randomUUID().slice(0, 8)}`, type: "function", function: { name: block.name ?? "", arguments: "" } };
        blocks.set(index, call);
        given.set(call, block.input);
        calls.push(call);
        yield { type: "tool", name: call.function.name };
      }
      if (block.type === "text" && block.text) { content += block.text; yield { type: "text", text: block.text }; }
      if (block.type === "thinking" && block.thinking) { reasoning += block.thinking; yield { type: "reasoning", text: block.thinking }; }
    } else if (event.type === "content_block_delta" && event.delta) {
      const { text, thinking, partial_json: json } = event.delta;
      if (text) { content += text; yield { type: "text", text }; }
      if (thinking) { reasoning += thinking; yield { type: "reasoning", text: thinking }; }
      const call = blocks.get(index);
      if (json && call) call.function.arguments += json;
    } else if (event.type === "message_delta" && event.delta?.stop_reason) stop = event.delta.stop_reason;
    else if (event.type === "message_stop") { ended = true; break; }
  }
  if (!stop && !ended && request.signal?.aborted) throw new ModelError("interrupted", "Stopped.");
  if (!stop && !ended) throw new ModelError("unreachable", "The model backend stopped mid-reply.");
  if (stop === "refusal" && !content && !calls.length) throw new ModelError("refused", "The model declined to answer.");
  // Some programs give the arguments whole at the start instead of in pieces.
  for (const [call, input] of given) if (!call.function.arguments) call.function.arguments = JSON.stringify(isObject(input) ? input : {});
  const counts: Usage | undefined = usage && {
    promptTokens: promptTokensOf(usage, size, pictures ? { ...countingFor(endpoint) } : countingFor(endpoint)), completionTokens: usage.output_tokens ?? 0,
    ...(typeof usage.cache_read_input_tokens === "number" ? { cachedTokens: usage.cache_read_input_tokens } : {}),
  };
  yield { type: "done", message: { content, reasoning, toolCalls: calls }, finish: cutShort.has(stop) ? "length" : calls.length ? "tool_calls" : "stop", ...(counts ? { usage: counts } : {}), ...(model ? { model } : {}) };
}

/** A program that ignores `stream` answers in one piece; it is read as if it had come in pieces. */
async function* wholeReply(text: string): AsyncGenerator<string> {
  const message = JSON.parse(text) as { type?: string; model?: unknown; error?: unknown; content?: Record<string, unknown>[]; stop_reason?: string; usage?: WireUsage };
  if (message.error) { yield text; return; }
  if (!Array.isArray(message.content)) throw new ModelError("refused", "The answer is not in the Anthropic-style messages format. Check the kind and the API path of this connection.");
  yield JSON.stringify({ type: "message_start", message: { model: message.model } });
  for (const [index, block] of message.content.entries()) yield JSON.stringify({ type: "content_block_start", index, content_block: block });
  yield JSON.stringify({ type: "message_delta", delta: { stop_reason: message.stop_reason ?? "end_turn" }, usage: message.usage });
}

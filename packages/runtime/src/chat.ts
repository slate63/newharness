import { randomUUID } from "node:crypto";
import { streamMessages } from "./anthropic.ts";
import { eventData } from "./events.ts";
import { apiUrl, causeOf, headersFor, readFailure, refusal, statusInStream } from "./http.ts";
import type { ChatDelta, ChatRequest, ModelEndpoint, ToolCall, Usage } from "./types.ts";
import { ModelError } from "./types.ts";

/** Reasoning is switched per kind of backend, because there is no common field for it. */
function reasoningFields(endpoint: ModelEndpoint, request: ChatRequest): Record<string, unknown> {
  if (!request.reasoning) return {};
  const off = request.reasoning === "off";
  switch (endpoint.kind) {
    case "llamacpp": case "vllm":
      return { chat_template_kwargs: { enable_thinking: !off }, ...(off ? {} : { reasoning_effort: request.reasoning }) };
    default:
      return { reasoning_effort: off ? "none" : request.reasoning };
  }
}

export function requestBody(endpoint: ModelEndpoint, request: ChatRequest): Record<string, unknown> {
  const local = endpoint.kind === "llamacpp";
  const { temperature, top_p, presence_penalty, ...rest } = request.sampling ?? {};
  return {
    model: endpoint.model,
    messages: request.messages,
    stream: true,
    stream_options: { include_usage: true },
    ...(request.tools?.length ? { tools: request.tools, tool_choice: request.toolChoice ?? "auto" } : {}),
    ...(request.maxTokens ? { max_tokens: request.maxTokens } : {}),
    ...(temperature === undefined ? {} : { temperature }),
    ...(top_p === undefined ? {} : { top_p }),
    ...(presence_penalty === undefined ? {} : { presence_penalty }),
    ...(endpoint.kind === "openai" ? {} : rest),
    ...(request.seed === undefined ? {} : { seed: request.seed }),
    ...(request.responseSchema
      ? { response_format: { type: "json_schema", json_schema: { name: "answer", strict: true, schema: request.responseSchema } } }
      : {}),
    ...(local ? { cache_prompt: true, id_slot: 0 } : {}),
    ...reasoningFields(endpoint, request),
    ...endpoint.extraBody,
  };
}

type Chunk = {
  model?: unknown;
  choices?: { delta?: { content?: string | null; reasoning_content?: string | null; reasoning?: string | null;
    tool_calls?: { index?: number; id?: string; function?: { name?: string; arguments?: string | object } }[] }; finish_reason?: string | null }[];
  usage?: { prompt_tokens?: number; completion_tokens?: number; prompt_tokens_details?: { cached_tokens?: number } } | null;
  timings?: { prompt_ms?: number; predicted_per_second?: number; cache_n?: number };
  error?: { message?: string; n_ctx?: unknown; code?: unknown; type?: unknown } | string;
};

/** One streamed reply. Always ends with a `done` delta or throws a `ModelError`. */
export async function* streamChat(endpoint: ModelEndpoint, request: ChatRequest): AsyncGenerator<ChatDelta> {
  if (endpoint.kind !== "anthropic") return yield* streamCompletions(endpoint, request);
  let started = false;
  try {
    for await (const delta of streamMessages(endpoint, request)) { started = true; yield delta; }
  } catch (error) {
    if (error instanceof ModelError) throw error;
    if (request.signal?.aborted) throw new ModelError("interrupted", "Stopped.");
    throw new ModelError("unreachable", started ? `The model backend stopped mid-reply: ${causeOf(error)}` : `The model backend could not be reached: ${causeOf(error)}`);
  }
}

async function* streamCompletions(endpoint: ModelEndpoint, request: ChatRequest): AsyncGenerator<ChatDelta> {
  let response: Response;
  try {
    response = await endpoint.fetch(apiUrl(endpoint, "/chat/completions"), {
      method: "POST", headers: headersFor(endpoint), body: JSON.stringify(requestBody(endpoint, request)),
      ...(request.signal ? { signal: request.signal } : {}),
    });
  } catch (error) {
    if (request.signal?.aborted) throw new ModelError("interrupted", "Stopped.");
    throw new ModelError("unreachable", `The model backend could not be reached: ${causeOf(error)}`);
  }
  if (!response.ok || !response.body) throw await readFailure(response);
  let content = "";
  let reasoning = "";
  let finish = "";
  let usage: Usage | undefined;
  let model = "";
  const calls = new Map<number, ToolCall>();
  let latest = -1;
  try {
    for await (const data of eventData(response.body)) {
      if (data === "[DONE]") break;
      let chunk: Chunk;
      try { chunk = JSON.parse(data) as Chunk; } catch { continue; }
      if (chunk.error) {
        const message = typeof chunk.error === "string" ? chunk.error : (chunk.error.message ?? "The model backend failed.");
        throw refusal(message, { ...(typeof chunk.error === "object" ? { limit: chunk.error.n_ctx, code: chunk.error.code } : {}), status: content || reasoning || calls.size ? undefined : statusInStream(chunk.error) });
      }
      if (typeof chunk.model === "string") model ||= chunk.model;
      if (chunk.usage) {
        const cached = chunk.usage.prompt_tokens_details?.cached_tokens ?? chunk.timings?.cache_n;
        usage = {
          promptTokens: chunk.usage.prompt_tokens ?? 0,
          completionTokens: chunk.usage.completion_tokens ?? 0,
          ...(cached === undefined ? {} : { cachedTokens: cached }),
          ...(chunk.timings?.prompt_ms === undefined ? {} : { promptMs: chunk.timings.prompt_ms }),
          ...(chunk.timings?.predicted_per_second === undefined ? {} : { tokensPerSecond: chunk.timings.predicted_per_second }),
        };
      }
      const choice = chunk.choices?.[0];
      if (!choice) continue;
      if (choice.finish_reason) finish = choice.finish_reason;
      const thought = choice.delta?.reasoning_content ?? choice.delta?.reasoning;
      if (thought) { reasoning += thought; yield { type: "reasoning", text: thought }; }
      if (choice.delta?.content) { content += choice.delta.content; yield { type: "text", text: choice.delta.content }; }
      for (const part of choice.delta?.tool_calls ?? []) {
        // Some backends omit the index; a new id then means a new call.
        const index = part.index ?? (part.id && part.id !== calls.get(latest)?.id ? latest + 1 : Math.max(latest, 0));
        latest = index;
        let call = calls.get(index);
        if (!call) {
          call = { id: part.id || `call_${randomUUID().slice(0, 8)}`, type: "function", function: { name: "", arguments: "" } };
          calls.set(index, call);
        }
        if (part.function?.name) {
          call.function.name += part.function.name;
          yield { type: "tool", name: call.function.name };
        }
        const text = part.function?.arguments;
        if (text) call.function.arguments += typeof text === "string" ? text : JSON.stringify(text);
      }
    }
  } catch (error) {
    if (error instanceof ModelError) throw error;
    if (request.signal?.aborted) throw new ModelError("interrupted", "Stopped.");
    throw new ModelError("unreachable", `The model backend stopped mid-reply: ${causeOf(error)}`);
  }
  if (!finish) throw new ModelError("unreachable", "The model backend stopped mid-reply.");
  yield { type: "done", message: { content, reasoning, toolCalls: [...calls.values()] }, finish, ...(usage ? { usage } : {}), ...(model ? { model } : {}) };
}

/** Collects a whole reply; for titles, summaries, probes and tests. */
export async function completeChat(endpoint: ModelEndpoint, request: ChatRequest): Promise<Extract<ChatDelta, { type: "done" }>> {
  for await (const delta of streamChat(endpoint, request)) if (delta.type === "done") return delta;
  throw new ModelError("unreachable", "The model backend sent no reply.");
}

import { completeChat } from "./chat.ts";
import { type ContextLength, listedLength } from "./context.ts";
import { apiUrl, causeOf, headersFor, readFailure } from "./http.ts";
import { ModelError, type ModelEndpoint, type ToolDefinition } from "./types.ts";

async function getJson<T>(endpoint: ModelEndpoint, path: string, body?: unknown, signal?: AbortSignal): Promise<T> {
  let response: Response;
  try {
    response = await endpoint.fetch(path.startsWith("/v1/") ? apiUrl(endpoint, path.slice(3)) : `${endpoint.baseUrl}${path}`, {
      headers: headersFor(endpoint), signal: AbortSignal.any([AbortSignal.timeout(20_000), ...(signal ? [signal] : [])]),
      ...(body === undefined ? {} : { method: "POST", body: JSON.stringify(body) }),
    });
  } catch (error) {
    throw new ModelError("unreachable", causeOf(error));
  }
  if (!response.ok) throw await readFailure(response);
  try { return (await response.json()) as T; } catch { throw new ModelError("refused", "the answer was not JSON, so this may not be the right address or API path"); }
}

export type ModelPurpose = "chat" | "embedding" | "transcription" | "speech";
export type DiscoveredModel = { id: string; purpose: ModelPurpose; length?: ContextLength };

// The short ones count only as a word of their own, so that a chat model whose name merely holds the letters stays one.
const hears = /whisper|transcri|(?<![a-z])asr(?![a-z])/i;
const speaks = /kokoro|speech|(?<![a-z])tts(?![a-z])/i;
/** What a model is for, by its name alone. It is a first guess: an administrator may give any role to any model. */
export function purposeOf(id: string): ModelPurpose {
  if (/embed|bge-|e5-/i.test(id)) return "embedding";
  if (hears.test(id)) return "transcription";
  return speaks.test(id) ? "speech" : "chat";
}

export async function listModels(endpoint: ModelEndpoint): Promise<DiscoveredModel[]> {
  const list = await getJson<{ data?: { id: string }[] }>(endpoint, endpoint.kind === "anthropic" ? "/v1/models?limit=1000" : "/v1/models");
  const data = list.data ?? [];
  return data.map((entry) => ({ id: entry.id, purpose: purposeOf(entry.id), length: listedLength(entry, data) }));
}


/** Backends whose prompt cache was shown to hold and to report itself; see decision record 0001. */
export function cacheIsConfirmed(kind: ModelEndpoint["kind"]): boolean {
  return kind === "llamacpp";
}

/** More slots than any program has; only so that one which answers to every number is not asked for ever. */
const mostSlots = 256;

/**
 * Empties all of the program's slots, so the next user's prompt is never matched against this one's. They are gone through
 * until there are no more: any of them may have been used, whatever number of requests at once is set now.
 */
export async function clearSlots(endpoint: ModelEndpoint): Promise<"cleared" | "unsupported" | "failed"> {
  let failed = false;
  for (let slot = 0; slot < mostSlots; slot++) {
    let response: Response;
    let emptied: unknown;
    try {
      response = await endpoint.fetch(`${endpoint.baseUrl}/slots/${slot}?action=erase`, { method: "POST", headers: headersFor(endpoint), body: "{}", signal: AbortSignal.timeout(20_000) });
      const text = await response.text();
      try { emptied = (JSON.parse(text) as { id_slot?: unknown } | null)?.id_slot; } catch { /* not llama.cpp's own answer */ }
    } catch { return "failed"; }
    if (response.ok) {
      // llama.cpp names the slot it emptied. What does not is another program, whose numbers mean nothing.
      if (emptied !== slot) break;
      continue;
    }
    // Only these say that there is no such request. A wrong key, for one, says nothing about it.
    if (slot === 0) return [404, 405, 501].includes(response.status) ? "unsupported" : "failed";
    // To a slot it does not have, llama.cpp answers 400.
    if ([400, 404].includes(response.status)) break;
    // One that cannot be emptied must not keep the others from it.
    if (failed) break;
    failed = true;
  }
  return failed ? "failed" : "cleared";
}

/** `signal` ends the request, so that the program can go on with the next one. */
export async function embed(endpoint: ModelEndpoint, input: string[], signal?: AbortSignal): Promise<number[][]> {
  const answer = await getJson<{ data: { embedding: number[]; index: number }[] }>(endpoint, "/v1/embeddings", { model: endpoint.model, input }, signal);
  return answer.data.sort((a, b) => a.index - b.index).map((entry) => entry.embedding);
}

export type ProbeResult = { tools: boolean; reasoning: boolean; reportsCache: boolean; detail: string; /** What the program calls the model that answered. */ model?: string };

const probeTool: ToolDefinition = {
  type: "function",
  function: {
    name: "record_number", description: "Records a number.",
    parameters: { type: "object", properties: { value: { type: "integer", description: "The number to record" } }, required: ["value"] },
  },
};

/** A real round trip that must produce a tool call. A template name is not evidence. */
export async function probeModel(endpoint: ModelEndpoint, signal?: AbortSignal): Promise<ProbeResult> {
  const reply = await completeChat(endpoint, {
    messages: [{ role: "user", content: "Use the record_number tool to record the number 42." }],
    tools: [probeTool], maxTokens: 2000, seed: 1, sampling: { temperature: 0 }, ...(signal ? { signal } : {}),
  });
  const call = reply.message.toolCalls[0];
  let value: unknown;
  try { value = (JSON.parse(call?.function.arguments ?? "{}") as { value?: unknown }).value; } catch { /* reported below */ }
  const tools = call?.function.name === "record_number" && Number(value) === 42;
  return {
    tools, reasoning: reply.message.reasoning.length > 0, reportsCache: reply.usage?.cachedTokens !== undefined,
    ...(reply.model === undefined ? {} : { model: reply.model }),
    detail: tools ? "The model made a correct tool call." : "The model answered but did not make a correct tool call.",
  };
}

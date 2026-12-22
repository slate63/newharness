import { completeChat } from "./chat.ts";
import { contextLength, type ContextLength, listedLength } from "./context.ts";
import { apiUrl, causeOf, headersFor, readFailure } from "./http.ts";
import { ModelError, type ModelEndpoint, type ToolDefinition } from "./types.ts";

async function getJson<T>(endpoint: ModelEndpoint, path: string, body?: unknown): Promise<T> {
  let response: Response;
  try {
    response = await endpoint.fetch(path.startsWith("/v1/") ? apiUrl(endpoint, path.slice(3)) : `${endpoint.baseUrl}${path}`, {
      headers: headersFor(endpoint), signal: AbortSignal.timeout(20_000),
      ...(body === undefined ? {} : { method: "POST", body: JSON.stringify(body) }),
    });
  } catch (error) {
    throw new ModelError("unreachable", causeOf(error));
  }
  if (!response.ok) throw await readFailure(response);
  try { return (await response.json()) as T; } catch { throw new ModelError("refused", "the answer was not JSON, so this may not be the right address or API path"); }
}

export type DiscoveredModel = { id: string; purpose: "chat" | "embedding"; length?: ContextLength };

export const purposeOf = (id: string): "chat" | "embedding" => (/embed|bge-|e5-/i.test(id) ? "embedding" : "chat");

export async function listModels(endpoint: ModelEndpoint): Promise<DiscoveredModel[]> {
  const list = await getJson<{ data?: { id: string }[] }>(endpoint, endpoint.kind === "anthropic" ? "/v1/models?limit=1000" : "/v1/models");
  const data = list.data ?? [];
  return data.map((entry) => ({ id: entry.id, purpose: purposeOf(entry.id), length: listedLength(entry, data) }));
}

/** The length in force for this model, where the backend says. */
export async function contextSize(endpoint: ModelEndpoint): Promise<number | undefined> { return (await contextLength(endpoint)).size; }

/** Backends whose prompt cache was shown to hold and to report itself; see decision record 0001. */
export function cacheIsConfirmed(kind: ModelEndpoint["kind"]): boolean {
  return kind === "bundled" || kind === "llamacpp";
}

/** Empties the model's slot so the next user's prompt is never matched against this one's. */
export async function clearSlot(endpoint: ModelEndpoint): Promise<"cleared" | "unsupported" | "failed"> {
  try {
    const response = await endpoint.fetch(`${endpoint.baseUrl}/slots/0?action=erase`, { method: "POST", headers: headersFor(endpoint), body: "{}", signal: AbortSignal.timeout(20_000) });
    await response.arrayBuffer();
    // Only these say that there is no such request. A wrong key, for one, says nothing about it.
    return response.ok ? "cleared" : [404, 405, 501].includes(response.status) ? "unsupported" : "failed";
  } catch { return "failed"; }
}

export async function embed(endpoint: ModelEndpoint, input: string[]): Promise<number[][]> {
  const answer = await getJson<{ data: { embedding: number[]; index: number }[] }>(endpoint, "/v1/embeddings", { model: endpoint.model, input });
  return answer.data.sort((a, b) => a.index - b.index).map((entry) => entry.embedding);
}

export type ProbeResult = { tools: boolean; reasoning: boolean; reportsCache: boolean; detail: string };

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
    detail: tools ? "The model made a correct tool call." : "The model answered but did not make a correct tool call.",
  };
}

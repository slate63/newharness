export type ConnectionKind = "llamacpp" | "ollama" | "lmstudio" | "vllm" | "openai" | "anthropic";

export type Fetch = (url: string, init?: {
  method?: string; headers?: Record<string, string>; body?: string | Uint8Array<ArrayBuffer>; signal?: AbortSignal;
}) => Promise<Response>;

/** Where a model is reached. `fetch` already goes through the network helper; nothing here opens a connection itself. */
export type ModelEndpoint = {
  /** The saved connection, so what is learned from one is not applied to another. */
  connection?: string;
  kind: ConnectionKind; baseUrl: string; key?: string; model: string; fetch: Fetch;
  /** Where its API starts, when that is not `/v1`. */
  apiPath?: string;
  /** What the person who saved the connection added to every request. */
  headers?: Record<string, string>; extraBody?: Record<string, unknown>;
};

export type ContentPart = { type: "text"; text: string } | { type: "image_url"; image_url: { url: string } };
export type ToolCall = { id: string; type: "function"; function: { name: string; arguments: string } };
export type ChatMessage =
  | { role: "system"; content: string }
  | { role: "user"; content: string | ContentPart[] }
  | { role: "assistant"; content: string; reasoning_content?: string; tool_calls?: ToolCall[] }
  | { role: "tool"; tool_call_id: string; content: string };

export type JsonSchema = { [key: string]: unknown };
export type ToolDefinition = { type: "function"; function: { name: string; description: string; parameters: JsonSchema } };
export type Sampling = { temperature?: number; top_p?: number; top_k?: number; min_p?: number; presence_penalty?: number };
export type ReasoningEffort = "off" | "low" | "medium" | "high";

export type ChatRequest = {
  messages: ChatMessage[];
  tools?: ToolDefinition[];
  toolChoice?: "auto" | "none" | "required";
  maxTokens?: number;
  sampling?: Sampling;
  seed?: number;
  responseSchema?: JsonSchema;
  reasoning?: ReasoningEffort;
  signal?: AbortSignal;
};

export type Usage = {
  promptTokens: number;
  /** Undefined when the backend does not report it. */
  cachedTokens?: number;
  completionTokens: number;
  promptMs?: number;
  tokensPerSecond?: number;
};

export type ChatDelta =
  | { type: "text"; text: string }
  | { type: "reasoning"; text: string }
  | { type: "tool"; name: string }
  | { type: "done"; message: { content: string; reasoning: string; toolCalls: ToolCall[] }; finish: string; usage?: Usage; /** What the program calls the model that answered. */ model?: string };

export class ModelError extends Error {
  readonly code: "unreachable" | "overflow" | "refused" | "interrupted";
  /** With an overflow, the length the program said it has. */
  readonly limit: number | undefined;
  /** What the program answered with. An error in the stream of an answer counts as 400 as long as nothing of the reply had come, and has none after that. */
  readonly status?: number;
  /** Set when the program is only busy, so that the same request can succeed later. `afterMs` is how long it asked to wait, if it said. */
  readonly busy?: { afterMs?: number };
  constructor(code: ModelError["code"], message: string, limit?: number, status?: number, busy?: ModelError["busy"]) {
    super(message);
    this.code = code;
    this.limit = limit;
    if (status !== undefined) this.status = status;
    if (busy) this.busy = busy;
  }
}

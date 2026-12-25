import { statedLimit } from "./context.ts";
import type { ModelEndpoint } from "./types.ts";
import { ModelError } from "./types.ts";

/** An address in the endpoint's API. `path` follows the version, as in `/models`. */
export const apiUrl = (endpoint: ModelEndpoint, path: string): string => `${endpoint.baseUrl}${endpoint.apiPath ?? "/v1"}${path}`;

export function headersFor(endpoint: ModelEndpoint): Record<string, string> {
  const key: Record<string, string> = !endpoint.key ? {} : endpoint.kind === "anthropic" ? { "x-api-key": endpoint.key } : { authorization: `Bearer ${endpoint.key}` };
  // In lower case, so that one set by hand replaces the usual one instead of being joined to it.
  const own = Object.fromEntries(Object.entries(endpoint.headers ?? {}).map(([name, value]) => [name.toLowerCase(), value]));
  return { "content-type": "application/json", ...(endpoint.kind === "anthropic" ? { "anthropic-version": "2023-06-01" } : {}), ...key, ...own };
}

const overflowPattern = /context (size|length|window)|exceed.{0,20}context|too many tokens|maximum context|maximum model length|prompt is too long|`inputs` (tokens \+ `max_new_tokens` must be <=|must have less than) \d/i;
export const isOverflow = (message: string): boolean => overflowPattern.test(message);
/** Too many requests, a queue that is full or took too long, a model that is still loading, and Anthropic's "overloaded". */
const busyStatuses: ReadonlySet<unknown> = new Set([408, 429, 503, 504, 529]);
const busyTypes: Readonly<Record<string, number>> = { overloaded_error: 529, rate_limit_error: 429 };
/** Some send these with 429 as well, although waiting does not help: the account has no credit, or this one request is over the limit by itself. */
const isFinal = (message: string, code: unknown): boolean => code === "insufficient_quota" || /request too large/i.test(message);
/** The status of an error that came in the stream before anything of the reply. Some programs name one in it. */
export const statusInStream = (error: { code?: unknown; type?: unknown } | string): number => {
  if (typeof error === "string") return 400;
  if (busyStatuses.has(Number(error.code))) return Number(error.code);
  return busyTypes[String(error.type)] ?? 400;
};

/** What a program said when it refused. `limit` is the length llama.cpp gives beside its words. */
export function refusal(message: string, { limit, status, code, afterMs }: { limit?: unknown; status?: number | undefined; code?: unknown; afterMs?: number | undefined } = {}): ModelError {
  // Looked at first, because "too many tokens" in a minute is not a conversation that is too long.
  if (busyStatuses.has(status)) return new ModelError("refused", message, undefined, status, isFinal(message, code) ? undefined : afterMs === undefined ? {} : { afterMs });
  return isOverflow(message) ? new ModelError("overflow", message, statedLimit(message, limit), status) : new ModelError("refused", message, undefined, status);
}

/** `Retry-After` is a number of seconds or a date. */
function waitOf(headers: Headers): number | undefined {
  const said = headers.get("retry-after")?.trim();
  if (!said) return undefined;
  const ms = /^\d+(\.\d+)?$/.test(said) ? Number(said) * 1000 : Date.parse(said) - Date.now();
  return Number.isFinite(ms) ? Math.max(0, ms) : undefined;
}

export async function readFailure(response: Response): Promise<ModelError> {
  const text = (await response.text().catch(() => "")).slice(0, 2000);
  let message = text;
  let limit: unknown;
  let code: unknown;
  try {
    const parsed = JSON.parse(text) as { error?: { message?: unknown; n_ctx?: unknown; code?: unknown } | string | null; message?: unknown; detail?: unknown };
    const said = [typeof parsed.error === "string" ? parsed.error : parsed.error?.message, parsed.message, parsed.detail];
    if (typeof parsed.error === "object") { limit = parsed.error?.n_ctx; code = parsed.error?.code; }
    message = said.find((entry): entry is string => typeof entry === "string" && entry !== "") ?? text;
  } catch { /* plain text */ }
  return refusal(message || `The model backend answered ${response.status}.`, { limit, status: response.status, code, afterMs: waitOf(response.headers) });
}

export function causeOf(error: unknown): string {
  const cause = error instanceof Error && error.cause instanceof Error ? error.cause : error;
  return cause instanceof Error ? cause.message : String(cause);
}

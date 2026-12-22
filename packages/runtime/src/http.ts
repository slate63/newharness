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

const overflowPattern = /context (size|length|window)|exceed.{0,20}context|too many tokens|maximum context|prompt is too long/i;
export const isOverflow = (message: string): boolean => overflowPattern.test(message);

export async function readFailure(response: Response): Promise<ModelError> {
  const text = (await response.text().catch(() => "")).slice(0, 2000);
  let message = text;
  try {
    const parsed = JSON.parse(text) as { error?: { message?: unknown } | string | null; message?: unknown; detail?: unknown };
    const said = [typeof parsed.error === "string" ? parsed.error : parsed.error?.message, parsed.message, parsed.detail];
    message = said.find((entry): entry is string => typeof entry === "string" && entry !== "") ?? text;
  } catch { /* plain text */ }
  if (isOverflow(message)) return new ModelError("overflow", message);
  return new ModelError("refused", message || `The model backend answered ${response.status}.`);
}

export function causeOf(error: unknown): string {
  const cause = error instanceof Error && error.cause instanceof Error ? error.cause : error;
  return cause instanceof Error ? cause.message : String(cause);
}

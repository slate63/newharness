import { Validator } from "@cfworker/json-schema";
import type { ToolCall, ToolDefinition } from "./types.ts";

export type CheckedCall =
  | { ok: true; name: string; args: Record<string, unknown>; repaired: boolean }
  | { ok: false; error: string };

const simple = (name: string) => name.toLowerCase().replace(/[^a-z0-9]/g, "");

/** Edit distance, for "did you mean". */
function distance(a: string, b: string): number {
  let row = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    const next = [i];
    for (let j = 1; j <= b.length; j++) {
      next.push(Math.min((next[j - 1] ?? 0) + 1, (row[j] ?? 0) + 1, (row[j - 1] ?? 0) + (a[i - 1] === b[j - 1] ? 0 : 1)));
    }
    row = next;
  }
  return row[b.length] ?? 0;
}

export function nearestNames(wanted: string, names: readonly string[], count = 3): string[] {
  const target = simple(wanted);
  return names
    .map((name) => ({ name, score: simple(name).includes(target) || target.includes(simple(name)) ? 0 : distance(target, simple(name)) }))
    .sort((a, b) => a.score - b.score).slice(0, count).map((entry) => entry.name);
}

/** Reads arguments that are valid JSON, JSON inside a string, fenced JSON, or JSON cut short of its last brackets. */
export function parseArguments(text: string): { value: Record<string, unknown>; repaired: boolean } | undefined {
  const attempts: [string, boolean][] = [[text.trim() || "{}", false]];
  // The closing fence is cut without a pattern: one that starts with \s* is slow on long runs of spaces.
  let unfenced = text.trim().replace(/^```(?:json)?\s*/, "");
  if (unfenced.endsWith("```")) unfenced = unfenced.slice(0, -3).trimEnd();
  attempts.push([unfenced, true], [unfenced.replace(/,\s*([}\]])/g, "$1"), true]);
  const open: string[] = [];
  let quoted = false;
  for (let i = 0; i < unfenced.length; i++) {
    const c = unfenced[i];
    if (quoted) { if (c === "\\") i++; else if (c === '"') quoted = false; }
    else if (c === '"') quoted = true;
    else if (c === "{" || c === "[") open.push(c === "{" ? "}" : "]");
    else if (c === "}" || c === "]") open.pop();
  }
  if (open.length && !quoted) attempts.push([unfenced + open.reverse().join(""), true]);
  for (const [candidate, repaired] of attempts) {
    try {
      let value: unknown = JSON.parse(candidate);
      let changed = repaired;
      if (typeof value === "string") { value = JSON.parse(value); changed = true; }
      if (value && typeof value === "object" && !Array.isArray(value)) return { value: value as Record<string, unknown>, repaired: changed };
    } catch { /* next attempt */ }
  }
  return undefined;
}

/**
 * Arguments as they may be sent back in the history. Backends parse them again and refuse the whole request
 * when they are not a JSON object, which would leave a conversation stuck on one bad call.
 */
export function historyArguments(text: string): string {
  try {
    const value: unknown = JSON.parse(text);
    if (value && typeof value === "object" && !Array.isArray(value)) return text;
  } catch { /* repaired below */ }
  return JSON.stringify(parseArguments(text)?.value ?? {});
}

type Property = { type?: string | string[] };

/** Turns "5" into 5, "true" into true, and a JSON string into the object or list it holds, where the schema asks for it. */
function coerce(args: Record<string, unknown>, schema: { properties?: Record<string, Property> }): boolean {
  let changed = false;
  for (const [key, property] of Object.entries(schema.properties ?? {})) {
    const value = args[key];
    if (value === null && !([property.type].flat().includes("null"))) { delete args[key]; changed = true; continue; }
    if (typeof value !== "string" || [property.type].flat().includes("string") || property.type === undefined) continue;
    try {
      const parsed: unknown = JSON.parse(value);
      if (typeof parsed !== "string") { args[key] = parsed; changed = true; }
    } catch { /* left for validation to report */ }
  }
  return changed;
}

export function validate(schema: unknown, value: unknown): string | undefined {
  const result = new Validator(schema as object, "2020-12", false).validate(value);
  if (result.valid) return undefined;
  const messages = result.errors.filter((e) => !/^(properties|items|\$ref)$/.test(e.keyword)).slice(0, 3)
    .map((e) => `${e.instanceLocation.replace(/^#\/?/, "") || "arguments"}: ${e.error}`);
  return messages.join(" ") || "The arguments do not match the tool's schema.";
}

/** Fixes near-misses, then checks. The error is written for the model to act on. */
export function checkToolCall(call: ToolCall, tools: readonly ToolDefinition[]): CheckedCall {
  const wanted = call.function.name;
  let tool = tools.find((entry) => entry.function.name === wanted);
  let repaired = false;
  if (!tool) {
    tool = tools.find((entry) => simple(entry.function.name) === simple(wanted.replace(/^functions?[.:/]/, "")));
    repaired = tool !== undefined;
  }
  if (!tool) return { ok: false, error: `There is no tool named "${wanted}". Did you mean: ${nearestNames(wanted, tools.map((t) => t.function.name)).join(", ")}?` };
  const parsed = parseArguments(call.function.arguments);
  if (!parsed) return { ok: false, error: `The arguments for ${tool.function.name} are not valid JSON. Send one JSON object.` };
  const coerced = coerce(parsed.value, tool.function.parameters);
  const problem = validate(tool.function.parameters, parsed.value);
  if (problem) return { ok: false, error: `Invalid arguments for ${tool.function.name}. ${problem}` };
  return { ok: true, name: tool.function.name, args: parsed.value, repaired: repaired || parsed.repaired || coerced };
}

const callSyntax = [
  /<tool_call>/i, /<function=[\w.-]+>/i, /<\|?tool_call\|?>/i, /\[TOOL_CALLS\]/, /<\|python_tag\|>/, /```tool_(?:call|code)/i,
  /^\s*\{\s*"(?:name|tool)"\s*:\s*"[\w.-]+"\s*,\s*"(?:arguments|parameters|args)"\s*:/m,
];

/** True when the reply contains tool-call syntax as plain text: the backend failed to recognise a call. */
export function looksLikeUnparsedCall(text: string): boolean {
  const outsideCode = text.replace(/```(?!tool_)[\s\S]*?```/g, "").replace(/`[^`\n]*`/g, "");
  return callSyntax.some((pattern) => pattern.test(outsideCode));
}

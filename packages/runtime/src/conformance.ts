import { clearSlot, probeModel } from "./backend.ts";
import { completeChat } from "./chat.ts";
import { checkToolCall } from "./repair.ts";
import type { ChatMessage, ModelEndpoint, Sampling, ToolDefinition } from "./types.ts";

export type ConformanceRow = { test: string; passed: number; of: number; floor: number; ok: boolean; note?: string };
export type ConformanceOptions = { sampling: Sampling; report?: (row: ConformanceRow) => void };

const tool = (name: string, description: string, properties: Record<string, unknown>, required = Object.keys(properties)): ToolDefinition =>
  ({ type: "function", function: { name, description, parameters: { type: "object", properties, required } } });
const text = (description: string) => ({ type: "string", description });
const tools = [
  tool("get_weather", "Current weather for a city.", { city: text("City name") }),
  tool("add_event", "Adds an event to the calendar.", { title: text("Event title"), date: text("Date as YYYY-MM-DD") }),
  tool("convert_units", "Converts a number between units.", { value: { type: "number" }, from: text("Unit"), to: text("Unit") }),
  tool("search_files", "Searches file contents for a pattern.", { pattern: text("Text to find"), path: text("Folder") }, ["pattern"]),
];
const cities = ["Oslo", "Lima", "Cairo", "Quito", "Hanoi", "Perth", "Turin", "Osaka", "Dakar", "Porto"];
const singleCalls: { prompt: string; name: string; check: (args: Record<string, unknown>) => boolean }[] = [
  ...cities.slice(0, 5).map((city) => ({ prompt: `What's the weather in ${city} right now?`, name: "get_weather", check: (a: Record<string, unknown>) => String(a.city).includes(city) })),
  ...cities.slice(5).map((city, i) => ({ prompt: `Put "Trip to ${city}" on my calendar for 2027-03-${10 + i}.`, name: "add_event", check: (a: Record<string, unknown>) => a.date === `2027-03-${10 + i}` && String(a.title).includes(city) })),
  ...[3, 7, 12, 25, 40].map((n) => ({ prompt: `Convert ${n} miles to kilometres with the tool.`, name: "convert_units", check: (a: Record<string, unknown>) => a.value === n })),
  ...["TODO", "parseDate", "connection refused", "\"quoted\"", "a\\b"].map((p) => ({ prompt: `Find every file containing the exact text ${p}`, name: "search_files", check: (a: Record<string, unknown>) => String(a.pattern).replace(/\\\\/g, "\\").includes(p.replace(/"/g, "")) })),
];

/** The chat tier of the conformance suite. It tests a model on the backend that will actually serve it. */
export async function runChatTier(endpoint: ModelEndpoint, options: ConformanceOptions): Promise<ConformanceRow[]> {
  const rows: ConformanceRow[] = [];
  const add = (test: string, passed: number, of: number, floor: number, note?: string) => {
    const row = { test, passed, of, floor, ok: passed >= floor, ...(note ? { note } : {}) };
    rows.push(row);
    options.report?.(row);
  };
  const base = { sampling: options.sampling, maxTokens: 4000 };

  const probe = await probeModel(endpoint);
  add("Capability probe round trip", probe.tools ? 1 : 0, 1, 1, probe.detail);

  let valid = 0; let parsed = 0; let clean = 0; let used = 0;
  const misses: string[] = [];
  for (const [index, item] of singleCalls.entries()) {
    const messages: ChatMessage[] = [{ role: "system", content: "Use the tools when they fit the request." }, { role: "user", content: item.prompt }];
    const reply = await completeChat(endpoint, { ...base, messages, tools, seed: index + 1 });
    const call = reply.message.toolCalls[0];
    if (!call) { misses.push(`${item.prompt} → no call`); continue; }
    try { JSON.parse(call.function.arguments); parsed++; } catch { misses.push(`unparseable: ${call.function.arguments.slice(0, 80)}`); }
    if (!/<\/?think|<\|channel|reasoning/i.test(call.function.arguments)) clean++;
    const checked = checkToolCall(call, tools);
    if (checked.ok && checked.name === item.name && item.check(checked.args)) valid++;
    else misses.push(`${item.prompt} → ${call.function.name} ${call.function.arguments.slice(0, 80)}`);
    const secret = `${17 + index * 3}`;
    const answer = await completeChat(endpoint, {
      ...base, seed: index + 1, tools,
      messages: [...messages, { role: "assistant", content: reply.message.content, ...(reply.message.reasoning ? { reasoning_content: reply.message.reasoning } : {}), tool_calls: [call] },
        { role: "tool", tool_call_id: call.id, content: `Done. Reference number ${secret}.` },
        { role: "user", content: "What reference number did the tool give? Answer with the number only." }],
    });
    if (answer.message.content.includes(secret)) used++;
  }
  add("Single tool call", valid, 20, 20, misses.slice(0, 3).join(" | "));
  add("Streamed arguments parse at end of stream", parsed, 20, 20);
  add("Tool result used correctly", used, 20, 18);
  add("Reasoning never leaks into arguments", clean, 20, 20);

  const malformed = ['{"city": "Oslo"', '"{\\"city\\":\\"Oslo\\"}"', "```json\n{\"city\":\"Oslo\"}\n```", "not json", "", "[1]", '{"city": 5}', '{"city":"Oslo",}'];
  const handled = malformed.filter((args) => {
    try { checkToolCall({ id: "x", type: "function", function: { name: "Get-Weather", arguments: args } }, tools); return true; } catch { return false; }
  }).length;
  add("Malformed output is repaired or returns a clean error", handled, malformed.length, malformed.length);

  const cache = await cacheReuse(endpoint, options.sampling);
  add("Cache reuse across 12 turns with 10 tool turns", cache.passed, cache.of, cache.of, cache.note);
  return rows;
}

/** History is append-only here, exactly as the core builds it. */
async function cacheReuse(endpoint: ModelEndpoint, sampling: Sampling): Promise<{ passed: number; of: number; note: string }> {
  await clearSlot(endpoint);
  const rules = Array.from({ length: 420 }, (_, i) => `Rule ${i}: keep answers short and check record ${i * 7} before replying.`).join("\n");
  const messages: ChatMessage[] = [{ role: "system", content: rules }, { role: "user", content: "Say hello." }];
  let passed = 0;
  const shares: number[] = [];
  const of = 11;
  for (let turn = 0; turn < 12; turn++) {
    const reply = await completeChat(endpoint, { messages, tools, sampling, seed: 1, maxTokens: 16, reasoning: "off" });
    if (turn > 0) {
      if (reply.usage?.cachedTokens === undefined) return { passed: 0, of, note: "the backend does not report cached tokens" };
      const share = reply.usage.cachedTokens / reply.usage.promptTokens;
      shares.push(share);
      if (share >= 0.9) passed++;
    }
    if (turn < 10) {
      const id = `c${turn}`;
      messages.push({ role: "assistant", content: "", tool_calls: [{ id, type: "function", function: { name: "get_weather", arguments: JSON.stringify({ city: cities[turn] }) } }] },
        { role: "tool", tool_call_id: id, content: `${cities[turn]}: ${turn} degrees, light wind, dry until the evening.` });
    } else messages.push({ role: "assistant", content: "Hello." }, { role: "user", content: "And again?" });
  }
  return { passed, of, note: `lowest share cached ${(Math.min(...shares) * 100).toFixed(1)}%` };
}

import { strToU8, zipSync } from "../../packages/core/node_modules/fflate/esm/browser.js";
import type { CatalogueEntry, ConformanceRow, ModelEndpoint, ToolDefinition } from "../../packages/runtime/src/index.ts";
import { checkToolCall, completeChat, historyArguments } from "../../packages/runtime/src/index.ts";
import type { SkillScan } from "../../packages/protocol/src/index.ts";
import { requests, startManyTools } from "../fixtures/mcp/many-tools.ts";
import { startTestServer } from "../fixtures/server.ts";
import { manySkills, skillRequests } from "../fixtures/skill-names.ts";

type Report = (row: ConformanceRow) => void;
const row = (test: string, passed: number, of: number, floor: number, note = ""): ConformanceRow => ({ test, passed, of, floor, ok: passed >= floor, ...(note ? { note } : {}) });

/** The agent-tier rows delivered in milestone 2. Skill choice goes through the real core, prompt and all. */
export async function agentTierSkillsAndCalls(endpoint: ModelEndpoint, entry: CatalogueEntry, report: Report): Promise<ConformanceRow[]> {
  const rows: ConformanceRow[] = [];
  const add = (value: ConformanceRow) => { rows.push(value); report(value); };
  add(await sequencesOfCalls(endpoint, entry));

  const server = await startTestServer({ env: { NH_MODEL_ADDRESS: endpoint.baseUrl.replace("localhost", "127.0.0.1"), NH_MODEL_KIND: endpoint.kind } });
  try {
    const client = await server.administrator();
    let installed = 0;
    for (const [count, share] of [[10, 0.9], [50, 0.8], [100, 0.7]] as const) {
      for (const skill of manySkills.slice(installed, count)) {
        const archive = Buffer.from(zipSync({ [`${skill.name}/SKILL.md`]: strToU8(`---\nname: ${skill.name}\ndescription: ${JSON.stringify(skill.description)}\n---\nReply with one sentence that does the task briefly, then stop.`) }));
        const scan = JSON.parse((await client.http("POST", `/api/skill?name=${skill.name}.zip`, archive)).body) as SkillScan;
        await client.confirmed("skills.install", { stagingId: scan.stagingId });
      }
      installed = count;
      let right = 0;
      const wrong: string[] = [];
      for (const [prompt, expected] of skillRequests) {
        const { id } = await client.call("conversations.create", { kind: "chat", effort: "off" });
        const view = await client.say(id, prompt);
        const used = view.conversation.skills.map((skill) => skill.name);
        if (used.includes(expected)) right++; else wrong.push(`${expected}→${used.join("+") || "none"}`);
      }
      add(row(`Skill choice among ${count}`, right, skillRequests.length, Math.ceil(share * skillRequests.length), wrong.slice(0, 5).join(", ")));
    }
    client.close();
  } finally { await server.stop(); }
  add(await fallbackTriggers());
  return rows;
}

const tool = (name: string, description: string, properties: Record<string, unknown>): ToolDefinition => ({ type: "function", function: { name, description, parameters: { type: "object", properties, required: Object.keys(properties) } } });
const text = { type: "string" };

/** Ten tasks that need two calls in order, ten that need two at once (in one reply or two). */
async function sequencesOfCalls(endpoint: ModelEndpoint, entry: CatalogueEntry): Promise<ConformanceRow> {
  const tools = [tool("find_contact", "Finds a person's email address by name.", { name: text }), tool("send_email", "Sends an email.", { to: text, body: text }), tool("get_weather", "Weather for a city.", { city: text })];
  const people = ["Ana", "Bo", "Cleo", "Dag", "Eve", "Finn", "Gia", "Hal", "Ida", "Jon"];
  const pairs = [["Oslo", "Lima"], ["Rome", "Bern"], ["Kyiv", "Riga"], ["Cork", "Bath"], ["Nice", "Metz"], ["Bonn", "Kiel"], ["Pisa", "Bari"], ["Leon", "Vigo"], ["Lund", "Umea"], ["Faro", "Beja"]];
  let good = 0;
  const wrong: string[] = [];
  const converse = async (prompt: string, seed: number) => {
    const messages: Parameters<typeof completeChat>[1]["messages"] = [{ role: "system", content: "Use tools to do what the user asks. Reply when done." }, { role: "user", content: prompt }];
    const calls: { name: string; args: Record<string, unknown> }[] = [];
    for (let turn = 0; turn < 5; turn++) {
      const { message } = await completeChat(endpoint, { messages, tools, sampling: entry.sampling, seed, maxTokens: 3000 });
      if (!message.toolCalls.length) break;
      messages.push({ role: "assistant", content: message.content, ...(message.reasoning ? { reasoning_content: message.reasoning } : {}), tool_calls: message.toolCalls.map((call) => ({ ...call, function: { ...call.function, arguments: historyArguments(call.function.arguments) } })) });
      for (const call of message.toolCalls) {
        const checked = checkToolCall(call, tools);
        if (checked.ok) calls.push({ name: checked.name, args: checked.args });
        const name = checked.ok ? String(checked.args.name ?? "") : "";
        messages.push({ role: "tool", tool_call_id: call.id, content: !checked.ok ? checked.error : checked.name === "find_contact" ? `${name.toLowerCase()}@mail.example` : checked.name === "send_email" ? "Sent." : "12 degrees, dry." });
      }
    }
    return calls;
  };
  for (const [index, person] of people.entries()) {
    const calls = await converse(`Email ${person} the message "Lunch at ${index + 1}?".`, index + 1);
    if (calls[0]?.name === "find_contact" && calls.some((call) => call.name === "send_email" && call.args.to === `${person.toLowerCase()}@mail.example`)) good++; else wrong.push(`${person}: ${calls.map((call) => call.name).join(">")}`);
  }
  for (const [index, [a = "", b = ""]] of pairs.entries()) {
    const calls = (await converse(`Compare the weather in ${a} and ${b}.`, index + 1)).filter((call) => call.name === "get_weather").map((call) => String(call.args.city));
    if ([a, b].every((city) => calls.some((asked) => asked.includes(city)))) good++; else wrong.push(`${a}/${b}: ${calls.join()}`);
  }
  return row("Sequential and parallel calls", good, 20, 18, wrong.slice(0, 3).join(", "));
}

/** The agent-tier row delivered in milestone 5: the model finds and calls the right one of 100 connector tools. */
export async function connectorToolChoice(endpoint: ModelEndpoint): Promise<ConformanceRow> {
  const office = await startManyTools();
  const server = await startTestServer({ env: { NH_MODEL_ADDRESS: endpoint.baseUrl.replace("localhost", "127.0.0.1"), NH_MODEL_KIND: endpoint.kind } });
  try {
    const client = await server.administrator();
    const { allowedPrivate } = await client.call("server.settings", {});
    await client.confirmed("server.updateSettings", { allowedPrivate: [...allowedPrivate, new URL(office.url).host] });
    const saved = await client.confirmed("connectors.save", { name: "Office", scope: "shared", transport: { type: "remote", url: office.url, headers: {}, secretHeaders: [], clientId: "" } });
    await client.confirmed("connectors.enable", { id: saved.id, enabled: true });
    await client.confirmed("connectors.consent", { id: saved.id, consent: saved.consent });
    let good = 0;
    const wrong: string[] = [];
    for (const request of requests) {
      office.calls.length = 0;
      const { id } = await client.call("conversations.create", { kind: "chat", effort: "off" });
      await client.call("conversations.send", { id, text: request.ask });
      for (let i = 0; i < 1200; i++) {
        const view = await client.call("conversations.open", { id });
        for (const pending of view.pending) await client.call("conversations.answer", { id, requestId: pending.id, answer: pending.kind === "question" ? { kind: "question", text: "Go ahead as you think best." } : { kind: "permission", allow: true } });
        if (view.conversation.activity === "idle") break;
        await new Promise((resolve) => setTimeout(resolve, 100));
      }
      if (office.calls.includes(request.tool)) good++; else wrong.push(`${request.tool} got ${office.calls.join("+") || "none"}`);
    }
    client.close();
    return row("Connector tool found and called from 100", good, requests.length, 16, wrong.slice(0, 5).join(", "));
  } finally { await server.stop(); office.close(); }
}

/** Deterministic: a backend that stops recognising tool calls must move the conversation to the plain-text protocol. */
async function fallbackTriggers(): Promise<ConformanceRow> {
  const { createHarness } = await import("../../packages/core/test/harness.ts");
  const { defineTool } = await import("../../packages/core/src/tools/tool.ts");
  const { z } = await import("zod");
  const run = defineTool({ name: "run", description: "", kinds: ["chat"], parameters: z.object({ command: z.string() }), run: async () => ({ text: "ok", summary: "ran" }) });
  const harness = await createHarness((_request, index) => (index < 3 ? { text: '<tool_call>{"name":"run"}</tool_call>' } : { text: "Done." }), { tools: () => [run] });
  const { id } = harness.create();
  await harness.say(id, "go");
  const protocol = harness.ada.conversations.path(id).findLast((event) => event.kind === "prefix")?.body.protocol;
  return row("Silent-failure detection triggers the fallback", protocol === "shell" ? 1 : 0, 1, 1);
}

/**
 * The edit-format benchmark: which format suits this model for files under 300 lines, whole-file or replace?
 * Longer files always use replace. The row is how cleanly the chosen formats apply.
 */
export async function editFormats(endpoint: ModelEndpoint, entry: CatalogueEntry): Promise<{ row: ConformanceRow; format: "replace" | "whole" }> {
  const { mkdtempSync } = await import("node:fs");
  const { tmpdir } = await import("node:os");
  const { join } = await import("node:path");
  const { LocalWorkspace } = await import("../../packages/core/src/workspace/local.ts");
  const tools = [tool("read", "Read a file with line numbers.", { path: text }), tool("edit", "Replace one exact passage in a file. old_text must appear exactly once, copied character for character without line numbers; include enough lines around it to make it unique.", { path: text, old_text: text, new_text: text }), tool("write", "Create a file, or replace all of one. Give the complete content.", { path: text, content: text })];
  const make = (count: number, seed: number) => Array.from({ length: count }, (_, index) => (index % 6 === 0 ? `def step_${seed}_${index}(value):` : index % 6 === 5 ? "" : index % 6 === 4 ? `    return value + ${index * seed}` : `    value = value * ${(index % 5) + 1}  # part ${index % 6}`)).join("\n") + "\n";
  const measure = async (format: "edit" | "write", long: boolean) => {
  let clean = 0;
  for (let index = 0; index < 10; index++) {
    const seed = index + (long ? 13 : 3);
    const before = make(long ? 390 : 48, seed);
    const line = long ? 6 * (30 + index) + 4 : 6 * (index % 7) + 4;
    const after = before.replace(`    return value + ${line * seed}\n`, `    return value - ${line * seed}\n`);
    const host = mkdtempSync(join(tmpdir(), "nh-edit-"));
    const workspace = new LocalWorkspace({ roots: () => [{ inside: "/workspace", host, writable: true }], spillFolder: host, sandbox: { available: false, reason: "" } });
    await workspace.writeText("steps.py", before);
    const numbered = before.split("\n").map((value, at) => `${at + 1}\t${value}`).slice(long ? line - 40 : 0, long ? line + 40 : undefined).join("\n");
    const { message } = await completeChat(endpoint, {
      tools: tools.filter((definition) => definition.function.name === "read" || definition.function.name === format), sampling: entry.sampling, seed: index + 1, maxTokens: 6000, reasoning: "off",
      messages: [
        { role: "system", content: `You edit files with tools. To change a file, use ${format}.` },
        { role: "user", content: `In steps.py (${long ? 390 : 48} lines), make step_${seed}_${line - 4} subtract at the end instead of adding. Change nothing else.` },
        { role: "assistant", content: "", tool_calls: [{ id: "r", type: "function", function: { name: "read", arguments: '{"path":"steps.py"}' } }] }, { role: "tool", tool_call_id: "r", content: numbered },
      ],
    });
    const call = message.toolCalls[0];
    const checked = call && checkToolCall(call, tools);
    let result = "";
    if (checked?.ok && checked.name === "write") result = String(checked.args.content);
    else if (checked?.ok && checked.name === "edit" && before.split(String(checked.args.old_text)).length === 2) result = before.replace(String(checked.args.old_text), () => String(checked.args.new_text));
    if (result.trimEnd() === after.trimEnd()) clean++;
  }
  return clean;
  };
  const [replace, whole, long] = [await measure("edit", false), await measure("write", false), await measure("edit", true)];
  // Replacing costs far fewer tokens, so it wins a tie.
  const format = replace >= whole ? "replace" : "whole";
  return { format, row: row("Edit formats apply cleanly", Math.max(replace, whole) + long, 20, 18, `short files: replace ${replace}/10, whole ${whole}/10, so ${format}; long files: replace ${long}/10`) };
}

/** Not a floor: whether thirteen tools make the model choose worse than eight, on the same twenty requests. */
export async function toolCountEffect(endpoint: ModelEndpoint, entry: CatalogueEntry): Promise<string> {
  const { startCoreTools } = await import("../fixtures/tool-definitions.ts");
  const all = await startCoreTools();
  const requests: [string, string][] = [
    ["Show me lines 10 to 20 of src/app.py.", "read"], ["Run the test suite with pytest.", "run"], ["Make a one-page HTML demo of a clock and show it to me beside the chat.", "panel"], ["Is there a skill for writing release notes?", "find"], ["Load the skill called pdf-files.", "activate_skill"],
    ["Remember for next time that I prefer tabs.", "note"], ["Ask me whether to use SQLite or Postgres before going on.", "ask_user"], ["Use the tool tracker.create_issue to file 'Login broken' (its argument is title).", "call_tool"], ["Read the README.", "read"], ["What does `node --version` print here?", "run"],
  ];
  const score = async (names: string[] | undefined) => {
    const tools = names ? all.filter((definition) => names.includes(definition.function.name)) : all;
    let right = 0;
    for (const [index, [ask, expected]] of [...requests, ...requests].entries()) {
      const { message } = await completeChat(endpoint, { tools, sampling: entry.sampling, seed: index + 1, maxTokens: 3000, reasoning: "off", messages: [{ role: "system", content: "Use tools to do what the user asks." }, { role: "user", content: ask }] });
      if (message.toolCalls[0]?.function.name === expected) right++;
    }
    return { right, size: Math.ceil(JSON.stringify(tools).length * 0.25) };
  };
  const eight = await score(["read", "run", "panel", "find", "activate_skill", "call_tool", "ask_user", "note"]);
  const thirteen = await score(undefined);
  return `Tool choice with 8 tools ${eight.right}/20 (about ${eight.size} tokens), with 13 tools ${thirteen.right}/20 (about ${thirteen.size} tokens)`;
}

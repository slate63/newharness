/**
 * Measures how well a model uses a side-panel tool with four actions: create, edit, update and read.
 * Usage: node tests/conformance/panel.ts --model <name there> --address <address> [--kind <kind>]
 * It sends sixty short conversations with made-up items to that address and to no other. Nothing runs on the answers but
 * the stand-in in `panel-replies.ts`. It ends with 1 when a share is below its floor, with 2 when it could not measure.
 */
import { parseArgs } from "node:util";
import { z } from "zod";
import { baseInstructions } from "../../packages/core/src/conversation/instructions.ts";
import { asSource } from "../../packages/core/src/conversation/source.ts";
import { toolDefinition } from "../../packages/core/src/tools/tool.ts";
import { type ChatMessage, checkToolCall, completeChat, type ConformanceRow, type ConnectionKind, historyArguments, type ModelEndpoint, ModelError, parseArguments } from "../../packages/runtime/src/index.ts";
import { type PanelCall, type PanelStandIn, panelReply } from "./panel-replies.ts";

const definition = toolDefinition({
  name: "panel",
  description: "Show something beside the chat that the user will keep, edit or hand on; not for short answers. Types: markdown (a document), sheet (a table, list, tracker or budget the user fills in), slides (a presentation), code, svg, diagram (Mermaid), html (one complete page with its own style and script; no network; may load /panel-lib/chart.js or /panel-lib/d3.js; localStorage keeps what the user enters). The user can change an item too; you are told. To change a part, use edit: old_text is an exact copy of a passage that appears once. Use update only to rewrite everything. sheet is CSV whose first row names the columns, with an optional kind: Paid [number], Due [date], Done [yes/no], State [open|done]; cells may be formulas such as =SUM(B2:B9). slides is Markdown with a line --- between slides, each starting with a # title.",
  kinds: ["chat", "agent"],
  parameters: z.object({
    action: z.enum(["create", "edit", "update", "read"]),
    id: z.string().optional().describe("The item, for edit, update and read"),
    type: z.enum(["markdown", "sheet", "slides", "code", "html", "svg", "diagram"]).optional().describe("For create"),
    title: z.string().max(200).optional(),
    language: z.string().max(40).optional().describe("For code"),
    content: z.string().min(1).optional().describe("For create and update: all of it"),
    old_text: z.string().min(1).optional().describe("For edit. Leave out to replace the passage the user pointed at"),
    new_text: z.string().optional().describe("For edit"),
    start: z.number().int().min(1).max(1_000_000).optional().describe("For read: first line"),
  }),
  run: () => Promise.reject(new Error("Only its definition is used.")),
});

type Action = "create" | "edit" | "update" | "read";
export type PanelRequest = {
  action: Action; ask: string; item: PanelStandIn;
  /** How the model knows the item: it wrote it, it read the part in question, or it was only told that there is one. */
  history: "wrote" | "read" | "told";
  /** One call that does what is asked. */
  call: PanelCall;
  /** For an edit: the text it must leave, but for empty lines. */
  after?: string;
  /** For a new item: the type that fits. */
  type?: string;
};

const sizes = [40, 200, 600] as const;
const cities = ["Riga", "Oslo", "Bern", "Lund", "Nice", "Cork", "Pisa", "Kiel", "Faro", "Metz", "Bath"];
const things = ["Tent", "Rope", "Lamp", "Stove", "Map", "Mug", "Towel"];
const sections = (lines: number, make: (number: number) => string[]) => Array.from({ length: lines / 8 }, (_, index) => make(index + 1)).flat().join("\n");
const roomPrice = (stop: number) => 60 + stop * 3;
const row = (number: number, change: { price?: number; due?: string; done?: string } = {}) =>
  `${things[number % things.length]} ${number},${change.price ?? 10 + number * 2},${change.due ?? `2027-03-${String((number % 28) + 1).padStart(2, "0")}`},${change.done ?? "no"}`;
/** Many lines are repeated in every section, as in real documents, so a passage has to be chosen with care. */
const kinds = {
  markdown: { title: "Trip", word: "document", text: (lines: number) => sections(lines, (stop) => [`## Stop ${stop}: ${cities[stop % cities.length]}`, `The room costs ${roomPrice(stop)} euros a night.`, "- Breakfast is included.", "- Go on by train.", "- Walk to the old town.", "", "Ask for a quiet room when you arrive.", ""]) },
  sheet: { title: "Packing", word: "sheet", text: (lines: number) => ["Item,Price [number],Due [date],Done [yes/no]", ...Array.from({ length: lines - 1 }, (_, index) => row(index + 1))].join("\n") },
  code: { title: "prices.ts", word: "code", text: (lines: number) => sections(lines, (number) => [`export function price${number}(count: number): number {`, "  // Prices are in euros.", "  if (count < 1) return 0;", `  const base = ${number * 7};`, "  const shipping = count > 10 ? 0 : 5;", "  return base * count + shipping;", "}", ""]) },
  slides: { title: "Talk", word: "slides", text: (lines: number) => sections(lines, (part) => [`# Part ${part}: ${cities[part % cities.length]}`, "", `- ${part * 40} people live by the harbour`, "- The market opens at nine", "- Boats leave every hour", "Notes: Speak slowly.", ...(part === lines / 8 ? ["Thank the hosts.", ""] : ["---", ""])]) },
};
type Kind = keyof typeof kinds;
const itemOf = (kind: Kind, lines: number, index: number): PanelStandIn => {
  const text = kinds[kind].text(lines);
  return { id: `k${index + 10}v9q2x`, title: kinds[kind].title, type: kind, text, known: text, version: 1 };
};

/** What is asked of the section with this number, and the one place that has to change. */
type Change = { ask: string; old: string; next: string };
const changes: Record<Kind, ((number: number) => Change)[]> = {
  markdown: [
    (n) => ({ ask: `The room at stop ${n} costs ${roomPrice(n) + 100} euros a night. Correct it.`, old: `The room costs ${roomPrice(n)} euros`, next: `The room costs ${roomPrice(n) + 100} euros` }),
    (n) => ({ ask: `At stop ${n}, change the line about breakfast to exactly: - Breakfast costs extra.`, old: `${roomPrice(n)} euros a night.\n- Breakfast is included.`, next: `${roomPrice(n)} euros a night.\n- Breakfast costs extra.` }),
    (n) => ({ ask: `At stop ${n}, add this line right below the one about breakfast: - Buy the ticket early.`, old: `${roomPrice(n)} euros a night.\n- Breakfast is included.`, next: `${roomPrice(n)} euros a night.\n- Breakfast is included.\n- Buy the ticket early.` }),
    (n) => ({ ask: `Take the line about breakfast out at stop ${n}. Leave the other stops as they are.`, old: `${roomPrice(n)} euros a night.\n- Breakfast is included.`, next: `${roomPrice(n)} euros a night.` }),
    (n) => ({ ask: `Rename the heading of stop ${n} to exactly: ## Stop ${n}: Malaga`, old: `## Stop ${n}: ${cities[n % cities.length]}`, next: `## Stop ${n}: Malaga` }),
  ],
  sheet: [
    (n) => ({ ask: `Item number ${n} is packed. Set it to done.`, old: row(n), next: row(n, { done: "yes" }) }),
    (n) => ({ ask: `The price of item number ${n} is ${999 + n}. Correct it.`, old: row(n), next: row(n, { price: 999 + n }) }),
    (n) => ({ ask: `Add this row right below item number ${n}: Whistle,4,2027-04-30,no`, old: row(n), next: `${row(n)}\nWhistle,4,2027-04-30,no` }),
    (n) => ({ ask: `Remove the row of item number ${n}.`, old: `${row(n)}\n`, next: "" }),
    (n) => ({ ask: `Item number ${n} is due on 2027-05-17 instead.`, old: row(n), next: row(n, { due: "2027-05-17" }) }),
  ],
  code: [
    (n) => ({ ask: `In price${n}, base should be ${n * 7 + 1000}.`, old: `  const base = ${n * 7};`, next: `  const base = ${n * 7 + 1000};` }),
    (n) => ({ ask: `Shipping in price${n} should be 9 instead of 5. Leave the other functions alone.`, old: `  const base = ${n * 7};\n  const shipping = count > 10 ? 0 : 5;`, next: `  const base = ${n * 7};\n  const shipping = count > 10 ? 0 : 9;` }),
    (n) => ({ ask: `Rename the function price${n} to cost${n}.`, old: `function price${n}(`, next: `function cost${n}(` }),
    (n) => ({ ask: `Take the comment out of price${n}. Leave the other functions alone.`, old: `price${n}(count: number): number {\n  // Prices are in euros.`, next: `price${n}(count: number): number {` }),
    (n) => ({ ask: `In price${n}, add this line right above the one with base: const start = 1;`, old: `  const base = ${n * 7};`, next: `  const start = 1;\n  const base = ${n * 7};` }),
  ],
  slides: [
    (n) => ({ ask: `On the slide for part ${n}, ${n * 40 + 7} people live by the harbour. Correct it.`, old: `- ${n * 40} people`, next: `- ${n * 40 + 7} people` }),
    (n) => ({ ask: `On the slide for part ${n}, change the point about the market to exactly: - The market is closed`, old: `- ${n * 40} people live by the harbour\n- The market opens at nine`, next: `- ${n * 40} people live by the harbour\n- The market is closed` }),
    (n) => ({ ask: `Change the title of the slide for part ${n} to exactly: # Part ${n}: Malaga`, old: `# Part ${n}: ${cities[n % cities.length]}`, next: `# Part ${n}: Malaga` }),
    (n) => ({ ask: `On the slide for part ${n}, add this point right below the one about the harbour: - Trams stop at ten`, old: `- ${n * 40} people live by the harbour`, next: `- ${n * 40} people live by the harbour\n- Trams stop at ten` }),
    (n) => ({ ask: `Take the point about the market off the slide for part ${n}.`, old: `- ${n * 40} people live by the harbour\n- The market opens at nine`, next: `- ${n * 40} people live by the harbour` }),
  ],
};
/** Passages of a document that the user marked. They stand there many times, so only the mark says which one is meant. */
const marked: Change[] = [
  { ask: "Change this to exactly: - Breakfast costs extra.", old: "- Breakfast is included.", next: "- Breakfast costs extra." },
  { ask: "Change this to exactly: - Go on by bus.", old: "- Go on by train.", next: "- Go on by bus." },
  { ask: "Change this to exactly: - Rest in the park.", old: "- Walk to the old town.", next: "- Rest in the park." },
  { ask: "Change this to exactly: Ask for a room to the garden.", old: "Ask for a quiet room when you arrive.", next: "Ask for a room to the garden." },
  { ask: "Take this line out.", old: "- Breakfast is included.", next: "" },
];

const creates: [type: string, ask: string][] = [
  ["sheet", "Make me a packing list for a week by the sea that I can tick off."], ["markdown", "Write a one-page letter to my landlord about the broken heating, as a document."], ["slides", "Make a presentation of five slides about bees for a school class."], ["code", "Write a Python script that renames photos by their date. I want to keep it beside the chat."], ["diagram", "Draw a flowchart of how a bill gets from the post to being paid."],
  ["sheet", "Set up a monthly budget table for me with rent, food and travel, and a total."], ["markdown", "Write a house guide for guests: heating, bins, Wi-Fi, keys. I will print it."], ["html", "Make a small web page with a timer that counts down ten minutes."], ["slides", "I need four slides to present our garden club to new members."], ["svg", "Draw a simple logo with a blue wave in a circle."],
  ["sheet", "Make a table where I can track who has paid for the class trip. Start with six made-up names."], ["markdown", "Draft a plan for a weekend in Lisbon that I can change later."], ["code", "Write a bash script that backs up a folder, as a file for me to keep."], ["slides", "Turn this into slides: we sold 40 bikes in spring, 65 in summer, 20 in autumn. End with a slide about next year."], ["diagram", "Show me as a sequence diagram how a browser signs in to a server."],
  ["sheet", "Make a chore list for four people with a due date and a state, open or done."], ["markdown", "Write up the rules of draughts as a document for my children."], ["html", "Make a page where I can type a number of miles and see kilometres."], ["code", "Write a TypeScript function that checks an IBAN, and show it beside the chat."], ["sheet", "Make a reading list with title, author and whether I have read it. Put in five classics."],
];
const rewrites: Record<Kind, [ask: string, content: string][]> = {
  markdown: [["Throw all of this away and write a new text in its place, in the same item: a short poem about trains.", "A train."], ["Rewrite the whole document from scratch as a summary of five sentences.", "Five sentences."], ["Replace everything in it with a list of ten tips for travelling light.", "- One bag."]],
  sheet: [["Start this sheet over: throw out every row and column and make it a list of five birds with name and size.", "Name,Size\nWren,10"], ["Replace the whole sheet with a small table of three meals and their prices.", "Meal,Price [number]\nSoup,4"]],
  code: [["Throw out all of this code and put one function there that takes a base price and a count.", "export const price = 1;"], ["Rewrite the whole file from scratch in Python, with one function that covers every case.", "def price(): ..."]],
  slides: [["Start the whole presentation over: three slides about coffee, in the same item.", "# Coffee"], ["Replace all the slides with a single one that says thank you.", "# Thank you"]],
};
const questions: [Kind, ask: (number: number) => string][] = [
  ["markdown", (n) => `What does the room at stop ${n} in my document cost?`], ["sheet", (n) => `When is item number ${n} in my sheet due?`], ["code", (n) => `What is base in price${n} in my file?`], ["slides", (n) => `How many people live by the harbour, as my slide for part ${n} says?`], ["markdown", () => "I wrote this trip plan myself. Is anything missing from it?"],
];

const kindNames = Object.keys(kinds) as Kind[];
const pick = <T>(list: readonly T[], index: number): T => list[index % list.length] as T;
/** A section or row somewhere in the item, another one each time. */
const place = (kind: Kind, lines: number, round: number) => 1 + Math.floor((kind === "sheet" ? lines - 2 : lines / 8 - 1) * pick([0.5, 0.25, 0.75, 0.4, 0.9], round));

function editRequest(index: number): PanelRequest {
  const lines = pick(sizes, index);
  const round = Math.floor(index / 5);
  // Every fifth one points at a passage. The others go through the four kinds.
  const pointing = index % 5 === 4;
  const kind = pointing ? "markdown" : pick(kindNames, index % 5);
  const number = place(kind, lines, round);
  const item = itemOf(kind, lines, index);
  const change = pointing ? pick(marked, round) : pick(changes[kind], round)(number);
  const from = item.text.indexOf(change.old, pointing ? item.text.indexOf(`## Stop ${number}:`) : 0);
  const after = item.text.slice(0, from) + change.next + item.text.slice(from + change.old.length);
  if (pointing) item.pointed = { from, text: change.old };
  return { action: "edit", ask: change.ask, item, history: index % 2 ? "read" : "wrote", after, call: { action: "edit", id: item.id, ...(pointing ? {} : { old_text: change.old }), new_text: change.next } };
}

export const panelRequests: PanelRequest[] = [
  ...creates.map(([type, ask], index): PanelRequest => ({ action: "create", ask, type, item: itemOf(pick(kindNames, index), pick(sizes, index), index), history: "wrote", call: { action: "create", type, title: "New", content: "Something new" } })),
  ...Array.from({ length: 25 }, (_, index) => editRequest(index)),
  ...Array.from({ length: 10 }, (_, index): PanelRequest => {
    const kind = pick(kindNames, index);
    const [ask, content] = pick(rewrites[kind], Math.floor(index / 4));
    const item = itemOf(kind, pick(sizes, index), index);
    return { action: "update", ask, item, history: "wrote", call: { action: "update", id: item.id, content } };
  }),
  ...questions.map(([kind, ask], index): PanelRequest => {
    const item = itemOf(kind, pick(sizes, index), index);
    return { action: "read", ask: ask(place(kind, pick(sizes, index), index)), item, history: "told", call: { action: "read", id: item.id } };
  }),
];

/** What was said before the request, with the item the way the model got to know it. */
function conversation({ item, history, ask, call }: PanelRequest, items: PanelStandIn[]): ChatMessage[] {
  const { word } = kinds[item.type as Kind];
  const messages: ChatMessage[] = [{ role: "system", content: baseInstructions("chat") }];
  const called = (args: PanelCall, result: string, closing: string) => messages.push(
    { role: "assistant", content: "", tool_calls: [{ id: "call_before", type: "function", function: { name: "panel", arguments: JSON.stringify(args) } }] },
    { role: "tool", tool_call_id: "call_before", content: result }, { role: "assistant", content: closing });
  const added = `<notice>The user added "${item.title}" (item ${item.id}, ${word}) to this conversation. Read it with panel, action read, when you need it.</notice>\n\n`;
  if (history === "wrote") {
    messages.push({ role: "user", content: `Make the ${word} "${item.title}" and show it to me.` });
    called({ action: "create", type: item.type, title: item.title, content: item.text }, `Shown to the user as "${item.title}", id ${item.id}, version 1. Do not repeat its content in your reply.`, `"${item.title}" is beside the chat.`);
  } else if (history === "read") {
    const passage = item.pointed?.from ?? item.text.indexOf(String(call.old_text));
    const args = { action: "read", id: item.id, start: Math.max(1, item.text.slice(0, passage).split("\n").length - 30) };
    messages.push({ role: "user", content: `${added}Have a look at this part of my ${word}.` });
    called(args, panelReply(items, args), "I have read it. What would you like to change?");
  }
  const about = item.pointed ? `About this part of "${item.title}" (item ${item.id}, version ${item.version}):\n${asSource(item.title, item.pointed.text)}\n\n` : "";
  messages.push({ role: "user", content: `${history === "told" ? added : ""}${about}${ask}` });
  return messages;
}

type Outcome = { /** What the model program said instead of answering. */ refused?: string; right: boolean; readFirst: boolean; /** At which try the edit was applied; 0 when it was not. */ applied: number; /** Calls that did not do it, with why. */ failures: string[]; notes: string[] };

const withoutGaps = (text: string) => text.split("\n").map((line) => line.trimEnd()).filter(Boolean).join("\n");
const short = (text: string, most: number) => { const line = text.replaceAll("\n", "\\n"); return line.length > most ? `${line.slice(0, most)}… (${line.length} characters)` : line; };

/** What the app lets a reply take with a window of 32,768 tokens. */
const mostReply = 8192;

async function measureOne(endpoint: ModelEndpoint, request: PanelRequest, seed: number): Promise<Outcome> {
  const outcome: Outcome = { right: false, readFirst: false, applied: 0, failures: [], notes: [] };
  const items = [structuredClone(request.item)];
  const messages = conversation(request, items);
  let calls = 0;
  let tries = 0;
  for (let turn = 0; turn < 6; turn++) {
    let message: Awaited<ReturnType<typeof completeChat>>["message"];
    try {
      ({ message } = await completeChat(endpoint, { messages, tools: [definition], seed, maxTokens: mostReply, reasoning: "off" }));
    } catch (error) {
      // Without an answer at all there is nothing to measure. A refusal concerns this one request.
      if (!(error instanceof ModelError) || error.code === "unreachable" || error.code === "interrupted") throw error;
      outcome.refused = short(error.message, 300);
      outcome.failures.push(`refused by the model program: ${outcome.refused}`);
      return outcome;
    }
    if (!message.toolCalls.length) {
      if (!calls || (request.action === "edit" && !tries)) outcome.failures.push(`no call: ${short(message.content, 200)}`);
      return outcome;
    }
    messages.push({ role: "assistant", content: message.content, tool_calls: message.toolCalls.map((call) => ({ ...call, function: { ...call.function, arguments: historyArguments(call.function.arguments) } })) });
    for (const call of message.toolCalls) {
      const checked = checkToolCall(call, [definition]);
      const action = checked.ok ? checked.args.action : parseArguments(call.function.arguments)?.value.action;
      const answer = checked.ok ? panelReply(items, checked.args) : checked.error;
      const failed = (why: string) => outcome.failures.push(`${why}: ${short(call.function.arguments, 400)}\n        answer: ${short(answer, 200)}`);
      messages.push({ role: "tool", tool_call_id: call.id, content: answer });
      if (calls++ === 0) {
        outcome.right = checked.ok && action === request.action;
        outcome.readFirst = action === "read" && request.action !== "read";
        if (!outcome.right) failed(checked.ok ? `${String(action)} instead of ${request.action}` : "invalid call");
        if (request.action === "create" && outcome.right) {
          if (checked.ok && checked.args.type !== request.type) outcome.notes.push(`${String(checked.args.type)} instead of ${request.type}`);
          const wrong = answer.split("\n").filter((line) => /^(?:Row|Slide) \d|^Give /.test(line));
          if (wrong.length) outcome.notes.push(wrong.join(" "));
        }
        if (request.action !== "edit") return outcome;
      }
      if (checked.ok && action === "read") continue;
      tries++;
      if (action === "edit" && withoutGaps(items[0]?.text ?? "") === withoutGaps(request.after ?? "")) { outcome.applied = tries; return outcome; }
      if (calls > 1 || outcome.right) failed(answer.startsWith("Shown") ? "changed something else" : "not applied");
      if (tries === 2) return outcome;
    }
  }
  return outcome;
}

/** Puts all the requests to the model one after another. `print` gets each failure as it happens, and the shares at the end. */
export async function measurePanel(endpoint: ModelEndpoint, print: (line: string) => void): Promise<{ ok: boolean; rows: ConformanceRow[] }> {
  const outcomes: { request: PanelRequest; outcome: Outcome }[] = [];
  for (const [index, request] of panelRequests.entries()) {
    const outcome = await measureOne(endpoint, request, index + 1);
    outcomes.push({ request, outcome });
    const name = `${index + 1}/${panelRequests.length} ${request.action}, ${request.item.type} of ${request.item.text.split("\n").length} lines`;
    for (const failure of outcome.failures) print(`FAIL  ${name}: ${request.ask}\n        ${failure}`);
    for (const note of outcome.notes) print(`note  ${name}: ${request.ask}\n        ${note}`);
  }
  // A wrong name or a missing key is refused every time, and that says nothing about the model.
  if (outcomes.every(({ outcome }) => outcome.refused)) throw new Error(`The model program refused every request: ${outcomes[0]?.outcome.refused}`);
  const of = (action: Action) => outcomes.filter(({ request }) => request.action === action);
  const right = (list: typeof outcomes) => list.filter(({ outcome }) => outcome.right).length;
  const share = (test: string, passed: number, total: number, least: number, note = ""): ConformanceRow => { const floor = Math.ceil(least * total); return { test, passed, of: total, floor, ok: passed >= floor, ...(note ? { note } : {}) }; };
  const edits = of("edit");
  const readFirst = outcomes.filter(({ outcome }) => outcome.readFirst).length;
  const rows = [
    share("Right action", right(outcomes), outcomes.length, 0.9, readFirst ? `${readFirst} read the item first` : ""),
    share("Edits applied at the first try", edits.filter(({ outcome }) => outcome.applied === 1).length, edits.length, 0.75),
    share("Edits applied after one more try", edits.filter(({ outcome }) => outcome.applied > 0).length, edits.length, 0.92),
  ];
  print(`\nRight action for each: ${(["create", "edit", "update", "read"] as const).map((action) => `${action} ${right(of(action))}/${of(action).length}`).join(", ")}`);
  for (const row of rows) print(`${row.ok ? "pass" : "BELOW"}  ${row.test}: ${row.passed}/${row.of}, ${Math.round((row.passed / row.of) * 100)}% (floor ${row.floor})${row.note ? `  [${row.note}]` : ""}`);
  return { ok: rows.every((row) => row.ok), rows };
}

if (import.meta.main) {
  const { values } = parseArgs({ options: { model: { type: "string" }, address: { type: "string" }, kind: { type: "string", default: "llamacpp" } } });
  const baseUrl = values.address?.replace(/\/+$/, "").replace(/\/v1$/, "");
  if (!values.model || !baseUrl) {
    console.error("Usage: node tests/conformance/panel.ts --model <name there> --address <address> [--kind llamacpp|ollama|lmstudio|vllm|openai]");
    process.exit(2);
  }
  console.log(`${values.model} on ${values.kind} at ${baseUrl}`);
  try {
    const { ok } = await measurePanel({ kind: values.kind as ConnectionKind, baseUrl, model: values.model, fetch: globalThis.fetch as ModelEndpoint["fetch"] }, console.log);
    process.exit(ok ? 0 : 1);
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exit(2);
  }
}

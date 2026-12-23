/**
 * Times the same eight small tasks with 1, 2 and 4 requests at once, through the whole server.
 * Usage: node tests/conformance/parallel.ts [--address <address>] [--kind <kind>] [--model <name there>] [--rounds 1] [--delay 600]
 * Without an address the helpers are played by a scripted model that takes `delay` milliseconds a reply. That shows only
 * that the server lets them overlap, and says nothing about a real model.
 */
import { parseArgs } from "node:util";
import { type ConnectionKind, listModels, type ModelEndpoint } from "../../packages/runtime/src/index.ts";
import { FakeModel, type FakeRequest } from "../fixtures/fake-model.ts";
import { startTestServer } from "../fixtures/server.ts";

const { values } = parseArgs({ options: {
  address: { type: "string" }, kind: { type: "string", default: "llamacpp" }, model: { type: "string" }, rounds: { type: "string", default: "1" }, delay: { type: "string", default: "600" },
} });
const address = values.address?.replace(/\/+$/, "").replace(/\/v1$/, "");
const rounds = Math.max(1, Number(values.rounds) || 1);
const topics = ["a kettle", "a ladder", "a compass", "a bicycle", "a lighthouse", "an umbrella", "a violin", "a greenhouse"];
const tasks = topics.map((topic, index) => ({ id: `task-${index + 1}`, helper: "scout", task: `[part] Do not use any tool. Answer from what you know, in three sentences: what is ${topic} for, and how does it work?` }));

let model = values.model ?? "";
if (address && !model) model = (await listModels({ kind: values.kind as ConnectionKind, baseUrl: address, model: "", fetch: globalThis.fetch as ModelEndpoint["fetch"] })).find((each) => each.purpose === "chat")?.id ?? "";
if (address && !model) { console.error(`${address} lists no models. Name one with --model.`); process.exit(2); }

const isHelper = (request: FakeRequest) => JSON.stringify(request.messages.find((message) => message.role === "user")?.content ?? "").includes("[part]");
/** Plays the parent, so that the plan is the same each time. A scripted reply comes in three parts. */
const front = new FakeModel((request) => {
  if (isHelper(request)) return { text: "It is done.", delayMs: Number(values.delay) / 3 };
  return request.messages.at(-1)?.role === "tool" ? { text: "All handed on." } : { calls: [{ name: "delegate", args: { tasks } }] };
});
let now = 0;
let most = 0;
let served = 0;
const { fetch: scripted } = front;
/** Passes the helpers' requests on to the real model, and counts how many are under way together. */
const relay = async (...[url, init]: Parameters<typeof scripted>): Promise<Response> => {
  const { pathname, search } = new URL(url);
  const request = pathname === "/v1/chat/completions" ? (JSON.parse(String(init?.body ?? "{}")) as FakeRequest) : undefined;
  const helper = request !== undefined && isHelper(request);
  if (!address && !helper) return scripted(url, init);
  if (address && !helper && pathname !== "/props" && !pathname.startsWith("/slots")) return scripted(url, init);
  const answer = address
    ? await globalThis.fetch(`${address}${pathname}${search}`, { method: init?.method ?? "GET", headers: { "content-type": "application/json" }, ...(request ? { body: JSON.stringify({ ...request, model }) } : init?.method === "POST" ? { body: init.body ?? "{}" } : {}), signal: init?.signal ?? null })
    : await scripted(url, init);
  if (!helper || !answer.body) return new Response(answer.body, { status: answer.status, headers: { "content-type": answer.headers.get("content-type") ?? "application/json" } });
  const body = answer.body;
  served++;
  most = Math.max(most, ++now);
  return new Response(new ReadableStream<Uint8Array>({
    async start(controller) {
      try { for await (const chunk of body) controller.enqueue(chunk as Uint8Array); controller.close(); } catch (error) { controller.error(error); } finally { now--; }
    },
  }), { status: answer.status, headers: { "content-type": "text/event-stream" } });
};
Object.assign(front, { fetch: relay });

const server = await startTestServer({ model: front });
try {
  const client = await server.administrator();
  const [connection] = await client.call("models.connections", {});
  if (!connection) throw new Error("The server has no model connection.");
  const { id, name, kind, address: here, scope, offeredAtOnce } = connection;
  console.log(address ? `${model} at ${address}${offeredAtOnce === null ? "" : `, which offers ${offeredAtOnce} at once`}` : `A scripted model that takes ${values.delay} ms a reply. This says nothing about real models.`);
  const workspace = await client.call("workspaces.create", { name: "Timing", kind: "scratch" });
  const run = async (requestsAtOnce: number) => {
    await client.confirmed("models.saveConnection", { id, name, kind, address: here, scope, enabled: true, custom: { ...connection.custom, requestsAtOnce } });
    const agent = await client.call("conversations.create", { kind: "agent", workspaceId: workspace.id, mode: "accept-edits", effort: "off" });
    await client.call("conversations.update", { id: agent.id, title: `Timing ${requestsAtOnce}` });
    most = 0; served = 0;
    const from = performance.now();
    await client.call("conversations.send", { id: agent.id, text: "Hand on the eight tasks." });
    for (;;) {
      const view = await client.call("conversations.open", { id: agent.id });
      const result = view.events.find((event) => event.kind === "tool");
      if (view.conversation.activity === "idle") return { seconds: (performance.now() - from) / 1000, most, served, done: result?.kind === "tool" ? result.body.summary : "no result" };
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
  };
  // A real model may still have to be loaded, and then knows the texts from before. This round is not counted.
  if (address) await run(1);
  const rows: { atOnce: number; seconds: number; most: number; served: number; done: string }[] = [];
  for (const atOnce of [1, 2, 4]) {
    const all = [];
    for (let round = 0; round < rounds; round++) all.push(await run(atOnce));
    all.sort((a, b) => a.seconds - b.seconds);
    rows.push({ atOnce, ...(all[Math.floor(all.length / 2)] as (typeof all)[number]) });
  }
  const once = rows[0]?.seconds ?? 0;
  console.log("\n| Requests at once | Most seen together | Helper replies | Seconds | Times as fast | Result |\n|---|---|---|---|---|---|");
  for (const row of rows) console.log(`| ${row.atOnce} | ${row.most} | ${row.served} | ${row.seconds.toFixed(1)} | ${(once / row.seconds).toFixed(1)} | ${row.done} |`);
  client.close();
} finally { await server.stop(); }
process.exit(0);

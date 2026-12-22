/** Milestone 5 in the container: a public connector from an unmodified config, installed once and then run offline and confined. */
import { TestClient } from "../fixtures/client.ts";
import { FakeModel } from "../fixtures/fake-model.ts";
import { Stack } from "./stack.ts";

const model = new FakeModel();
const backend = await model.listen(0, "127.0.0.1");
const stack = new Stack("nhaccept5", 8095, { NH_MODEL_ADDRESS: `http://host.docker.internal:${(backend.address() as { port: number }).port}` });
let failures = 0;
const check = (name: string, ok: boolean, detail = "") => { console.log(`${ok ? "pass" : "FAIL"}  ${name}${detail ? `  [${detail}]` : ""}`); if (!ok) failures++; };
stack.remove();
stack.up();
await stack.ready();
const client = new TestClient(stack.port);
await client.signIn("setup", { code: stack.setupCode(), username: "ada", password: client.password });
await client.connect();

const config = JSON.stringify({ mcpServers: { everything: { command: "npx", args: ["-y", "@modelcontextprotocol/server-everything@2.5.0"] }, time: { command: "uvx", args: ["mcp-server-time", "--local-timezone", "UTC"] }, missing: { command: "ruby", args: ["x.rb"] } } });
const drafts = await client.call("connectors.readConfig", { text: config });
const settle = async (id: string) => { for (;;) { const found = (await client.call("connectors.list", {})).find((entry) => entry.id === id); if (found && !["starting", "installing"].includes(found.state)) return found; await new Promise((r) => setTimeout(r, 500)); } };
const states: Record<string, Awaited<ReturnType<typeof settle>>> = {};
for (const draft of drafts) {
  const saved = await client.confirmed("connectors.save", { name: draft.name, scope: "personal", transport: draft.transport });
  await client.confirmed("connectors.enable", { id: saved.id, enabled: true });
  const waiting = await settle(saved.id);
  await client.confirmed("connectors.consent", { id: saved.id, consent: waiting.consent });
  states[draft.name] = await settle(saved.id);
}
const show = (name: string) => `${states[name]?.state} ${states[name]?.tools.length} tools ${states[name]?.protocol} ${states[name]?.problem} ${states[name]?.state === "ready" ? "" : states[name]?.log.slice(-3).join(" / ")}`;
check("an npx connector starts from an unmodified config", states.everything?.state === "ready" && (states.everything?.tools.length ?? 0) > 3, show("everything"));
check("a uvx connector does too", states.time?.state === "ready", show("time"));
check("a program that is not in the image fails with that reason", states.missing?.state === "failed" && /ruby/.test(states.missing.problem), states.missing?.problem);

const use = async (tool: string, args: object) => {
  model.script = (request) => (request.messages.at(-1)?.role === "tool" ? { text: "done" } : { calls: [{ name: "call_tool", args: { name: tool, arguments: args } }] });
  const { id } = await client.call("conversations.create", { kind: "chat" });
  await client.call("conversations.send", { id, text: `use ${tool}` });
  for (let i = 0; i < 100; i++) {
    const view = await client.call("conversations.open", { id });
    for (const request of view.pending) await client.call("conversations.answer", { id, requestId: request.id, answer: { kind: "permission", allow: true } });
    if (view.conversation.activity === "idle") return view.events.filter((event) => event.kind === "tool").map((event) => event.body.text).join("\n");
    await new Promise((r) => setTimeout(r, 100));
  }
  return "no answer";
};
check("a tool call works after the permission prompt", (await use("everything.echo", { message: "hello heron" })).includes("hello heron"));
check("so does the Python one", /UTC|datetime/.test(await use("time.get_current_time", { timezone: "UTC" })));
const log = await client.call("privacy.log", {});
check("only the package registries were contacted", log.every((entry) => ["model", "package"].includes(entry.purpose) || !entry.allowed) && log.some((entry) => entry.host === "registry.npmjs.org"), [...new Set(log.map((entry) => `${entry.purpose}:${entry.host}`))].join(", "));
const before = log.length;
await client.call("connectors.restart", { id: states.everything?.id as string });
check("a restart runs the installed copy without fetching again", (await settle(states.everything?.id as string)).state === "ready" && (await client.call("privacy.log", {})).filter((entry) => entry.purpose === "package").length === log.filter((entry) => entry.purpose === "package").length, `${before} log entries`);
client.close();
backend.closeAllConnections();
backend.close();
if (!process.argv.includes("--keep")) stack.remove();
process.exit(failures ? 1 : 0);

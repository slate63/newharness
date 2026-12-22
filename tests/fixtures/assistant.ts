import { afterEach, expect } from "vitest";
import type { PendingRequest } from "../../packages/protocol/src/index.ts";
import { TestClient } from "./client.ts";
import type { FakeReply, FakeRequest } from "./fake-model.ts";
import { startTestServer, type TestServer } from "./server.ts";

/** For tests in which the assistant asks for a change with the built-in MCP server. */
const running: TestServer[] = [];
afterEach(async () => { await Promise.all(running.splice(0).map((server) => server.stop())); });

export type Call = { tool: string; args?: Record<string, unknown> };
export const callsTool = ({ tool, args = {} }: Call): FakeReply => ({ calls: [{ name: "call_tool", args: { name: `newharness.${tool}`, arguments: args } }] });
/** The model makes the wanted calls one after another, then says "done". */
export const plays = (...calls: (Call | FakeReply)[]) => (request: FakeRequest): FakeReply => {
  const from = request.messages.findLastIndex((message) => message.role === "user" && String(message.content).includes("go"));
  const next = calls[request.messages.slice(from).filter((message) => message.role === "tool").length];
  return next ? ("tool" in next ? callsTool(next) : next) : { text: "done" };
};
export async function start(options?: Parameters<typeof startTestServer>[0]) {
  const server = await startTestServer(options);
  running.push(server);
  const ada = await server.administrator();
  const play = (...calls: (Call | FakeReply)[]) => { server.model.script = plays(...calls); };
  return { server, ada, play };
}
export async function member(server: TestServer, ada: TestClient, username = "bob") {
  const { code } = await ada.confirmed("users.invite", { role: "member" });
  const bob = new TestClient(server.port);
  await bob.signIn("invitation", { code, username, password: bob.password });
  await bob.connect();
  return bob;
}
export type Card = Extract<PendingRequest, { kind: "change" }>;
export async function card(client: TestClient, id: string): Promise<Card> {
  let found: PendingRequest | undefined;
  await expect.poll(async () => { found = (await client.call("conversations.open", { id })).pending[0]; return found?.kind; }, { timeout: 10_000 }).toBe("change");
  return found as Card;
}
export const results = (view: Awaited<ReturnType<TestClient["settled"]>>) => view.events.flatMap((event) => (event.kind === "tool" ? [event.body] : []));
export const allow = (client: TestClient, id: string, request: Card, values?: Record<string, string>) => client.confirmed("conversations.answer", { id, requestId: request.id, answer: { kind: "change", allow: true, ...(values ? { values } : {}) } });
export const chat = async (client: TestClient, extra: { incognito?: boolean } = {}) => (await client.call("conversations.create", { kind: "chat", ...extra })).id;
export const makeProject = { tool: "create_project", args: { name: "Garden" } };

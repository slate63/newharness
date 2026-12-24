import { afterAll, afterEach, beforeAll, expect } from "vitest";
import { type ServiceEntry, services } from "../../packages/core/src/connectors/services.ts";
import type { PendingRequest } from "../../packages/protocol/src/index.ts";
import { TestClient } from "./client.ts";
import type { FakeReply, FakeRequest } from "./fake-model.ts";
import { startTestServer, type TestServer } from "./server.ts";

/** For tests in which the assistant asks for a change with the built-in MCP server. */
const running: TestServer[] = [];
const offered: ServiceEntry[] = [];
afterEach(async () => {
  for (const entry of offered.splice(0)) services.splice(services.indexOf(entry), 1);
  await Promise.all(running.splice(0).map((server) => server.stop()));
});
/** Puts an entry into the list of ready-made services for one test. Without changes it needs a sign-in, and people see it. */
export function offerService(change: Partial<ServiceEntry> = {}): ServiceEntry {
  const entry: ServiceEntry = {
    id: "heron-issues", name: "Heron", category: "work", summary: "Issues and projects", kind: "remote", address: "https://mcp.heron.example/mcp", asksAddress: false, hosts: ["mcp.heron.example"], shareable: true,
    ways: [{ way: "register", steps: [], wanted: [] }], access: [{ id: "read", title: "Read only", headers: {}, scopes: [] }, { id: "change", title: "Read and change", headers: {}, scopes: [] }],
    reads: ["issues", "comments"], changes: ["comments"], sees: "Heron sees what the assistant asks for.", manageUrl: "", checked: "2026-12-22", quietTools: [], ...change,
  };
  services.push(entry);
  offered.push(entry);
  return entry;
}
export const keyWay: ServiceEntry["ways"] = [{ way: "key", steps: [{ text: "Make a key in the settings there.", url: "https://heron.example/keys" }], wanted: [{ name: "key", title: "API key", help: "", secret: true, required: true, initial: "" }] }];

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
  return signedIn(server);
}
/**
 * One server for all tests of a `describe`, which gives it to them once it runs. For variations of one check that leave nothing behind for
 * the next: starting a server takes longer than such a check.
 */
export function startForAll(): () => Awaited<ReturnType<typeof start>> {
  let all: Awaited<ReturnType<typeof start>> | undefined;
  beforeAll(async () => { all = await signedIn(await startTestServer()); });
  afterAll(() => all?.server.stop());
  return () => all!;
}
async function signedIn(server: TestServer) {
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

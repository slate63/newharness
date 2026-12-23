import type { FoundTool } from "../../packages/core/src/connectors/manager.ts";
import { askToLeave, type LeaveAnswer, mayLeave, type PermissionAsk } from "../../packages/core/src/permissions/leaving.ts";
import type { PendingRequest } from "../../packages/protocol/src/index.ts";
import type { FakeReply, FakeRequest } from "./fake-model.ts";
import { startLooksAndPosts } from "./mcp/looks-and-posts.ts";
import type { TestClient } from "./client.ts";
import { startTestServer, type TestServer } from "./server.ts";

export type PermissionCard = Extract<PendingRequest, { kind: "permission" }>;
export const callsMcp = (name: string, text: string): FakeReply => ({ calls: [{ name: "call_tool", args: { name, arguments: { text } } }] });
export const isHelper = (request: FakeRequest) => String(request.messages[0]?.content).includes("# Your part");
/** What a helper was told first. */
export const briefOf = (request: FakeRequest) => String(request.messages.find((message) => message.role === "user")?.content ?? "");
/** How many results the last message has brought so far. */
export const stepsOf = (request: FakeRequest) => request.messages.slice(request.messages.findLastIndex((message) => message.role === "user")).filter((message) => message.role === "tool").length;

/** A server with MCP servers that are all set to "Allow", for tests of what may leave a conversation. */
export async function startLeaving(cleanup: (() => unknown)[], options?: Parameters<typeof startTestServer>[0]) {
  const server = await startTestServer(options);
  cleanup.unshift(() => server.stop());
  return leavingOn(server, await server.administrator(), cleanup);
}
/** The same on a server that runs, for the person who is signed in with this client. */
export async function leavingOn(server: TestServer, ada: TestClient, cleanup: (() => unknown)[]) {
  const { services } = server.core, { engine } = services;
  const space = services.spaces.get((await ada.call("server.info", {})).user.id);
  const save = async (name: string, url: string) => {
    const { id } = await ada.confirmed("connectors.save", { name, scope: "personal", transport: { type: "remote", url, headers: {}, secretHeaders: [], clientId: "" } });
    const state = async () => (await ada.call("connectors.list", {})).find((each) => each.id === id);
    const reaches = async (wanted: string) => {
      for (const until = Date.now() + 10_000; (await state())?.state !== wanted; await new Promise((resolve) => setTimeout(resolve, 30))) if (Date.now() > until) throw new Error(`${name} is ${(await state())?.state} and not ${wanted}. ${(await state())?.problem}`);
    };
    await ada.confirmed("connectors.enable", { id, enabled: true });
    await reaches("needs-consent");
    await ada.confirmed("connectors.consent", { id, consent: (await state())?.consent as string });
    await reaches("ready");
    for (const tool of ["look", "post"]) services.connectors.setTool(space.id, id, tool, "allow");
    return id;
  };
  /** Adds an MCP server whose tool `look` answers with these words. */
  const connect = async (name: string, says?: string) => {
    const mcp = await startLooksAndPosts(says);
    cleanup.push(mcp.close);
    await ada.confirmed("server.updateSettings", { allowedPrivate: [...(await ada.call("server.settings", {})).allowedPrivate, new URL(mcp.url).host] });
    return { ...mcp, id: await save(name, mcp.url) };
  };
  const chat = async (extra: { projectId?: string } = {}) => (await ada.call("conversations.create", { kind: "chat", ...extra })).id;
  const agent = async (name = "Garden", extra: { projectId?: string } = {}) => (await ada.call("conversations.create", { kind: "agent", mode: "accept-edits", workspaceId: (await ada.call("workspaces.create", { name, kind: "scratch" })).id, ...extra })).id;
  const attach = async (id: string, name = "report.txt") => (JSON.parse((await ada.http("POST", `/api/upload?conversation=${id}&name=${encodeURIComponent(name)}`, "text")).body) as { id: string }).id;
  /** Writes a result as a tool would have. */
  const brings = (id: string, name: string, detail: Record<string, unknown>, ok = true) => engine.append(space, id, "tool", { callId: "c", name, ok, text: "text", summary: "", detail });
  /** What is said about a call of this tool now. */
  const may = (id: string, connectorId: string, tool = "post"): LeaveAnswer => {
    const found = services.connectors.readyNow(space.id).find((each) => each.connectorId === connectorId && each.tool.name === tool) as FoundTool;
    return mayLeave(services, space, id, { kind: "tool", connectorId, connector: found.connector, tool, full: found.full, readOnly: tool === "look", arguments: { text: "x" } });
  };
  const agree = (id: string, answer: LeaveAnswer, remember = false) => askToLeave(space, id, answer, { ask: async () => ({ kind: "permission", allow: true, remember }) });
  /** Sends a message and answers every card. Gives the cards. */
  const go = async (id: string, script: ((request: FakeRequest) => FakeReply) | undefined, answer: { allow: boolean; remember?: boolean; always?: boolean } = { allow: true }) => {
    if (script) server.model.script = script;
    const cards: PermissionCard[] = [];
    await ada.call("conversations.send", { id, text: "go" });
    for (;;) {
      const view = await ada.call("conversations.open", { id });
      if (view.conversation.activity === "idle") return cards;
      for (const request of view.pending) {
        if (request.kind !== "permission" || cards.some((card) => card.id === request.id)) continue;
        cards.push(request);
        await ada.confirmed("conversations.answer", { id, requestId: request.id, answer: { kind: "permission", ...answer } });
      }
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
  };
  let count = 0;
  /** Has one tool called once. */
  const calls = (id: string, name: string, answer?: Parameters<typeof go>[2]) => { const text = `${++count}`; return go(id, (request) => (stepsOf(request) ? { text: "Done." } : callsMcp(name, text)), answer); };
  return { server, ada, services, engine, space, save, connect, chat, agent, attach, brings, may, agree, go, calls };
}
export function cardOf(answer: LeaveAnswer): PermissionAsk {
  if (answer.ok || !("ask" in answer)) throw new Error(`No card: ${JSON.stringify(answer)}`);
  return answer.ask;
}

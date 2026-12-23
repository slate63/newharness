import { spawn } from "node:child_process";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type { FeatureModule } from "../../../packages/core/src/feature.ts";
import type { TestClient } from "../../fixtures/client.ts";
import { startTestServer } from "../../fixtures/server.ts";
import { privateMaterial } from "../../../packages/core/src/permissions/private-material.ts";

const cleanup: (() => unknown)[] = [];
afterEach(async () => { for (const stop of cleanup.splice(0).toReversed()) await stop(); });

async function start(options?: Parameters<typeof startTestServer>[0]) {
  const server = await startTestServer(options);
  cleanup.push(() => server.stop());
  const ada = await server.administrator();
  const { services } = server.core;
  const space = services.spaces.get(services.accounts.users()[0]?.id as string);
  const names = (id: string) => privateMaterial(services, space, id);
  const chat = async (projectId?: string) => (await ada.call("conversations.create", { kind: "chat", ...(projectId ? { projectId } : {}) })).id;
  const agent = async (name: string) => (await ada.call("conversations.create", { kind: "agent", workspaceId: (await ada.call("workspaces.create", { kind: "scratch", name })).id })).id;
  return { server, ada, services, space, names, chat, agent };
}
const attach = async (client: TestClient, id: string, name: string) => (JSON.parse((await client.http("POST", `/api/upload?conversation=${id}&name=${encodeURIComponent(name)}`, "text")).body) as { id: string }).id;
const result = (detail?: Record<string, unknown>, over: { name?: string; ok?: boolean; summary?: string; callId?: string } = {}) => ({ callId: "c", name: "call_tool", ok: true, text: "text", summary: "", ...over, ...(detail ? { detail } : {}) });

describe("what a conversation holds of the person's own", () => {
  it("names nothing in an empty chat, nor after words alone", async () => {
    const { ada, names, chat } = await start({ script: () => ({ text: "hello" }) });
    const id = await chat();
    expect(names(id)).toEqual([]);
    await ada.call("conversations.send", { id, text: "hi" });
    await ada.settled(id);
    expect(names(id)).toEqual([]);
  });

  it("names an attached file, also before its message is sent, because the model can read it already", async () => {
    const { ada, names, chat } = await start({ script: () => ({ text: "read" }) });
    const id = await chat();
    const file = await attach(ada, id, "report.txt");
    expect(names(id)).toEqual(["file report.txt"]);
    await ada.call("conversations.send", { id, text: "look", attachments: [file] });
    await ada.settled(id);
    expect(names(id)).toEqual(["file report.txt"]);
  });

  it("names the reference files of the project, and still does when the conversation has left it", async () => {
    const { services, space, ada, names, chat } = await start({ script: () => ({ text: "read" }) });
    const project = services.projects.create(space, "Garden", "");
    await services.projects.addFile(space, project.id, "plan.md", Buffer.from("Roses at the wall."));
    const [asked, searched, untouched] = [await chat(project.id), await chat(project.id), await chat(project.id)];
    for (const id of [asked, searched, untouched]) expect(names(id)).toEqual(["file plan.md"]);
    await ada.call("conversations.send", { id: asked, text: "what is planned?" });
    await ada.settled(asked);
    services.engine.append(space, searched, "tool", result({ sources: ["plan.md"] }, { name: "find" }));
    for (const id of [asked, searched, untouched]) await ada.call("conversations.update", { id, projectId: null });
    expect(names(asked)).toEqual(["file of a project this was in"]);
    expect(names(searched)).toEqual(["file plan.md"]);
    expect(names(untouched)).toEqual([]);
  });

  it("names the workspace of agent work", async () => {
    const { names, agent } = await start();
    expect(names(await agent("Garden"))).toEqual(["workspace Garden"]);
  });

  it("names the MCP server a result came from, once, and not the app's own or one that was never asked", async () => {
    const { services, space, names, chat } = await start();
    const id = await chat();
    const add = (body: ReturnType<typeof result>) => services.engine.append(space, id, "tool", body);
    add(result({ connector: "NewHarness", tool: "guide", builtIn: true }));
    add(result({ connector: "Calendar", tool: "list", notAllowed: true }, { ok: false }));
    add(result({ connector: "Calendar", tool: "list", invalid: true }, { ok: false }));
    add(result(undefined, { ok: false, summary: "did not run" }));
    expect(names(id)).toEqual([]);
    add(result({ connector: "Notes", tool: "search" }));
    add(result({ connector: "Notes", tool: "read" }, { ok: false }));
    expect(names(id)).toEqual(["MCP server Notes"]);
  });

  it("names the MCP server after a real call, after one that broke off, and after a prompt of it", async () => {
    const child = spawn(process.execPath, [join(import.meta.dirname, "../../fixtures/mcp/current-http.ts")], { stdio: ["ignore", "pipe", "ignore"] });
    cleanup.push(() => child.kill());
    const port = await new Promise<number>((resolve) => { child.stdout.once("data", (line: Buffer) => resolve((JSON.parse(line.toString()) as { port: number }).port)); });
    const { ada, services, space, names, chat } = await start({ script: (request) => (request.messages.at(-1)?.role === "tool" ? { text: "done" } : { calls: [{ name: "call_tool", args: { name: "my-notes.add", arguments: { a: 2, b: 40 } } }] }) });
    await ada.confirmed("server.updateSettings", { allowedPrivate: [...(await ada.call("server.settings", {})).allowedPrivate, `127.0.0.1:${port}`] });
    const { id: server } = await ada.confirmed("connectors.save", { name: "My notes", scope: "personal", transport: { type: "remote", url: `http://127.0.0.1:${port}/mcp`, headers: {}, secretHeaders: [], clientId: "" } });
    const state = async () => (await ada.call("connectors.list", {})).find((each) => each.id === server);
    await ada.confirmed("connectors.enable", { id: server, enabled: true });
    await expect.poll(async () => (await state())?.state, { timeout: 10_000 }).toBe("needs-consent");
    await ada.confirmed("connectors.consent", { id: server, consent: (await state())?.consent as string });
    await expect.poll(async () => (await state())?.state, { timeout: 10_000 }).toBe("ready");
    const id = await chat();
    await ada.call("conversations.send", { id, text: "add them" });
    await expect.poll(async () => (await ada.call("conversations.open", { id })).pending.length, { timeout: 10_000 }).toBe(1);
    expect(names(id)).toEqual([]);
    const [request] = (await ada.call("conversations.open", { id })).pending;
    await ada.call("conversations.answer", { id, requestId: request?.id as string, answer: { kind: "permission", allow: true } });
    await ada.settled(id);
    expect(names(id)).toEqual(["MCP server My notes"]);

    const asked = space.storeFor(id).path(id).find((event) => event.kind === "assistant");
    const broken = async (name: string) => {
      const other = await chat();
      const call = { id: "c", name: "call_tool", arguments: JSON.stringify({ name, arguments: {} }) };
      services.engine.append(space, other, "assistant", { ...(asked?.body as Extract<typeof asked, { kind: "assistant" }>["body"]), toolCalls: [call] });
      services.engine.append(space, other, "tool", result(undefined, { ok: false, summary: "failed" }));
      return names(other);
    };
    expect(await broken("my-notes.add")).toEqual(["MCP server My notes"]);
    // A tool can be called without its server's name when no other has the same.
    expect(await broken("add")).toEqual(["MCP server My notes"]);
    expect(await broken("newharness.guide")).toEqual([]);
    expect(await broken("guide")).toEqual([]);

    const prompted = await chat();
    services.engine.append(space, prompted, "notice", { label: "prompt:my-notes:daily", text: "text" });
    expect(names(prompted)).toEqual(["MCP server My notes"]);
  });

  it("goes by the branch that is shown for results, as the model sees them", async () => {
    const { services, space, names, chat } = await start();
    const id = await chat();
    services.engine.append(space, id, "notice", { label: "hint", text: "text" });
    const before = space.storeFor(id).head(id);
    services.engine.append(space, id, "tool", result({ connector: "Notes" }));
    expect(names(id)).toEqual(["MCP server Notes"]);
    space.storeFor(id).setHead(id, before);
    expect(names(id)).toEqual([]);
  });

  it("follows the conversation it helps and the chat it continues", async () => {
    const { services, space, ada, names, chat, agent } = await start({ script: () => ({ text: "summary" }) });
    const parentId = await agent("Garden");
    await attach(ada, parentId, "report.txt");
    const parent = space.conversation(parentId);
    const helper = space.createConversation({ kind: "agent", pinned: false, incognito: false, projectId: null, workspaceId: parent.workspaceId, model: parent.model, window: parent.window, effort: parent.effort, mode: parent.mode, instructions: "", parentId });
    services.engine.append(space, helper.id, "tool", result({ connector: "Notes" }));
    expect(names(helper.id).toSorted()).toEqual(["MCP server Notes", "file report.txt", "workspace Garden"]);

    const id = await chat();
    await ada.call("conversations.send", { id, text: "hi" });
    await ada.settled(id);
    const next = await ada.call("conversations.continueAsAgent", { id, workspaceId: parent.workspaceId as string });
    expect(names(next.id)).toEqual(["workspace Garden", "the chat it continues"]);
  });

  it("adds what features name, and leaves the beginning of the workspace's entry to the workspace", async () => {
    let marked = "";
    const copies: FeatureModule = { name: "copies", create: () => ({ privateText: (_space, id) => (id === marked ? ["copied item Plan", "", "workspace Garden", " workspace\tShed", "copied item Plan"] : []) }) };
    const { names, chat, agent } = await start({ features: [copies] });
    const plain = await chat();
    marked = await agent("Garden");
    expect(names(plain)).toEqual([]);
    const found = names(marked);
    expect(found).toEqual(["workspace Garden", "copied item Plan", "material of workspace Garden", "material of workspace Shed"]);
    expect(found.filter((name) => name.startsWith("workspace "))).toHaveLength(1);
  });

  it("counts a feature that cannot say what is there, so that nothing leaves unasked", async () => {
    const broken: FeatureModule = { name: "broken", create: () => ({ privateText: () => { throw new Error("no answer"); } }) };
    const { names, chat } = await start({ features: [broken] });
    expect(names(await chat())).toEqual(['something of "broken"']);
  });
});

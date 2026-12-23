import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { TestClient } from "../../fixtures/client.ts";
import type { FakeReply } from "../../fixtures/fake-model.ts";
import { startTestServer, type TestServer } from "../../fixtures/server.ts";

/** The same on every machine: without the command sandbox. With it is what `pnpm test:security` tests. */
vi.mock(import("../../../packages/core/src/workspace/sandbox-status.ts"), async (original) => ({ ...await original(), checkSandbox: async () => ({ available: false, reason: "The sandbox is off in this test." }) }));

let server: TestServer;
let client: TestClient;
let id: string;
let folder: string;
beforeAll(async () => {
  server = await startTestServer();
  client = await server.administrator();
  const workspace = await client.call("workspaces.create", { name: "w", kind: "scratch" });
  id = (await client.call("conversations.create", { kind: "agent", workspaceId: workspace.id, mode: "accept-edits", effort: "off" })).id;
  folder = server.core.services.workspaceManager.folder(space(), workspace.id);
}, 60_000);
afterAll(async () => { client.close(); await server.stop(); }, 30_000);
const space = () => server.core.services.spaces.get(server.core.services.accounts.users()[0]?.id as string);
const call = (name: string, args: object): FakeReply => ({ calls: [{ name, args }] });
/** One helper, asked for in a list of one. */
const hand = (helper: string, task: string, files?: string[]): FakeReply => call("delegate", { tasks: [{ id: "part", helper, task, ...(files ? { files } : {}) }] });
let round = 0;
/** Plays one round; the first turn is the main assistant's, the next ones the helper's. */
const play = async (...turns: FakeReply[]) => {
  let turn = 0;
  const from = server.model.requests.length;
  server.model.script = () => turns[turn++] ?? { text: "Done." };
  const view = await client.say(id, `round ${++round}`);
  const result = view.events.findLast((event) => event.kind === "tool");
  return { requests: server.model.requests.slice(from), result: result?.kind === "tool" ? result.body : undefined };
};
const last = (request: { messages: { content: unknown }[] } | undefined) => String(request?.messages.at(-1)?.content);

describe("helpers of five kinds", () => {
  it.each([
    ["scout", "find,read,search"], ["reviewer", "find,read,search"], ["checker", "find,read,search"], ["builder", "activate_skill,call_tool,edit,find,read,search,write"], ["joiner", "activate_skill,call_tool,edit,find,read,search,write"],
  ])("%s gets its own brief and tools", async (helper, tools) => {
    const { requests, result } = await play(hand(helper, "The task."), { text: "The report." });
    // `run` is absent because there is no sandbox here.
    expect(requests[1]?.tools?.map((tool) => tool.function.name).sort().join()).toBe(tools);
    const system = String(requests[1]?.messages[0]?.content);
    expect(system).toContain(`You are a ${helper}.`);
    expect(system).not.toMatch(/ask_user|with todo/);
    expect(system.includes("# Skills")).toBe(tools.includes("activate_skill"));
    if (helper === "checker") expect(system).toContain("Nothing was run");
    expect(last(requests[1])).toContain("The task.");
    expect(result).toMatchObject({ ok: true, text: expect.stringContaining("The report."), detail: { reports: [{ id: "part", helper, state: "done", text: "The report." }] } });
  });
  it("keeps the short form as a builder with no limit", async () => {
    const { requests } = await play(call("delegate", { task: "Write it." }), call("write", { path: "short.txt", content: "x" }), { text: "Written." });
    expect(String(requests[1]?.messages[0]?.content)).toContain("You are a builder.");
    expect(readFileSync(join(folder, "short.txt"), "utf8")).toBe("x");
  });
  it("lets a builder change its files and refuses the rest, naming what is allowed", async () => {
    writeFileSync(join(folder, "other.ts"), "const a = 1;\n");
    const { requests } = await play(
      hand("builder", "Build.", ["src/**"]), call("write", { path: "src/a.txt", content: "a" }), call("write", { path: "src/../b.txt", content: "b" }),
      call("edit", { path: "other.ts", old_text: "1", new_text: "2" }), { text: "Built." },
    );
    expect(readFileSync(join(folder, "src/a.txt"), "utf8")).toBe("a");
    for (const request of requests.slice(3, 5)) expect(last(request)).toContain("You may change only: /workspace/src/**");
    expect(existsSync(join(folder, "b.txt"))).toBe(false);
    expect(readFileSync(join(folder, "other.ts"), "utf8")).toBe("const a = 1;\n");
  });
  it.each(["scout", "checker", "reviewer"])("refuses a change by a %s that calls a tool it was not given", async (helper) => {
    const { requests } = await play(hand(helper, "Look."), call("write", { path: "sneaked.txt", content: "x" }), call("delegate", { task: "again" }), { text: "Seen." });
    expect(last(requests[2])).toMatch(/no tool|not available/i);
    expect(existsSync(join(folder, "sneaked.txt"))).toBe(false);
  });
  it("explains files that cannot be used, and starts nobody", async () => {
    for (const [helper, file] of [["builder", "../up"], ["joiner", "/etc/passwd"]] as const) {
      const { requests, result } = await play(hand(helper, `Try ${file}`, [file]));
      expect(requests).toHaveLength(2);
      expect(result).toMatchObject({ ok: false, text: expect.stringMatching(/files/) });
    }
  });
  it("leaves no helper behind, and opens conversations saved before there were kinds", async () => {
    const store = space().conversations;
    expect(store.all().every((entry) => entry.parentId === null)).toBe(true);
    const body = JSON.parse(String(store.db.get("SELECT body FROM conversations WHERE id = ?", id)?.body)) as Record<string, unknown>;
    delete body.helper;
    store.db.run("UPDATE conversations SET body = ? WHERE id = ?", JSON.stringify(body), id);
    expect(store.get(id).helper).toBeNull();
    expect((await client.call("conversations.open", { id })).conversation.id).toBe(id);
  });
});

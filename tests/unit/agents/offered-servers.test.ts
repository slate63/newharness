import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import { installPackage, startProgram } from "../../../packages/core/src/workspace/programs.ts";
import { startLeaving } from "../../fixtures/leaving.ts";
import { startCounted } from "../../fixtures/mcp/counted.ts";

// The sandbox works here, so that nothing but the folder itself speaks against a program.
vi.mock(import("../../../packages/core/src/workspace/sandbox-status.ts"), async (original) => ({ ...await original(), checkSandbox: async () => ({ available: true as const, reason: "" }) }));
vi.mock(import("../../../packages/core/src/workspace/programs.ts"), async (original) => ({ ...await original(), installPackage: vi.fn(), startProgram: vi.fn() }));
const cleanup: (() => unknown)[] = [];
afterEach(async () => { for (const stop of cleanup.splice(0)) await stop(); });

/** A folder of the server's machine with a file that names MCP servers, as a trusted workspace. */
async function start(writable: boolean) {
  const root = mkdtempSync(join(tmpdir(), "nh-offered-")), papers = join(root, "papers");
  mkdirSync(papers);
  const mcp = await startCounted("db");
  cleanup.push(mcp.close);
  writeFileSync(join(papers, ".mcp.json"), JSON.stringify({ mcpServers: { db: { type: "http", url: mcp.url }, tool: { command: "npx", args: ["-y", "a-package@1.0.0"] } } }));
  const h = await startLeaving(cleanup, { env: { NH_OFFERED_DIR: root } });
  const offer = (people: string[]) => h.ada.confirmed("folders.save", { name: "papers", writable, people });
  await offer([h.space.id]);
  await h.ada.confirmed("server.updateSettings", { allowedPrivate: [...(await h.ada.call("server.settings", {})).allowedPrivate, new URL(mcp.url).host] });
  const { id } = await h.ada.call("workspaces.create", { name: "Papers", kind: "offered", offered: "papers" });
  await h.ada.call("workspaces.update", { id, trusted: true });
  const entry = async (key: string) => (await h.ada.call("workspaces.servers", { id })).servers.find((each) => each.key === key);
  const add = async (key: string) => h.ada.confirmed("workspaces.addServer", { id, key, hash: (await entry(key))?.hash ?? "", values: {} });
  const names = async () => (await h.services.connectors.tools(h.space.id, id)).filter(({ ofWorkspace }) => ofWorkspace).map(({ full }) => full);
  const problem = (connectorId: string) => h.services.connectors.describe(h.space.id, connectorId).problem;
  return { ...h, papers, offer, id, entry, add, names, problem };
}

it("a program that such a folder names is blocked, and cannot be added", async () => {
  const h = await start(true);
  const refusal = "A folder of the server's machine cannot be given to an MCP server.";
  expect(await h.entry("tool")).toMatchObject({ state: "blocked", problem: refusal });
  await expect(h.add("tool")).rejects.toMatchObject({ code: "refused", message: refusal });
  expect(await h.ada.call("connectors.list", {})).not.toContainEqual(expect.objectContaining({ name: "tool" }));
  expect([vi.mocked(installPackage).mock.calls, vi.mocked(startProgram).mock.calls]).toEqual([[], []]);
});

it("a remote one is held while the folder is away or not offered any more, says why, and nothing else fails", async () => {
  const h = await start(false);
  const { id: server } = await h.add("db");
  const all = await h.names();
  expect(all.length).toBeGreaterThan(0);
  renameSync(h.papers, `${h.papers}-away`);
  expect(await h.names()).toEqual([]);
  expect(h.problem(server)).toBe("The MCP server db cannot be used now. The folder is not there. Is it still mounted?");
  expect((await h.ada.call("connectors.list", {})).map(({ id }) => id)).toContain(server);
  renameSync(`${h.papers}-away`, h.papers);
  await h.offer([]);
  expect(await h.names()).toEqual([]);
  expect(h.problem(server)).toBe("The MCP server db cannot be used now. That folder no longer exists.");
  // Deleting the workspace takes the server away, and leaves the folder as it is.
  await h.ada.confirmed("workspaces.delete", { id: h.id });
  expect((await h.ada.call("connectors.list", {})).map(({ id }) => id)).not.toContain(server);
  expect(readdirSync(h.papers)).toEqual([".mcp.json"]);
});

it("a file that a chat made is kept in it only when it may be changed, beside what is there", async () => {
  for (const writable of [true, false]) {
    const h = await start(writable);
    const { id: own } = await h.ada.call("workspaces.create", { name: "Own", kind: "scratch" });
    const { id: conversationId } = await h.ada.call("conversations.create", { kind: "agent", mode: "accept-edits", workspaceId: own });
    let step = 0;
    await h.go(conversationId, () => (step++ ? { text: "Done." } : { calls: [{ name: "write", args: { path: "/workspace/notes.txt", content: "new\n" } }] }));
    const [file] = (await h.ada.call("files.list", { conversationId })).files;
    writeFileSync(join(h.papers, "notes.txt"), "mine\n");
    const kept = h.ada.call("files.keep", { conversationId, id: file?.id ?? "", to: { workspaceId: h.id, folder: "" } });
    if (writable) expect(await kept).toEqual({ name: "notes (2).txt" });
    else await expect(kept).rejects.toMatchObject({ code: "refused" });
    expect(readFileSync(join(h.papers, "notes.txt"), "utf8")).toBe("mine\n");
    expect(readdirSync(h.papers).sort()).toEqual([".mcp.json", ...(writable ? ["notes (2).txt"] : []), "notes.txt"]);
    expect(existsSync(join(h.papers, "from-chat"))).toBe(false);
  }
});

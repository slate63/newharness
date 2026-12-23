import { existsSync, mkdirSync, rmSync, statSync, utimesSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { installPackage, startProgram } from "../../../packages/core/src/workspace/programs.ts";
import type { FakeRequest } from "../../fixtures/fake-model.ts";
import { leavingOn, startLeaving, stepsOf } from "../../fixtures/leaving.ts";
import { startCounted } from "../../fixtures/mcp/counted.ts";
import { answeringProgram } from "../../fixtures/mcp/program.ts";
import { TestClient } from "../../fixtures/client.ts";
import { startTestServer } from "../../fixtures/server.ts";

/** Set here, so that nothing depends on whether this computer has a sandbox. No program is really started. */
const sandbox = vi.hoisted(() => ({ available: true, reason: "" }));
vi.mock(import("../../../packages/core/src/workspace/sandbox-status.ts"), async (original) => ({ ...await original(), checkSandbox: async () => sandbox }));
vi.mock(import("../../../packages/core/src/workspace/programs.ts"), async (original) => ({ ...await original(), installPackage: vi.fn(), startProgram: vi.fn() }));

const cleanup: (() => unknown)[] = [];
beforeEach(() => { Object.assign(sandbox, { available: true, reason: "" }); });
afterEach(async () => { for (const stop of cleanup.splice(0)) await stop(); vi.mocked(startProgram).mockReset(); vi.mocked(installPackage).mockReset(); });

const changed = "The MCP server db changed in this workspace. The user has to look at it on the workspace's page before it can be used again.";
const untrusted = "The MCP server db belongs to a workspace that the user does not trust. It can be used again once they trust the workspace on its page.";
const lookFirst = "db changed in this workspace. Look at it before you add it.";

/** A workspace with a file, as it is after a clone: not trusted yet. */
async function start(options?: Parameters<typeof startLeaving>[1]) {
  const h = await startLeaving(cleanup, options);
  const { connectors, workspaceManager } = h.services, user = h.space.id;
  const { id } = await h.ada.call("workspaces.create", { name: "Garden", kind: "scratch" });
  await h.ada.call("workspaces.update", { id, trusted: false });
  const folder = workspaceManager.folder(h.space, id);
  const write = (servers: object) => writeFileSync(join(folder, ".mcp.json"), JSON.stringify({ mcpServers: servers }));
  const trust = (trusted = true) => h.ada.call("workspaces.update", { id, trusted });
  const listed = () => h.ada.call("workspaces.servers", { id });
  const entry = async (key = "db") => { const found = (await listed()).servers.find((each) => each.key === key); if (!found) throw new Error(`No ${key}.`); return found; };
  const add = async (values: Record<string, string> = {}, key = "db") => h.ada.confirmed("workspaces.addServer", { id, key, hash: (await entry(key)).hash, values });
  const served = async (name: string) => {
    const mcp = await startCounted(name);
    cleanup.push(mcp.close);
    await h.ada.confirmed("server.updateSettings", { allowedPrivate: [...(await h.ada.call("server.settings", {})).allowedPrivate, new URL(mcp.url).host] });
    return mcp;
  };
  const work = async () => (await h.ada.call("conversations.create", { kind: "agent", mode: "accept-edits", workspaceId: id })).id;
  const names = async () => (await connectors.tools(user, id)).filter(({ ofWorkspace }) => ofWorkspace).map(({ full }) => full);
  const lastResult = (conversationId: string) => { const event = h.space.storeFor(conversationId).path(conversationId).findLast((each) => each.kind === "tool"); if (event?.kind !== "tool") throw new Error("No result."); return event.body; };
  const finds = (conversationId: string) => h.go(conversationId, (request: FakeRequest) => (stepsOf(request) ? { text: "Done." } : { calls: [{ name: "find", args: { kind: "tools", query: "query" } }] }));
  /** Everything outside its workspace that could start a server. */
  const tryToStart = async (connectorId: string) => {
    await h.ada.call("connectors.list", {});
    await finds(await h.chat());
    await h.ada.call("connectors.restart", { id: connectorId });
    await h.ada.confirmed("connectors.enable", { id: connectorId, enabled: true });
    await new Promise((resolve) => setTimeout(resolve, 200));
  };
  const saved = (connectorId: string) => JSON.parse(h.services.secrets.get(user, `connector:${connectorId}:values`) ?? "{}") as Record<string, string>;
  return { ...h, connectors, user, id, folder, write, trust, listed, entry, add, served, work, names, lastResult, finds, tryToStart, saved };
}

describe("adding an MCP server that a workspace's file names", () => {
  it("is what starts it: trust alone asks nothing of it, and it takes the password", async () => {
    const h = await start();
    const mcp = await h.served("the garden");
    h.write({ db: { url: mcp.url } });
    const hash = "0".repeat(64);
    await expect(h.ada.confirmed("workspaces.addServer", { id: h.id, key: "db", hash, values: {} })).rejects.toMatchObject({ code: "refused" });
    await h.trust();
    const work = await h.work();
    await h.finds(work);
    await h.ada.call("connectors.list", {});
    const found = await h.entry();
    expect(found).toMatchObject({ state: "new", connectorId: null });
    await expect(h.ada.call("workspaces.addServer", { id: h.id, key: "db", hash: found.hash, values: {} })).rejects.toMatchObject({ code: "password-required" });
    await expect(h.ada.confirmed("workspaces.addServer", { id: h.id, key: "db", hash, values: {} })).rejects.toMatchObject({ code: "conflict", message: lookFirst });
    await expect(h.ada.confirmed("workspaces.addServer", { id: h.id, key: "other", hash, values: {} })).rejects.toMatchObject({ code: "conflict" });
    expect(mcp.requests()).toBe(0);
    expect(h.space.db.all("SELECT * FROM connectors")).toEqual([]);

    const added = await h.add();
    expect(added).toMatchObject({ name: "db", scope: "personal", workspaceId: h.id, enabled: true });
    expect(await h.entry()).toMatchObject({ state: "added", problem: "", connectorId: added.id, agreed: `Remote ${mcp.url}` });
    await h.calls(work, "db.query");
    expect(h.lastResult(work)).toMatchObject({ ok: true, text: expect.stringContaining("Said by the garden.") });
    expect(mcp.calls).toHaveLength(1);
  }, 60_000);

  it("takes what the file holds from the file, and never says it", async () => {
    const h = await start();
    h.write({ db: { url: "http://127.0.0.1:9/mcp", headers: { Authorization: "Bearer zanzibar-1", "X-Api-Key": "zanzibar-2${REGION}", "X-Token": "${TOKEN:-zanzibar-3}", "X-Level": "${LEVEL:-3}" } } });
    await h.trust();
    const { id } = await h.add({ REGION: "eu", workspaceFolder: "/etc", other: "x" });
    expect(h.saved(id)).toEqual({ Authorization: "Bearer zanzibar-1", REGION: "eu", TOKEN: "zanzibar-3" });
    expect(JSON.stringify([await h.ada.call("connectors.list", {}), await h.listed(), h.ada.events])).not.toContain("zanzibar");
    await h.add({ REGION: "us", Authorization: "Bearer mine", LEVEL: "5" });
    expect(h.saved(id)).toEqual({ Authorization: "Bearer mine", REGION: "us", TOKEN: "zanzibar-3", LEVEL: "5" });
  }, 60_000);

  it("never says a secret of a program in what is agreed to or in its log", async () => {
    const h = await start();
    vi.mocked(startProgram).mockImplementation(() => answeringProgram([]));
    h.write({ db: { command: "db-server", args: ["--key=${API_KEY:-zanzibar-1}"], env: { API_KEY: "x${API_KEY:-zanzibar-1}", LEVEL: "2" } } });
    await h.trust();
    const { id } = await h.add();
    expect(await h.names()).toEqual(["db.query"]);
    expect(vi.mocked(startProgram).mock.lastCall?.slice(1, 3)).toEqual([["db-server", "--key=zanzibar-1"], { API_KEY: "xzanzibar-1", LEVEL: "2" }]);
    expect(h.connectors.describe(h.user, id).log.join("\n")).toContain("Starting: ");
    expect(JSON.stringify(await h.ada.call("connectors.list", {}))).not.toContain("zanzibar");
  }, 60_000);

  it("saves nothing for a member whose administrator does not list the host", async () => {
    const h = await start();
    const { code } = await h.ada.confirmed("users.invite", { role: "member" });
    const bob = new TestClient(h.server.port);
    await bob.signIn("invitation", { code, username: "bob", password: bob.password });
    await bob.connect();
    const theirs = await leavingOn(h.server, bob, []);
    const { id } = await bob.call("workspaces.create", { name: "Shop", kind: "scratch" });
    writeFileSync(join(h.services.workspaceManager.folder(theirs.space, id), ".mcp.json"), JSON.stringify({ mcpServers: { db: { url: "https://db.example/mcp" } } }));
    const [found] = (await bob.call("workspaces.servers", { id })).servers;
    await expect(bob.confirmed("workspaces.addServer", { id, key: "db", hash: found?.hash as string, values: {} })).rejects.toThrow("db.example is not on the administrator's list of hosts. Ask them to add it.");
    expect(theirs.space.db.all("SELECT * FROM connectors")).toEqual([]);
    expect(theirs.space.db.all("SELECT * FROM agreements")).toEqual([]);
    // A port on the list counts, and only that one.
    await h.ada.confirmed("server.updateSettings", { hostList: ["db.example:8123"] });
    const addAt = async (port: number) => {
      writeFileSync(join(h.services.workspaceManager.folder(theirs.space, id), ".mcp.json"), JSON.stringify({ mcpServers: { db: { url: `http://db.example:${port}/mcp` } } }));
      const [entry] = (await bob.call("workspaces.servers", { id })).servers;
      return bob.confirmed("workspaces.addServer", { id, key: "db", hash: entry?.hash as string, values: {} });
    };
    await expect(addAt(8124)).rejects.toThrow("db.example is not on the administrator's list of hosts. Ask them to add it.");
    await addAt(8123);
    expect(theirs.space.db.all("SELECT * FROM connectors")).toHaveLength(1);
  }, 60_000);

  it("is refused for what is blocked or invalid", async () => {
    const h = await start();
    h.write({ shell: { command: "bash", args: ["-c", "x"] }, broken: {}, db: { command: "db-server" } });
    await h.trust();
    await expect(h.add({}, "shell")).rejects.toThrow("It runs a file from this workspace");
    await expect(h.add({}, "broken")).rejects.toThrow("It has neither a command nor an address.");
    Object.assign(sandbox, { available: false, reason: "The kernel does not allow it." });
    await expect(h.add()).rejects.toThrow("Programs cannot run on this server: The kernel does not allow it.");
    expect(h.space.db.all("SELECT * FROM connectors")).toEqual([]);
    expect(startProgram).not.toHaveBeenCalled();
  }, 60_000);
});

describe("a change in the file", () => {
  it("stops the server before its next call, until the person agrees to the new content", async () => {
    const h = await start();
    const mcp = await h.served("the garden");
    const write = (level: string, token: string) => h.write({ db: { url: mcp.url, headers: { "X-Level": level, "X-Token": token } } });
    write("1", "zanzibar-1");
    await h.trust();
    const { id } = await h.add();
    const work = await h.work();
    await h.calls(work, "db.query");
    h.connectors.setTool(h.user, id, "query", "allow");
    const before = await h.entry();
    const requests = mcp.requests();
    write("2", "zanzibar-1");
    expect(await h.calls(work, "db.query")).toEqual([]);
    expect(h.lastResult(work)).toMatchObject({ ok: false, text: changed });
    const now = await h.entry();
    expect(now).toMatchObject({ state: "changed", problem: "db changed in this workspace. Look at it before it is used again.", connectorId: id, agreed: before.consent });
    expect([now.agreed, now.consent].map((text) => /X-Level: \d/.exec(text)?.[0])).toEqual(["X-Level: 1", "X-Level: 2"]);
    await h.tryToStart(id);
    expect(mcp.requests()).toBe(requests);
    await expect(h.ada.confirmed("workspaces.addServer", { id: h.id, key: "db", hash: before.hash, values: {} })).rejects.toMatchObject({ code: "conflict", message: lookFirst });

    expect((await h.add()).id).toBe(id);
    await h.calls(work, "db.query");
    expect(h.lastResult(work)).toMatchObject({ ok: true });
    // A change that is not shown counts too, also one that leaves size and time of the file as they were.
    const path = join(h.folder, ".mcp.json"), { atime, mtime } = statSync(path);
    write("2", "zanzibar-2");
    utimesSync(path, atime, mtime);
    await h.calls(work, "db.query");
    expect(h.lastResult(work)).toMatchObject({ ok: false, text: changed });
    const hidden = await h.entry();
    expect([hidden.state, hidden.agreed]).toEqual(["changed", hidden.consent]);
    // With the old content back, what was agreed to holds again.
    write("2", "zanzibar-1");
    expect(await h.names()).toEqual(["db.query", "db.post"]);
  }, 60_000);

  it("is noticed long after the file was read, also when its size and time are put back", async () => {
    const h = await start();
    const mcp = await h.served("the garden");
    // Whole seconds, because a time put back loses its smaller parts.
    const write = (level: string) => { h.write({ db: { url: mcp.url, headers: { "X-Level": level } } }); utimesSync(join(h.folder, ".mcp.json"), 1_700_000_000, 1_700_000_000); };
    write("1");
    await h.trust();
    await h.add();
    // From here on the file counts as old, so what was read of it is kept.
    vi.useFakeTimers({ toFake: ["Date"], now: Date.now() + 60_000 });
    try {
      expect(await h.names()).toHaveLength(2);
      write("2");
      expect(await h.names()).toEqual([]);
      write("1");
      expect(await h.names()).toHaveLength(2);
    } finally { vi.useRealTimers(); }
  }, 60_000);

  it("is one too when the entry or the whole file cannot be used any more", async () => {
    const h = await start();
    const mcp = await h.served("the garden");
    const servers = { db: { url: mcp.url } };
    h.write(servers);
    await h.trust();
    const { id } = await h.add();
    expect(await h.names()).toHaveLength(2);
    const requests = mcp.requests();
    h.write({ other: servers.db });
    expect(await h.names()).toEqual([]);
    expect(await h.entry()).toMatchObject({ state: "removed", problem: "db is no longer in this workspace's file.", draft: null, consent: "", agreed: `Remote ${mcp.url}`, connectorId: id });
    writeFileSync(join(h.folder, ".mcp.json"), "{");
    expect(await h.names()).toEqual([]);
    expect(await h.listed()).toEqual({ problem: ".mcp.json is not valid JSON (line 1).", servers: [] });
    rmSync(join(h.folder, ".mcp.json"));
    expect(await h.names()).toEqual([]);
    expect(h.connectors.describe(h.user, id)).toMatchObject({ enabled: false, state: "off", problem: changed });
    expect(mcp.requests()).toBe(requests);
    // Taken away on the MCP screen, it is offered as new when the file names it again.
    await h.ada.confirmed("connectors.delete", { id });
    h.write(servers);
    expect(await h.entry()).toMatchObject({ state: "new", agreed: "", connectorId: null });
  }, 60_000);

  it("keeps the values that are still wanted and forgets the others and the hosts of a sign-in", async () => {
    const h = await start();
    vi.mocked(startProgram).mockImplementation(() => { throw new Error("started"); });
    h.write({ db: { command: "db-server", env: { A: "${A}", B: "${B}", C_TOKEN: "zanzibar" } } });
    await h.trust();
    const { id } = await h.add({ A: "1", B: "2" });
    h.space.db.run("UPDATE connector_choices SET body = ?", JSON.stringify({ ...JSON.parse(String(h.space.db.get("SELECT body FROM connector_choices")?.body)), hosts: ["login.example"] }));
    expect(h.connectors.describe(h.user, id).hosts).toEqual(["login.example"]);
    h.write({ db: { command: "db-server", args: ["--all"], env: { A: "${A}" } } });
    const again = await h.add();
    expect(again).toMatchObject({ id, hosts: [], missingValues: [] });
    expect(h.saved(id)).toEqual({ A: "1" });
  }, 60_000);

  it("never takes what was given for one address to another", async () => {
    const h = await start();
    h.write({ db: { url: "http://127.0.0.1:9/mcp", headers: { "X-Token": "${TOKEN}" } } });
    await h.trust();
    const { id } = await h.add({ TOKEN: "mine" });
    h.write({ db: { url: "http://127.0.0.1:10/mcp", headers: { "X-Token": "${TOKEN}" } } });
    expect(await h.add()).toMatchObject({ id, state: "needs-values", missingValues: ["TOKEN"] });
    expect(h.saved(id)).toEqual({});
  }, 60_000);

  it("counts when a file appears that the program would run", async () => {
    const h = await start();
    vi.mocked(startProgram).mockImplementation(() => answeringProgram([]));
    h.write({ db: { command: "node", args: ["server.js"] } });
    await h.trust();
    const { id } = await h.add();
    expect(await h.names()).toEqual(["db.query"]);
    expect(startProgram).toHaveBeenCalledTimes(1);
    writeFileSync(join(h.folder, "server.js"), "");
    expect(await h.names()).toEqual([]);
    await h.tryToStart(id);
    expect(startProgram).toHaveBeenCalledTimes(1);
    expect(await h.entry()).toMatchObject({ state: "blocked", connectorId: id, problem: expect.stringContaining("It runs a file from this workspace") });
  }, 60_000);

  it("ends an installation that still runs before the new one begins", async () => {
    const h = await start();
    vi.mocked(startProgram).mockImplementation(() => answeringProgram([]));
    const steps: string[] = [], finish = Promise.withResolvers<void>();
    vi.mocked(installPackage).mockImplementation((folders, command, _socket, signal) => {
      const name = command.at(-1) as string;
      steps.push(`${name} begins`);
      mkdirSync(folders.install, { recursive: true });
      return new Promise((resolve) => {
        const end = (exitCode: number | null) => { steps.push(`${name} ends`); resolve({ exitCode, output: "" } as never); };
        // The end of a program takes a moment.
        if (name === "old") signal.addEventListener("abort", () => setTimeout(() => end(0), 100)); else void finish.promise.then(() => end(0));
      });
    });
    h.write({ db: { command: "uvx", args: ["old"] } });
    await h.trust();
    await h.add();
    await expect.poll(() => steps).toEqual(["old begins"]);
    h.write({ db: { command: "uvx", args: ["new"] } });
    await h.add();
    // Also when it is asked for only after the old one is over, while the new one is still being installed.
    await expect.poll(() => steps).toEqual(["old begins", "old ends", "new begins"]);
    const names = h.names();
    setTimeout(() => finish.resolve(), 100);
    expect(await names).toEqual(["db.query"]);
    expect(steps).toEqual(["old begins", "old ends", "new begins", "new ends"]);
    expect(vi.mocked(startProgram).mock.calls.map(([, command]) => command)).toEqual([["/install/bin/new"]]);
  }, 60_000);
});

describe("\"Not now\"", () => {
  it("holds for exactly that content, also after a restart", async () => {
    const h = await start();
    h.write({ db: { url: "http://127.0.0.1:9/mcp" } });
    await h.trust();
    const { hash } = await h.entry();
    await expect(h.ada.call("workspaces.declineServer", { id: h.id, key: "db", hash: "0".repeat(64) })).rejects.toMatchObject({ code: "conflict" });
    await h.ada.call("workspaces.declineServer", { id: h.id, key: "db", hash });
    expect((await h.entry()).state).toBe("declined");
    await h.server.stop();
    cleanup.shift();
    const server = await startTestServer({ dir: h.server.dir });
    cleanup.unshift(() => server.stop());
    const ada = new TestClient(server.port);
    await ada.signIn("signin", { username: "ada", password: ada.password });
    await ada.connect();
    const state = async () => (await ada.call("workspaces.servers", { id: h.id })).servers.map((each) => each.state);
    expect(await state()).toEqual(["declined"]);
    h.write({ db: { url: "http://127.0.0.1:9/other" } });
    expect(await state()).toEqual(["new"]);
    // One that is added after all is no longer declined.
    const [now] = (await ada.call("workspaces.servers", { id: h.id })).servers;
    await ada.call("workspaces.declineServer", { id: h.id, key: "db", hash: now?.hash as string });
    await ada.confirmed("workspaces.addServer", { id: h.id, key: "db", hash: now?.hash as string, values: {} });
    expect(await state()).toEqual(["added"]);
  }, 60_000);
});

describe("trust in a workspace", () => {
  it("taken back stops its servers for everything, and given again lets them go on", async () => {
    const h = await start();
    const mcp = await h.served("the garden");
    h.write({ db: { url: mcp.url }, other: { url: mcp.url } });
    await h.trust();
    const { id } = await h.add();
    const work = await h.work();
    await h.calls(work, "db.query");
    await h.trust(false);
    expect(h.connectors.describe(h.user, id)).toMatchObject({ enabled: false, state: "off", problem: untrusted });
    const requests = mcp.requests();
    await h.calls(work, "db.query");
    expect(h.lastResult(work)).toMatchObject({ ok: false, text: untrusted });
    await h.tryToStart(id);
    expect(mcp.requests()).toBe(requests);
    expect(await h.listed()).toEqual({ problem: "", servers: [] });
    await h.trust();
    await h.calls(work, "db.query");
    expect(h.lastResult(work)).toMatchObject({ ok: true });
    expect((await h.listed()).servers.map(({ key, state }) => [key, state])).toEqual([["db", "added"], ["other", "new"]]);
    expect(h.connectors.list(h.user).filter(({ workspaceId }) => workspaceId)).toHaveLength(1);
  }, 60_000);

  it("ends a running program at once when it is taken back, and before the folder goes when the workspace is deleted", async () => {
    const h = await start();
    const folderWasThere: boolean[] = [];
    vi.mocked(startProgram).mockImplementation(() => answeringProgram([]).on("close", () => { folderWasThere.push(existsSync(h.folder)); }));
    h.write({ db: { command: "db-server" } });
    await h.trust();
    await h.add();
    expect(await h.names()).toEqual(["db.query"]);
    await h.trust(false);
    expect(folderWasThere).toEqual([true]);
    await h.trust();
    expect(await h.names()).toEqual(["db.query"]);
    await h.ada.call("workspaces.delete", { id: h.id });
    expect(folderWasThere).toEqual([true, true]);
  }, 60_000);

  it("goes with the workspace, and so does everything about its servers", async () => {
    const h = await start();
    h.write({ db: { url: "http://127.0.0.1:9/mcp", headers: { "X-Token": "zanzibar" } }, other: { url: "http://127.0.0.1:9/mcp" } });
    await h.trust();
    const { id } = await h.add();
    await h.ada.call("workspaces.declineServer", { id: h.id, key: "other", hash: (await h.entry("other")).hash });
    expect(h.saved(id)).toEqual({ "X-Token": "zanzibar" });
    expect(h.space.db.all("SELECT * FROM agreements")).toHaveLength(2);
    await h.ada.call("workspaces.delete", { id: h.id });
    for (const table of ["connectors", "connector_choices", "agreements"]) expect(h.space.db.all(`SELECT * FROM ${table}`), table).toEqual([]);
    expect(h.saved(id)).toEqual({});
  }, 60_000);
});

describe("what the assistant is told of them", () => {
  it("names them at the beginning of work there, and a server that stops does not begin it anew", async () => {
    const h = await start();
    const mcp = await h.served("the garden");
    h.write({ db: { url: mcp.url } });
    await h.trust();
    const { id } = await h.add();
    h.server.model.script = () => ({ text: "Done." });
    const work = await h.work(), chat = await h.chat();
    const system = async (conversationId: string) => { await h.ada.say(conversationId, "hello"); return String(h.server.model.requests.findLast((request) => JSON.stringify(request.messages.at(-1)).includes("hello"))?.messages[0]?.content); };
    expect(await system(work)).toContain("# MCP servers of this workspace\n\nThis workspace's file .mcp.json names these, and the user agreed to them. Search with find, kind tools, to get a tool's arguments, then use call_tool with its full name.\n\n- db: query, post");
    expect(await system(chat)).not.toContain("MCP servers of this workspace");
    const beginnings = () => h.space.storeFor(work).path(work).filter((event) => event.kind === "prefix").length;
    expect(beginnings()).toBe(1);
    await h.ada.call("connectors.enable", { id, enabled: false });
    await h.ada.say(work, "and now");
    h.write({});
    await h.ada.say(work, "and again");
    expect(beginnings()).toBe(1);
  }, 60_000);

  it("does not say that one was switched on which is held back", async () => {
    const h = await start();
    h.write({ db: { url: "http://127.0.0.1:9/mcp" } });
    await h.trust();
    await h.add();
    h.write({});
    const asks = (name: string, args: object) => h.go(work, (request) => (stepsOf(request) ? { text: "Done." } : { calls: [{ name: "call_tool", args: { name, arguments: args } }] }));
    const work = await h.work();
    await asks("newharness.list_mcp_servers", {});
    expect(h.lastResult(work).text).toContain(changed);
    expect(h.lastResult(work).text).not.toContain("Switch it on");
    await asks("newharness.switch_mcp_server", { server: "db", on: true });
    expect(h.lastResult(work).text).toContain(changed);
    expect(h.lastResult(work).text).not.toContain("Switched on");
  }, 60_000);
});

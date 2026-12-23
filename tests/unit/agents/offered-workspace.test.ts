import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { BackgroundState, CommandEngine, EnginePlace } from "../../../packages/core/src/workspace/engines/engine.ts";
import { checkpointsOf } from "../../../packages/core/src/server/checkpoints.ts";
import { enginesOf } from "../../../packages/core/src/workspace/engines/engines.ts";
import { member, results, start } from "../../fixtures/assistant.ts";
import type { TestClient } from "../../fixtures/client.ts";
import type { FakeReply } from "../../fixtures/fake-model.ts";
import { startTestServer, type TestServer } from "../../fixtures/server.ts";

/** As on a machine where the command sandbox cannot start, except where a test says that it can. */
const sandbox = vi.hoisted(() => ({ available: false, reason: "test" }));
vi.mock(import("../../../packages/core/src/workspace/sandbox-status.ts"), async (original) => ({ ...await original(), checkSandbox: async () => sandbox as never }));

const gone = "The folder is not there. Is it still mounted?";
const notListed = { code: "not-found", message: "That folder no longer exists." };
const locked: string[] = [];
afterEach(() => { sandbox.available = false; for (const path of locked.splice(0)) chmodSync(path, 0o755); });
const idOf = async (client: TestClient) => (await client.call("server.info", {})).user.id;
const make = (client: TestClient, folder = "papers") => client.call("workspaces.create", { name: "My papers", kind: "offered", offered: folder });
const entry = async (client: TestClient, id: string) => (await client.call("workspaces.list", {})).find((each) => each.id === id);
const spaceOf = async (server: TestServer, client: TestClient) => server.core.services.spaces.get(await idOf(client));
const calls = (name: string, args: Record<string, unknown>): FakeReply => ({ calls: [{ name, args }] });

function machine() {
  const root = mkdtempSync(join(tmpdir(), "nh-offered-"));
  for (const path of ["papers/sub", "papers/@eaDir", "papers/#recycle", "music"]) mkdirSync(join(root, path), { recursive: true });
  for (const path of ["a.txt", "sub/b.txt", "@eaDir/c.txt", "#recycle/d.txt"]) writeFileSync(join(root, "papers", path), "hello\n");
  return { root, papers: join(root, "papers") };
}
async function begin(writable = true) {
  const { root, papers } = machine();
  const started = await start({ env: { NH_OFFERED_DIR: root } });
  const { ada, server } = started;
  const bob = await member(server, ada);
  const [adaId, bobId] = [await idOf(ada), await idOf(bob)];
  const offer = (people: string[], may = writable, name = "papers") => ada.confirmed("folders.save", { name, writable: may, people });
  /** What the tools answer in one turn, call by call. */
  const does = async (client: TestClient, id: string, ...replies: FakeReply[]) => {
    const all = async () => results(await client.call("conversations.open", { id }));
    const before = (await all()).length;
    let next = 0;
    server.model.script = () => replies[next++] ?? { text: "done" };
    await client.say(id, "go");
    return (await all()).slice(before) as { ok: boolean; text: string }[];
  };
  const agent = async (client: TestClient, workspaceId: string) => (await client.confirmed("conversations.create", { kind: "agent", workspaceId, mode: "auto-run" })).id;
  return { ...started, root, papers, bob, adaId, bobId, offer, does, agent };
}

describe("an offered folder as a workspace", () => {
  it("is one for each person and folder, starts without trust, and its files are not counted", async () => {
    const { ada, bob, adaId, offer, papers } = await begin();
    await offer([adaId]);
    const made = await make(ada);
    expect(made).toMatchObject({ name: "My papers", kind: "offered", origin: "papers", trusted: false, bytes: 0, limitBytes: 0, problem: "", git: null, offered: { name: "papers", writable: true, problem: "", undo: false } });
    expect((await make(ada)).id).toBe(made.id);
    expect(await ada.call("workspaces.list", {})).toHaveLength(1);
    expect((await ada.call("folders.mine", {}))[0]).toMatchObject({ name: "papers", workspaceId: made.id });
    expect((await ada.call("workspaces.files", { id: made.id, path: "" })).map(({ name }) => name)).toEqual(expect.arrayContaining(["a.txt", "sub"]));
    expect(await ada.call("workspaces.file", { id: made.id, path: "a.txt" })).toMatchObject({ text: "hello\n", bytes: 6, picture: null, editable: true });
    // What the storage system made for itself is not searched.
    expect(await ada.call("workspaces.findFiles", { id: made.id, query: "*.txt" })).toEqual(["a.txt", "sub/b.txt"]);
    await expect(ada.call("workspaces.download", { id: made.id })).rejects.toMatchObject({ code: "refused" });
    expect(await ada.call("workspaces.download", { id: made.id, path: "a.txt" })).toBeTruthy();
    for (const action of ["fetch", "pull", "push"] as const) await expect(ada.call("workspaces.git", { id: made.id, action })).rejects.toThrow("Use git on the machine where this folder is kept.");
    await expect(ada.call("workspaces.switchBranch", { id: made.id, branch: "main" })).rejects.toThrow("Use git on the machine where this folder is kept.");
    for (const folder of ["papers", "nothing", "../data"]) await expect(make(bob, folder), folder).rejects.toMatchObject(notListed);
    await expect(bob.call("workspaces.create", { name: "x", kind: "offered" })).rejects.toMatchObject({ code: "invalid" });
    await expect(bob.call("workspaces.files", { id: made.id, path: "" })).rejects.toMatchObject({ code: "not-found" });
    expect(await bob.call("workspaces.list", {})).toEqual([]);
    expect(readdirSync(papers).sort()).toEqual(["#recycle", "@eaDir", "a.txt", "sub"]);
  });

  it("can be used with a key that may change things", async () => {
    const { ada, adaId, offer, server: { port } } = await begin();
    await offer([adaId]);
    const ask = async (access: "read" | "change") => {
      const { key } = await ada.confirmed("apiKeys.create", { name: access, access });
      return fetch(`http://localhost:${port}/api/v1/workspaces.create`, { method: "POST", headers: { authorization: `Bearer ${key}` }, body: JSON.stringify({ params: { name: "p", kind: "offered", offered: "papers" } }) });
    };
    expect((await ask("read")).status).toBe(403);
    expect((await ask("change")).status).toBe(200);
  });

  it("is changed by the assistant's file tools, which leave nothing behind, and the model is told what it is once", async () => {
    const { ada, adaId, offer, papers, does, agent, server } = await begin();
    await offer([adaId]);
    const id = await agent(ada, (await make(ada)).id);
    const said = await does(ada, id, calls("read", { path: "a.txt" }), calls("write", { path: "new/c.txt", content: "new" }), calls("search", { mode: "content", pattern: "hello" }));
    expect(said.map(({ ok }) => ok)).toEqual([true, true, true]);
    expect(said[2]?.text).toContain("sub/b.txt");
    expect(said[2]?.text).not.toMatch(/eaDir|recycle/);
    expect(readFileSync(join(papers, "new/c.txt"), "utf8")).toBe("new");
    expect(readdirSync(papers, { recursive: true }).filter((name) => String(name).endsWith(".tmp"))).toEqual([]);
    expect(JSON.parse(readFileSync(join(server.dir, "data", "offered-temporary.json"), "utf8"))).toEqual([]);
    const sent = JSON.stringify(server.model.requests.at(-1)?.messages);
    expect(sent.split("The workspace is a folder the user also uses with other programs.")).toHaveLength(2);
    const own = await agent(ada, (await ada.call("workspaces.create", { name: "w", kind: "scratch" })).id);
    await does(ada, own);
    expect(JSON.stringify(server.model.requests.at(-1)?.messages)).not.toContain("also uses with other programs");
  });

  it("that is only for reading is changed by nothing", async () => {
    const { ada, adaId, offer, papers, does, agent, server } = await begin(false);
    await offer([adaId]);
    const { id: workspaceId, offered } = await make(ada);
    expect(offered).toMatchObject({ writable: false, problem: "" });
    const id = await agent(ada, workspaceId);
    const said = await does(ada, id, calls("read", { path: "a.txt" }), calls("write", { path: "new.txt", content: "new" }), calls("edit", { path: "a.txt", old_text: "hello", new_text: "bye" }));
    expect(said[0]?.ok).toBe(true);
    expect(said[1]).toMatchObject({ ok: false, text: expect.stringContaining("/workspace/new.txt cannot be changed: this folder is offered for reading only.") });
    expect(said[2]).toMatchObject({ ok: false });
    const files = server.core.services.workspaceManager.filesFor(await spaceOf(server, ada), workspaceId, "person");
    await expect(files.writeBytes("a.txt", Buffer.from("x"))).rejects.toThrow("a.txt cannot be changed: this folder is offered for reading only.");
    await expect(files.remove("a.txt")).rejects.toThrow("a.txt cannot be changed: this folder is offered for reading only.");
    expect(readFileSync(join(papers, "a.txt"), "utf8")).toBe("hello\n");
    expect(existsSync(join(papers, "new.txt"))).toBe(false);
  });

  it("follows the right as it is now, also for files that were opened before", async () => {
    const { ada, adaId, offer, papers, server } = await begin();
    await offer([adaId]);
    const { id } = await make(ada);
    const space = await spaceOf(server, ada);
    const { workspaceManager } = server.core.services;
    const files = workspaceManager.filesFor(space, id, "person");
    await files.writeBytes("mine.txt", Buffer.from("x"));
    for (const caller of ["model", "copy", "runner"] as const) await expect(workspaceManager.filesFor(space, id, caller).remove("mine.txt")).rejects.toThrow("Nothing is deleted in this folder, because there is no undo yet.");
    await offer([adaId], false);
    await expect(files.writeBytes("mine.txt", Buffer.from("y"))).rejects.toThrow("offered for reading only");
    await offer([]);
    await expect(files.remove("mine.txt")).rejects.toMatchObject(notListed);
    expect(() => workspaceManager.filesFor(space, id, "person")).toThrow(notListed.message);
    expect(readFileSync(join(papers, "mine.txt"), "utf8")).toBe("x");
  });

  it("is given to no MCP server that is a program, and no copy is made of it", async () => {
    const { ada, adaId, offer, server } = await begin();
    await offer([adaId]);
    const { id } = await make(ada);
    const space = await spaceOf(server, ada);
    const { services } = server.core;
    expect(services.workspaceManager.copyRefusal(space, id)).toBe("A folder of the server's machine cannot be copied here.");
    const { id: own } = await ada.call("workspaces.create", { name: "w", kind: "scratch" });
    expect(services.workspaceManager.copyRefusal(space, own)).toBeUndefined();
    const connector = await ada.confirmed("connectors.save", { name: "files", scope: "personal", transport: { type: "remote", url: "https://files.example/mcp", headers: {}, secretHeaders: [], clientId: "" } });
    await expect(ada.confirmed("connectors.consent", { id: connector.id, consent: "", workspaces: [own, id] })).rejects.toThrow("A folder of the server's machine cannot be given to an MCP server.");
    expect(services.workspaceManager.programRefusal(space, own)).toBeUndefined();
  });
});

it("where commands can run too, no snapshot is taken of it, the search stays outside the sandbox, and no program from its file is offered", async () => {
  sandbox.available = true;
  const { ada, adaId, offer, papers, agent, server } = await begin();
  writeFileSync(join(papers, ".mcp.json"), JSON.stringify({ mcpServers: { db: { command: "npx", args: ["-y", "db-server"] } } }));
  await offer([adaId]);
  const { id } = await make(ada);
  const own = await ada.call("workspaces.create", { name: "w", kind: "scratch" });
  const space = await spaceOf(server, ada);
  const { services } = server.core;
  const [talk, other] = [await agent(ada, id), await agent(ada, own.id)];
  expect(checkpointsOf(services, space, other)).toBeDefined();
  expect(checkpointsOf(services, space, talk)).toBeUndefined();
  const found = await services.workspaces.for(space, space.conversation(talk)).search("names", "*.txt", undefined, 50, new AbortController().signal);
  expect(found.hits).toEqual(["a.txt", "sub/b.txt"]);
  await ada.call("workspaces.update", { id, trusted: true });
  expect((await ada.call("workspaces.servers", { id })).servers).toMatchObject([{ key: "db", state: "blocked", problem: "A folder of the server's machine cannot be given to an MCP server." }]);
});

describe("a person who is taken off the list", () => {
  it("has it no more from the next call on, and what ran there for them ends, while the others go on", async () => {
    const { ada, bob, adaId, bobId, offer, does, agent, server } = await begin();
    const ended: string[] = [];
    // Commands that run until they are ended, in place of real ones.
    const open = ({ userId, roots }: EnginePlace): CommandEngine => {
      const states: BackgroundState[] = [];
      return {
        status: () => ({ engine: "runner", reason: "", background: true, network: false, device: null }), longestMs: 1000,
        run: async () => { roots(); return { exitCode: 0, output: "", timedOut: false, stopped: false }; },
        runInBackground: async (command) => { roots(); states.push({ handle: "b1", command, running: true, exitCode: null, outputPath: "/spill/b1", startedAt: "", endedAt: null }); return { handle: "b1", outputPath: "/spill/b1" }; },
        background: () => states, close: async () => { if (states.length) ended.push(userId); },
      };
    };
    enginesOf(server.core.services).set("runner", { status: () => ({ engine: "runner", reason: "", background: true, network: false, device: null }), open });
    await offer([adaId, bobId]);
    const [hers, his] = [await make(ada), await make(bob)];
    const [herTalk, hisTalk] = [await agent(ada, hers.id), await agent(bob, his.id)];
    for (const [client, id] of [[ada, herTalk], [bob, hisTalk]] as const) expect(await does(client, id, calls("run", { command: "sleep 100", background: true }))).toMatchObject([{ ok: true }]);
    await offer([adaId]);
    expect(ended).toEqual([bobId]);
    expect(server.core.services.workspaces.opened(herTalk)?.background()).toMatchObject([{ running: true }]);
    expect(await does(bob, hisTalk, calls("read", { path: "a.txt" }))).toMatchObject([{ ok: false, text: expect.stringContaining(notListed.message) }]);
    expect(await does(ada, herTalk, calls("read", { path: "a.txt" }))).toMatchObject([{ ok: true }]);
    const { id } = his;
    for (const call of [() => bob.call("workspaces.files", { id, path: "" }), () => bob.call("workspaces.file", { id, path: "a.txt" }), () => bob.call("workspaces.findFiles", { id, query: "a" }), () => bob.call("workspaces.download", { id, path: "a.txt" }), () => bob.call("workspaces.download", { id })]) await expect(call()).rejects.toMatchObject(notListed);
    expect(await entry(bob, id)).toMatchObject({ offered: { problem: notListed.message, writable: false }, git: null });
    await bob.call("workspaces.delete", { id });
    expect(await bob.call("workspaces.list", {})).toEqual([]);
  });
});

describe("a folder that is not there now", () => {
  it("is said to be away, and nothing else fails for it", async () => {
    const { ada, adaId, offer, root, papers, does, agent, server } = await begin();
    await offer([adaId]);
    const { id } = await make(ada);
    const talk = await agent(ada, id);
    await does(ada, talk, calls("read", { path: "a.txt" }));
    renameSync(papers, join(root, "elsewhere"));
    expect(await entry(ada, id)).toMatchObject({ offered: { name: "papers", problem: gone }, git: null, instructionFiles: [] });
    await expect(ada.call("workspaces.files", { id, path: "" })).rejects.toThrow(gone);
    expect(await does(ada, talk, calls("read", { path: "a.txt" }), calls("write", { path: "a.txt", content: "x" }))).toMatchObject([{ ok: false, text: expect.stringContaining(gone) }, { ok: false, text: expect.stringContaining(gone) }]);
    expect(existsSync(papers)).toBe(false);
    // The model answers without looking at the files, so the job goes through.
    server.model.script = () => ({ text: "done" });
    const job = await ada.call("jobs.create", { prompt: "go", workspaceId: id, mode: "ask" });
    const now = async () => (await ada.call("jobs.list", {})).find((each) => each.id === job.id);
    await expect.poll(async () => (await now())?.state, { timeout: 10_000 }).toMatch(/done|finished|completed|failed/);
    expect((await now())?.problem).not.toContain("deleted");
    renameSync(join(root, "elsewhere"), papers);
    expect(await entry(ada, id)).toMatchObject({ offered: { problem: "" } });
    expect(await does(ada, talk, calls("read", { path: "a.txt" }))).toMatchObject([{ ok: true }]);
  });

  it("counts as away when a link was put in its place, and a link in it leads nowhere", async () => {
    const { ada, adaId, offer, papers, does, agent, server } = await begin();
    const data = join(server.dir, "data");
    writeFileSync(join(data, "secret.txt"), "secret");
    symlinkSync(data, join(papers, "out"));
    await offer([adaId]);
    const { id } = await make(ada);
    const talk = await agent(ada, id);
    for (const answer of await does(ada, talk, calls("read", { path: "out/secret.txt" }), calls("write", { path: "out/new.txt", content: "x" }))) expect(answer.ok).toBe(false);
    await expect(ada.call("workspaces.file", { id, path: "out/secret.txt" })).rejects.toMatchObject({ code: "not-found" });
    await expect(ada.call("workspaces.files", { id, path: "/workspace/out" })).rejects.toMatchObject({ code: "not-found" });
    expect(await ada.call("workspaces.findFiles", { id, query: "secret*" })).toEqual([]);
    renameSync(papers, `${papers}.old`);
    symlinkSync(data, papers);
    for (const call of [() => ada.call("workspaces.files", { id, path: "" }), () => ada.call("workspaces.file", { id, path: "secret.txt" }), () => ada.call("workspaces.findFiles", { id, query: "secret*" }), () => ada.call("workspaces.download", { id, path: "secret.txt" }), () => make(ada)]) await expect(call()).rejects.toThrow(gone);
    for (const answer of await does(ada, talk, calls("read", { path: "secret.txt" }), calls("write", { path: "secret.txt", content: "x" }), calls("search", { mode: "content", pattern: "secret" }))) expect(answer).toMatchObject({ ok: false, text: expect.stringContaining(gone) });
    expect(await entry(ada, id)).toMatchObject({ offered: { problem: gone } });
    expect(readFileSync(join(data, "secret.txt"), "utf8")).toBe("secret");
    expect(existsSync(join(data, "new.txt"))).toBe(false);
  });

  it.skipIf(process.getuid?.() === 0)("and one the server may not write to, or a file in it that it may not read, is said plainly", async () => {
    const { ada, adaId, offer, papers, does, agent } = await begin();
    await offer([adaId]);
    const { id } = await make(ada);
    const talk = await agent(ada, id);
    writeFileSync(join(papers, "AGENTS.md"), "private");
    chmodSync(join(papers, "AGENTS.md"), 0o000);
    locked.push(join(papers, "AGENTS.md"), papers);
    chmodSync(papers, 0o555);
    expect(await entry(ada, id)).toMatchObject({ instructionFiles: [], offered: { problem: "The server may not write here. Check the folder's rights." } });
    const [read, write] = await does(ada, talk, calls("read", { path: "AGENTS.md" }), calls("write", { path: "new.txt", content: "x" }));
    expect(read).toMatchObject({ ok: false, text: expect.stringContaining("The server has no right to read /workspace/AGENTS.md.") });
    expect(write).toMatchObject({ ok: false, text: expect.stringContaining("The server may not write here. Check the folder's rights.") });
  });
});

it("a temporary file that a crash left behind goes at the next start, and nothing else that looks like one", async () => {
  const dir = mkdtempSync(join(tmpdir(), "nh-again-"));
  const { root, papers } = machine();
  mkdirSync(join(dir, "data"));
  const ours = [".nh-0123456789ab.tmp", "sub/.nh-aaaaaaaaaaaa.tmp"];
  const theirs = [".nh-notes.tmp", ".nh-ba9876543210.tmp", "a.txt"];
  for (const path of [...ours, ...theirs]) writeFileSync(join(papers, path), "x");
  mkdirSync(join(papers, ".nh-cccccccccccc.tmp"));
  symlinkSync("sub", join(papers, "link"));
  writeFileSync(join(papers, "sub", ".nh-dddddddddddd.tmp"), "x");
  const noted = [...ours, ".nh-notes.tmp", "a.txt", ".nh-cccccccccccc.tmp", "link/.nh-dddddddddddd.tmp", "../music/.nh-eeeeeeeeeeee.tmp"].map((path) => ({ folder: "papers", path }));
  writeFileSync(join(root, "music", ".nh-eeeeeeeeeeee.tmp"), "x");
  const away = { folder: "away", path: ".nh-0123456789ab.tmp" };
  const unmounted = { folder: "unmounted", path: "sub/.nh-0123456789ab.tmp" };
  mkdirSync(join(root, "unmounted"));
  const file = join(dir, "data", "offered-temporary.json");
  writeFileSync(file, JSON.stringify([...noted, away, unmounted, { folder: "..", path: ".nh-0123456789ab.tmp" }]));
  const first = await startTestServer({ dir, env: { NH_OFFERED_DIR: root, NH_DATABASE_DIR: join(dir, "database") } });
  await first.stop();
  for (const path of ours) expect(existsSync(join(papers, path)), path).toBe(false);
  for (const path of [...theirs, ".nh-cccccccccccc.tmp", "sub/.nh-dddddddddddd.tmp", "../music/.nh-eeeeeeeeeeee.tmp"]) expect(existsSync(join(papers, path)), path).toBe(true);
  // What cannot be reached now is tried again at another start.
  expect(JSON.parse(readFileSync(file, "utf8"))).toEqual(expect.arrayContaining([away, unmounted]));
  mkdirSync(join(root, "away"));
  writeFileSync(join(root, "away", away.path), "x");
  const second = await startTestServer({ dir, env: { NH_OFFERED_DIR: root, NH_DATABASE_DIR: join(dir, "database") } });
  await second.stop();
  expect(readdirSync(join(root, "away"))).toEqual([]);
  rmSync(file);
}, 60_000);

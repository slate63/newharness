import { chmodSync, existsSync, globSync, mkdirSync, readFileSync, rmSync, statSync, utimesSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { unzipSync } from "../../../packages/core/node_modules/fflate/esm/browser.js";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { forgetOldCheckpoints } from "../../../packages/core/src/server/upkeep.ts";
import { notPutBack } from "../../../packages/core/src/server/workspace-handlers.ts";
import { snapshotsOf } from "../../../packages/core/src/snapshots/service.ts";
import { sha256 } from "../../../packages/core/src/storage/ids.ts";
import { TestClient } from "../../fixtures/client.ts";
import type { FakeReply } from "../../fixtures/fake-model.ts";
import { startTestServer, type TestServer } from "../../fixtures/server.ts";

/** As on a machine where the command sandbox cannot start: going back needs none. */
vi.mock(import("../../../packages/core/src/workspace/sandbox-status.ts"), async (original) => ({ ...await original(), checkSandbox: async () => ({ available: false, reason: "test" }) }));

let server: TestServer;
let ada: TestClient;
beforeAll(async () => { server = await startTestServer(); ada = await server.administrator(); }, 60_000);
afterAll(() => server.stop());
afterEach(() => { vi.restoreAllMocks(); });

const s = () => server.core.services;
const space = () => s().spaces.get(s().accounts.users()[0]?.id as string);
const day = 86_400_000;
const write = (path: string, content: string): FakeReply => ({ calls: [{ name: "write", args: { path, content } }] });

async function setUp({ incognito = false, workspaceId = "" } = {}) {
  const workspace = workspaceId || (await ada.call("workspaces.create", { name: "w", kind: "scratch" })).id;
  const { id } = await ada.call("conversations.create", { kind: "agent", workspaceId: workspace, mode: "accept-edits", effort: "off", incognito });
  const folder = s().workspaceManager.folder(space(), workspace);
  const at = (path: string) => join(folder, path);
  const store = join(incognito ? space().conversationFolder(id) : space().folder, "snapshots");
  const contents = () => globSync("objects/*/*", { cwd: store }).map((path) => path.split("/").slice(-2).join(""));
  const { db } = space().storeFor(id);
  return {
    id, workspaceId: workspace, at, store, contents, db,
    text: (path: string) => readFileSync(at(path), "utf8"),
    has: (path: string) => existsSync(at(path)),
    /** One message, in which the model writes these files. Answers the message's id. */
    does: async (text: string, ...replies: FakeReply[]): Promise<string> => {
      let next = 0;
      server.model.script = () => replies[next++] ?? { text: "done" };
      const view = await ada.say(id, text);
      return view.events.findLast((event) => event.kind === "user")?.id as string;
    },
    rewind: (eventId: string, what: "files" | "both" | "conversation" = "files") => ada.call("changes.rewind", { conversationId: id, eventId, what }),
    states: () => db.all("SELECT event_id, snapshot FROM checkpoints WHERE conversation_id = ? ORDER BY at, event_id", id).map((row) => ({ event: String(row.event_id), snapshot: String(row.snapshot) })),
    aged: (eventId: string, days: number) => db.run("UPDATE checkpoints SET at = ? WHERE event_id = ?", new Date(Date.now() - days * day).toISOString(), eventId),
    /** Makes everything stored so far two hours older. */
    later: () => { for (const path of globSync("objects/*/*", { cwd: store })) { const time = new Date(statSync(join(store, path)).mtimeMs - 7_200_000); utimesSync(join(store, path), time, time); } },
    object: (hash: string) => join(store, "objects", hash.slice(0, 2), hash.slice(2)),
  };
}
const spoil = (file: string, change: () => void) => { chmodSync(file, 0o600); change(); };

describe("going back", () => {
  it("works without the sandbox: files are as they were, newer ones are gone, and ignored ones stay", async () => {
    const w = await setUp();
    writeFileSync(w.at(".gitignore"), "ignored.txt\n");
    writeFileSync(w.at("ignored.txt"), "mine");
    await w.does("first", write("a.txt", "one"));
    const second = await w.does("second", write("a.txt", "two"), write("new.txt", "x"));
    writeFileSync(w.at("ignored.txt"), "mine, changed");
    expect(await ada.call("changes.overview", { conversationId: w.id })).toMatchObject({ source: "snapshots", rewind: true });
    const { notes } = await w.rewind(second);
    expect([w.text("a.txt"), w.has("new.txt"), w.text("ignored.txt")]).toEqual(["one", false, "mine, changed"]);
    expect(notes[0]).toContain("Files the workspace ignores");
    // How it was before going back is kept too.
    const before = w.states().find(({ event }) => event.startsWith("rewind-"))?.snapshot as string;
    const kept = snapshotsOf(s()).of(space()).of(w.workspaceId, w.at(""));
    expect((await kept.read(before, "a.txt"))?.toString()).toBe("two");
    expect((await kept.read(before, "new.txt"))?.toString()).toBe("x");
  });

  it("puts one file back, and keeps how it was", async () => {
    const w = await setUp();
    writeFileSync(w.at("a.txt"), "one");
    await w.does("go", write("a.txt", "two"), write("b.txt", "b"));
    const left = await ada.call("changes.revert", { conversationId: w.id, path: "a.txt" });
    expect([w.text("a.txt"), left.map(({ path }) => path)]).toEqual(["one", ["b.txt"]]);
    expect(w.contents()).toContain(sha256("two"));
    await expect(ada.call("changes.revert", { conversationId: w.id, path: "../a" })).rejects.toMatchObject({ code: "not-found" });
  });

  it("first stores also a file that is ignored only since then, because it is replaced", async () => {
    const w = await setUp();
    mkdirSync(w.at("notes"));
    writeFileSync(w.at("notes/a.md"), "before");
    const first = await w.does("go");
    writeFileSync(w.at(".gitignore"), "notes\n");
    writeFileSync(w.at("notes/a.md"), "never stored");
    await w.rewind(first);
    expect(w.text("notes/a.md")).toBe("before");
    const before = w.states().find(({ event }) => event.startsWith("rewind-"))?.snapshot as string;
    expect((await snapshotsOf(s()).of(space()).of(w.workspaceId, w.at("")).read(before, "notes/a.md"))?.toString()).toBe("never stored");
  });

  it("names a file whose content is damaged or gone, leaves it, and puts the others back", async () => {
    const w = await setUp();
    for (const name of ["a", "b", "c"]) writeFileSync(w.at(`${name}.txt`), `old ${name}`);
    const first = await w.does("go");
    for (const name of ["a", "b", "c"]) writeFileSync(w.at(`${name}.txt`), `new ${name}`);
    spoil(w.object(sha256("old a")), () => writeFileSync(w.object(sha256("old a")), "something else"));
    rmSync(w.object(sha256("old b")));
    await expect(ada.call("changes.revert", { conversationId: w.id, path: "a.txt" })).rejects.toThrow("This version of a.txt is damaged and cannot be restored.");
    const { notes } = await w.rewind(first);
    expect(notes[0]).toBe("2 files could not be put back: a.txt, b.txt.");
    expect(["a", "b", "c"].map((name) => w.text(`${name}.txt`))).toEqual(["new a", "new b", "old c"]);
    const { events } = await ada.call("conversations.open", { id: w.id });
    expect(events.at(-1)).toMatchObject({ kind: "notice", body: { text: expect.stringContaining("could not be put back: a.txt, b.txt.") } });
  });
  it("names many files up to a number", () => {
    expect(notPutBack([])).toEqual([]);
    expect(notPutBack(["a.ts"])).toEqual(["1 file could not be put back: a.ts."]);
    expect(notPutBack(Array.from({ length: 23 }, (_, index) => `f${index}`))[0]).toMatch(/^23 files could not be put back: f0, .*, f19, and 3 more\.$/);
  });

  it.each([["gone", (file: string) => rmSync(file)], ["damaged", (file: string) => writeFileSync(file, "x")]])("changes nothing when the whole state is %s, and the conversation can still go back", async (_, change) => {
    const w = await setUp();
    const first = await w.does("go", write("a.txt", "one"));
    const file = w.object(w.states()[0]?.snapshot as string);
    spoil(file, () => change(file));
    await expect(w.rewind(first)).rejects.toThrow();
    expect(w.text("a.txt")).toBe("one");
    await w.rewind(first, "conversation");
  });

  it("changes nothing when how the files are now cannot be saved for want of room", async () => {
    const w = await setUp();
    const first = await w.does("go", write("a.txt", "one"));
    writeFileSync(w.at("a.txt"), "never stored");
    const room = vi.spyOn(s().disk, "ensureRoom").mockRejectedValue(new Error("Your files take all the room you may use."));
    for (const act of [() => w.rewind(first, "both"), () => ada.call("changes.revert", { conversationId: w.id, path: "a.txt" })]) await expect(act()).rejects.toThrow("so nothing was changed. Your files take all the room you may use.");
    expect(w.text("a.txt")).toBe("never stored");
    expect((await ada.call("conversations.open", { id: w.id })).head).not.toBeNull();
    room.mockRestore();
    await w.rewind(first);
    expect(w.has("a.txt")).toBe(false);
  });

  it("is refused while a command or another agent works there, and changes nothing", async () => {
    const w = await setUp();
    const first = await w.does("go", write("a.txt", "one"));
    const act = [() => w.rewind(first), () => ada.call("changes.revert", { conversationId: w.id, path: "a.txt" })];
    const runs = vi.spyOn(s().workspaceManager, "commandRuns").mockReturnValue(true as never);
    for (const each of act) await expect(each()).rejects.toMatchObject({ code: "conflict", message: expect.stringContaining("command is still running") });
    runs.mockRestore();
    const other = await setUp({ workspaceId: w.workspaceId });
    server.model.script = () => ({ text: "slow ".repeat(500), delayMs: 20 });
    await ada.call("conversations.send", { id: other.id, text: "work" });
    for (const each of act) await expect(each()).rejects.toMatchObject({ code: "conflict", message: expect.stringContaining("agent is working") });
    await ada.call("conversations.stop", { id: other.id });
    expect(w.text("a.txt")).toBe("one");
    expect(w.states()).toHaveLength(1);
  });

  it("says why there is no state: at the limit, and for one of the older kind", async () => {
    const w = await setUp();
    const room = vi.spyOn(s().disk, "ensureRoom").mockRejectedValue(new Error("no room"));
    writeFileSync(w.at("a.txt"), "x");
    const first = await w.does("go");
    room.mockRestore();
    expect(w.states()).toEqual([]);
    await expect(w.rewind(first)).rejects.toMatchObject({ code: "not-found", message: "No state was saved then: no room" });
    const old = await setUp();
    const message = await old.does("go", write("a.txt", "one"));
    old.db.run("UPDATE checkpoints SET snapshot = ? WHERE event_id = ?", "a".repeat(40), message);
    const reason = "that state is of an older kind, which needs the command sandbox, and it does not work here";
    await expect(old.rewind(message)).rejects.toMatchObject({ code: "not-found", message: `No state was saved then: ${reason}` });
    expect(await ada.call("changes.overview", { conversationId: old.id })).toMatchObject({ source: "edits", why: "failed", reason, rewind: false });
    expect(old.text("a.txt")).toBe("one");
  });
});

describe("saving that takes long", () => {
  /** Holds the thread, which waits for room before it writes. */
  const hold = () => {
    const gate = Promise.withResolvers<void>();
    const asked = Promise.withResolvers<void>();
    vi.spyOn(s().disk, "ensureRoom").mockImplementation(async () => { asked.resolve(); await gate.promise; return () => {}; });
    return { asked: asked.promise, go: () => gate.resolve() };
  };
  const saving = (id: string) => ada.events.flatMap((event) => (event.type === "snapshots.saving" && event.conversationId === id ? [event.on] : []));

  it("is told to the page, and its end too", async () => {
    const w = await setUp();
    writeFileSync(w.at("a.txt"), "stored nowhere yet: the page");
    await ada.call("conversations.open", { id: w.id });
    const { asked, go } = hold();
    server.model.script = () => ({ text: "done" });
    // It is answered once the state is saved.
    const sent = ada.call("conversations.send", { id: w.id, text: "go" }).catch(() => undefined);
    await asked;
    await expect.poll(() => saving(w.id), { timeout: 10_000 }).toEqual([true]);
    go();
    await expect.poll(() => saving(w.id)).toEqual([true, false]);
    await sent;
    await ada.settled(w.id);
    const quick = await setUp();
    await quick.does("go");
    expect(saving(quick.id)).toEqual([]);
  });

  it("can be stopped, and the state is saved when the message is answered after all", async () => {
    const w = await setUp();
    writeFileSync(w.at("a.txt"), "stored nowhere yet: the stop");
    const { asked } = hold();
    // It is answered once the state is saved.
    const sent = ada.call("conversations.send", { id: w.id, text: "go" }).catch(() => undefined);
    await asked;
    await ada.call("conversations.stop", { id: w.id });
    await sent;
    const view = await ada.settled(w.id);
    expect(w.states()).toEqual([]);
    expect(space().conversation(w.id).missedSnapshots).toEqual([]);
    vi.restoreAllMocks();
    const message = view.events.findLast((event) => event.kind === "user")?.id as string;
    server.model.script = () => ({ text: "done" });
    await ada.call("conversations.regenerate", { id: w.id, eventId: message });
    await ada.settled(w.id);
    expect(w.states().map(({ event }) => event)).toEqual([message]);
  });
});

describe("a fork", () => {
  it.each([false, true])("can go back to a message it copied (incognito: %s)", async (incognito) => {
    const w = await setUp({ incognito });
    await w.does("first", write("a.txt", "one"));
    await w.does("second", write("a.txt", "two"));
    w.db.run("INSERT INTO checkpoints (event_id, conversation_id, snapshot, at) VALUES (?, ?, ?, ?)", "rewind-x", w.id, w.states()[0]?.snapshot as string, new Date().toISOString());
    const { id } = await ada.call("conversations.fork", { id: w.id });
    const { events } = await ada.call("conversations.open", { id });
    const second = events.findLast((event) => event.kind === "user")?.id as string;
    expect(space().storeFor(id).db.all("SELECT event_id FROM checkpoints WHERE conversation_id = ?", id)).toHaveLength(2);
    // It stands by itself.
    if (incognito) await ada.call("conversations.close", { id: w.id }); else await ada.call("conversations.delete", { id: w.id });
    await ada.call("changes.rewind", { conversationId: id, eventId: second, what: "files" });
    expect(w.text("a.txt")).toBe("one");
  });
  it("leaves states of the older kind with the original", async () => {
    const w = await setUp();
    const first = await w.does("first");
    w.db.run("UPDATE checkpoints SET snapshot = ? WHERE event_id = ?", "a".repeat(40), first);
    const { id } = await ada.call("conversations.fork", { id: w.id });
    expect(space().storeFor(id).db.all("SELECT event_id FROM checkpoints WHERE conversation_id = ?", id)).toEqual([]);
  });
});

describe("how long states are kept", () => {
  it("one of 31 days is gone and its contents too, one of 29 days is there", async () => {
    const w = await setUp();
    writeFileSync(w.at("a.txt"), "of the first");
    const first = await w.does("first");
    writeFileSync(w.at("a.txt"), "of the second");
    const second = await w.does("second");
    w.aged(first, 31);
    w.aged(second, 29);
    w.later();
    expect(await forgetOldCheckpoints(s())).toBe(1);
    expect(w.states().map(({ event }) => event)).toEqual([second]);
    expect([w.contents().includes(sha256("of the first")), w.contents().includes(sha256("of the second"))]).toEqual([false, true]);
    writeFileSync(w.at("a.txt"), "now");
    await w.rewind(second);
    expect(w.text("a.txt")).toBe("of the second");
  });
  it("those of the older kind go without the sandbox, with their store, once the last one is old", async () => {
    const w = await setUp();
    const [first, second] = [await w.does("first"), await w.does("second")];
    w.db.run("UPDATE checkpoints SET snapshot = ? WHERE conversation_id = ?", "a".repeat(40), w.id);
    const folder = join(space().conversationFolder(w.id), "checkpoints");
    mkdirSync(join(folder, "store"), { recursive: true });
    w.aged(first, 31);
    // Git would be needed to take one of two away.
    expect([await forgetOldCheckpoints(s()), existsSync(folder), w.states().length]).toEqual([0, true, 2]);
    w.aged(second, 31);
    expect([await forgetOldCheckpoints(s()), existsSync(folder), w.states().length]).toEqual([2, false, 0]);
  });
  it("deleting the workspace empties the store, but not of what another workspace needs", async () => {
    const [w, other] = [await setUp(), await setUp()];
    writeFileSync(w.at("a.txt"), "only here");
    writeFileSync(other.at("a.txt"), "in the other");
    await w.does("go");
    const kept = await other.does("go");
    snapshotsOf(s()).pin(space(), w.workspaceId, "copy:1", w.states()[0]?.snapshot as string);
    w.later();
    await ada.call("workspaces.delete", { id: w.workspaceId });
    await expect.poll(() => w.contents().includes(sha256("only here"))).toBe(false);
    expect([w.states(), snapshotsOf(s()).pinned(space(), w.workspaceId, "copy:1"), existsSync(join(w.store, "index", w.workspaceId))]).toEqual([[], [], false]);
    writeFileSync(other.at("a.txt"), "now");
    await other.rewind(kept);
    expect(other.text("a.txt")).toBe("in the other");
  });
});

describe("an incognito conversation", () => {
  it("goes back from a store of its own, which cleaning the person's leaves alone, and which goes with it", async () => {
    const chat = await ada.call("conversations.create", { kind: "chat", incognito: true });
    server.model.script = () => ({ text: "Hello." });
    await ada.say(chat.id, "hello");
    const { id: workspaceId } = await ada.call("workspaces.create", { name: "w", kind: "scratch" });
    const agent = await ada.call("conversations.continueAsAgent", { id: chat.id, workspaceId });
    expect(agent.incognito).toBe(true);
    await ada.call("conversations.update", { id: agent.id, mode: "accept-edits" });
    await ada.call("conversations.open", { id: agent.id });
    const file = join(s().workspaceManager.folder(space(), workspaceId), "a.txt");
    const secret = "known to nobody else";
    const say = async (content: string) => { let turn = 0; server.model.script = () => (turn++ ? { text: "done" } : write("a.txt", content)); return (await ada.say(agent.id, "write")).events.findLast((event) => event.kind === "user")?.id as string; };
    await say(secret);
    const second = await say("other");
    await snapshotsOf(s()).clean(space());
    await ada.call("changes.rewind", { conversationId: agent.id, eventId: second, what: "files" });
    expect(readFileSync(file, "utf8")).toBe(secret);
    const own = space().conversationFolder(agent.id);
    expect(existsSync(own)).toBe(true);
    await ada.call("conversations.close", { id: agent.id });
    expect(existsSync(own)).toBe(false);
    expect(globSync(`**/*${sha256(secret).slice(2)}*`, { cwd: join(server.dir, "data") })).toEqual([]);
  });
  it("leaves what the person had before to them: it can be undone after the conversation is closed", async () => {
    const w = await setUp({ incognito: true });
    writeFileSync(w.at("mine.txt"), "the person's own");
    await ada.call("conversations.open", { id: w.id });
    await ada.call("conversations.update", { id: w.id, mode: "accept-edits" });
    const wrote = "only the incognito conversation knew this";
    const writes = async (who: TestClient, id: string, content: string) => { let turn = 0; server.model.script = () => (turn++ ? { text: "done" } : write("mine.txt", content)); await who.say(id, "write"); };
    await writes(ada, w.id, wrote);
    // Somebody else's incognito work in between changes nothing here.
    const { code } = await ada.confirmed("users.invite", { role: "member" });
    const ben = new TestClient(server.port);
    await ben.signIn("invitation", { code, username: "ben", password: ben.password });
    await ben.connect();
    const { id: workspaceId } = await ben.call("workspaces.create", { name: "w", kind: "scratch" });
    const other = await ben.call("conversations.create", { kind: "agent", workspaceId, mode: "accept-edits", effort: "off", incognito: true });
    await writes(ben, other.id, "ben's");
    await writes(ada, w.id, "last");
    const [second, first] = await ada.call("workspaces.fileHistory", { id: w.workspaceId, path: "mine.txt" });
    await ada.call("workspaces.undoFile", { id: w.workspaceId, act: second?.act as string });
    expect(readFileSync(w.at("mine.txt"), "utf8")).toBe(wrote);
    await ada.call("conversations.close", { id: w.id });
    expect(globSync(`**/*${sha256(wrote).slice(2)}*`, { cwd: join(server.dir, "data") })).toEqual([]);
    await ada.call("workspaces.undoFile", { id: w.workspaceId, act: first?.act as string });
    expect(readFileSync(w.at("mine.txt"), "utf8")).toBe("the person's own");
  });
  it("can be closed while its files are being saved", async () => {
    const w = await setUp({ incognito: true });
    writeFileSync(w.at("a.txt"), "x");
    await ada.call("conversations.open", { id: w.id });
    const asked = Promise.withResolvers<void>();
    vi.spyOn(s().disk, "ensureRoom").mockImplementation(async () => { asked.resolve(); return new Promise(() => {}); });
    // It is answered once the state is saved.
    const sent = ada.call("conversations.send", { id: w.id, text: "go" }).catch(() => undefined);
    await asked.promise;
    await ada.call("conversations.close", { id: w.id });
    await sent;
    expect(existsSync(w.store)).toBe(false);
  });
  it("closed while its files are put back, it is wiped only once they are", async () => {
    const w = await setUp({ incognito: true });
    writeFileSync(w.at("a.txt"), "one");
    const first = await w.does("go");
    writeFileSync(w.at("a.txt"), "two");
    const [asked, gate] = [Promise.withResolvers<void>(), Promise.withResolvers<void>()];
    vi.spyOn(s().disk, "ensureRoom").mockImplementation(async () => { asked.resolve(); await gate.promise; return () => {}; });
    const back = w.rewind(first).catch(() => undefined);
    await asked.promise;
    const closed = ada.call("conversations.close", { id: w.id });
    // Answered after the one before it began.
    await ada.call("server.info", {});
    expect(existsSync(w.store)).toBe(true);
    gate.resolve();
    await Promise.all([back, closed]);
    expect([w.text("a.txt"), existsSync(w.store)]).toEqual(["one", false]);
  });
});

it("the export holds no snapshot", async () => {
  const w = await setUp();
  await w.does("go", write("a.txt", "one"));
  const snapshot = w.states()[0]?.snapshot as string;
  snapshotsOf(s()).pin(space(), w.workspaceId, "copy:9", snapshot);
  const { ticket } = await ada.confirmed("account.export", {});
  const response = await fetch(`${ada.origin}/api/download/${ticket}`, { headers: { cookie: ada.cookie } });
  const files = Object.entries(unzipSync(new Uint8Array(await response.arrayBuffer())));
  expect(files.length).toBeGreaterThan(1);
  for (const [name, bytes] of files) expect(`${name}\n${Buffer.from(bytes).toString("latin1")}`.includes(snapshot), name).toBe(false);
  expect(files.filter(([name]) => /snapshot|checkpoint/.test(name)).map(([name]) => name)).toEqual([]);
});

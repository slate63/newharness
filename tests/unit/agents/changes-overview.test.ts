import { appendFileSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { parseDiff } from "../../../apps/web/src/ui/diff.ts";
import { editsOf, noteHelperChange } from "../../../packages/core/src/files/overview.ts";
import { Snapshots, type Taken, type WorkspaceSnapshots } from "../../../packages/core/src/snapshots/snapshots.ts";
import { unifiedDiff } from "../../../packages/core/src/tools/files.ts";
import type { FileChange } from "../../../packages/protocol/src/index.ts";
import type { TestClient } from "../../fixtures/client.ts";
import type { FakeReply, FakeRequest } from "../../fixtures/fake-model.ts";
import { startTestServer, type TestServer } from "../../fixtures/server.ts";

/** As on a machine where the command sandbox cannot start, except where a test says that it can. Snapshots need none. */
const sandbox = vi.hoisted(() => ({ available: false, reason: "test" }));
vi.mock(import("../../../packages/core/src/workspace/sandbox-status.ts"), async (original) => ({ ...await original(), checkSandbox: async () => sandbox as never }));

let server: TestServer;
let ada: TestClient;
const machine = mkdtempSync(join(tmpdir(), "nh-offered-"));
beforeAll(async () => {
  mkdirSync(join(machine, "papers"));
  server = await startTestServer({ env: { NH_OFFERED_DIR: machine } });
  ada = await server.administrator();
}, 60_000);
afterAll(() => server.stop());
afterEach(() => { sandbox.available = false; vi.restoreAllMocks(); });

const space = () => server.core.services.spaces.get(server.core.services.accounts.users()[0]?.id as string);
const calls = (name: string, args: Record<string, unknown>): FakeReply => ({ calls: [{ name, args }] });
const write = (path: string, content: string) => calls("write", { path, content });
const edit = (path: string, old_text: string, new_text: string) => calls("edit", { path, old_text, new_text });
const agentIn = async (workspaceId: string) => (await ada.call("conversations.create", { kind: "agent", workspaceId, mode: "accept-edits", effort: "off" })).id;
const agent = async () => agentIn((await ada.call("workspaces.create", { name: "w", kind: "scratch" })).id);
const overview = (conversationId: string) => ada.call("changes.overview", { conversationId });
/** One message, in which the model makes these calls one after another. Answers the message's id. */
async function does(id: string, text: string, replies: FakeReply[], extra: { parentId?: string | null } = {}): Promise<string> {
  let next = 0;
  server.model.script = () => replies[next++] ?? { text: "done" };
  const view = await ada.say(id, text, extra);
  return view.events.findLast((event) => event.kind === "user")?.id as string;
}
/** Steps with more text than the window of the scripted model takes, as `write` records them. */
function wrote(id: string, path: string, before: string, after: string): void {
  space().storeFor(id).append(id, "tool", { callId: "x", name: "write", ok: true, text: "", summary: "", detail: { path: `/workspace/${path}`, diff: unifiedDiff(path, before, after), created: before === "" } });
}
const rewind = (conversationId: string, eventId: string, what: "files" | "both" | "conversation" = "files") => ada.call("changes.rewind", { conversationId, eventId, what });

/** A conversation that hands one task to a builder, which plays its turns. */
const handsOn = (turns: FakeReply[]) => (request: FakeRequest): FakeReply => {
  const turn = request.messages.slice(request.messages.findLastIndex((message) => message.role === "user")).filter((message) => message.role === "assistant").length;
  if (JSON.stringify(request.messages.find((message) => message.role === "user")?.content).includes("[part]")) return turns[turn] ?? { text: "my report" };
  return turn === 0 ? calls("delegate", { tasks: [{ id: "a", helper: "builder", task: "[part]", files: ["*.txt"] }] }) : { text: "All handed on." };
};

const realOf = Snapshots.prototype.of;
/** In place of what a workspace's snapshots really do. */
const standIn = (over: Partial<WorkspaceSnapshots>) => vi.spyOn(Snapshots.prototype, "of").mockImplementation(function (this: Snapshots, ...place) { return { ...realOf.apply(this, place), ...over }; });
const takes = (answer: Taken) => standIn({ take: async () => answer });
const taken = (letter: string): Taken => ({ snapshot: letter.repeat(64), files: 0, bytes: 0, leftOut: 0 });
const tooLarge = "The workspace is larger than 2 GB or 200,000 files, so no state was saved.";

describe("without snapshots", () => {
  beforeEach(() => { takes({ missed: "too-large", reason: tooLarge }); });
  it("one file has one entry with everything the assistant's tools did to it", async () => {
    const id = await agent();
    const first = await does(id, "go", [write("a/list.txt", "one\ntwo\nthree\n"), edit("a/list.txt", "two", "zwei\ndrei"), edit("/workspace/a/list.txt", "one", "eins")]);
    const answer = await overview(id);
    expect(answer).toMatchObject({ source: "edits", why: "too-large", reason: "", since: null, rewind: false });
    expect(answer.changes).toMatchObject([{ path: "a/list.txt", status: "added", added: 3 + 2 + 1, removed: 1 + 1, binary: false, undo: false }]);
    const lines = parseDiff(answer.changes[0]?.diff as string);
    expect(lines.filter((line) => line.kind === "place")).toHaveLength(3);
    expect(lines.filter((line) => line.kind === "added").map((line) => line.text)).toEqual(["one", "two", "three", "zwei", "drei", "eins"]);
    expect(answer.changes[0]?.diff).not.toMatch(/^(\+\+\+|---)/m);
    expect(editsOf(space(), id)).toMatchObject([{ path: "a/list.txt", added: 6, removed: 2 }]);
    // The list that older pages ask for still speaks of snapshots alone.
    expect(await ada.call("changes.list", { conversationId: id })).toEqual([]);
    for (const what of ["files", "both"] as const) await expect(rewind(id, first, what)).rejects.toMatchObject({ code: "not-found", message: tooLarge });
    await rewind(id, first, "conversation");
    expect((await overview(id)).changes).toEqual([]);
  });

  it("only what was written in the workspace is listed, and a file from before is changed, not new", async () => {
    const { id: workspaceId } = await ada.call("workspaces.create", { name: "w", kind: "scratch" });
    writeFileSync(join(server.core.services.workspaceManager.folder(space(), workspaceId), "old.txt"), "old\n");
    const id = await agentIn(workspaceId);
    await does(id, "go", [write("/tmp/notes.txt", "x\n"), edit("old.txt", "nowhere", "x"), write("old.txt", "old\n"), edit("old.txt", "old", "new")]);
    expect((await overview(id)).changes).toMatchObject([{ path: "old.txt", status: "modified", added: 1, removed: 1 }]);
  });

  it("a conversation in which nothing was written says so, also a chat", async () => {
    const empty = { source: "edits", why: "nothing-yet", reason: "", since: null, rewind: false, changes: [] };
    expect(await overview(await agent())).toEqual(empty);
    expect(await overview((await ada.call("conversations.create", { kind: "chat" })).id)).toEqual(empty);
  });

  it("a branch lists what was written on it", async () => {
    const id = await agent();
    await does(id, "one", [write("one.txt", "1\n")]);
    const head = (await ada.call("conversations.open", { id })).head;
    await does(id, "two", [write("two.txt", "2\n")]);
    expect((await overview(id)).changes.map(({ path }) => path)).toEqual(["one.txt", "two.txt"]);
    await does(id, "three", [], { parentId: head });
    expect((await overview(id)).changes.map(({ path }) => path)).toEqual(["one.txt"]);
  });

  it("twenty large files fit in one message, all with their counts", async () => {
    const id = await agent();
    const line = `${"x".repeat(99)}\n`;
    for (let index = 0; index < 20; index++) wrote(id, `f${index}.txt`, "", line.repeat(2100));
    const answer = await overview(id);
    expect(Buffer.byteLength(JSON.stringify(answer))).toBeLessThan(4_000_000);
    expect(answer.changes).toHaveLength(20);
    for (const change of answer.changes) expect(change).toMatchObject({ status: "added", added: 2100, removed: 0 });
    expect(answer.changes[0]?.diff.length).toBeGreaterThan(190_000);
    expect(answer.changes.at(-1)?.diff).toBe("");
  });

  it("the diff of one file ends after 400,000 characters, and its counts do not", async () => {
    const id = await agent();
    const text = (letter: string) => `${letter.repeat(99)}\n`.repeat(890);
    for (const [before, after] of [["", text("a")], [text("a"), text("b")], [text("b"), text("c")]] as const) wrote(id, "f.txt", before, after);
    const [change] = (await overview(id)).changes;
    expect(change?.diff).toHaveLength(400_000);
    expect(change).toMatchObject({ added: 2670, removed: 1780 });
  });
});

describe("what a helper wrote", () => {
  // The list from the history is there for when nothing was saved.
  beforeEach(() => { takes({ missed: "too-large", reason: tooLarge }); });
  it("is listed after the helper is gone, on its branch alone, and in a fork", async () => {
    const id = await agent();
    await does(id, "own", [write("own.txt", "mine\n")]);
    const head = (await ada.call("conversations.open", { id })).head;
    server.model.script = handsOn([write("part.txt", "a\nb\n"), edit("part.txt", "a", "c"), edit("own.txt", "mine", "ours")]);
    await ada.say(id, "hand it on");
    expect(space().conversations.all().filter((each) => each.parentId === id)).toEqual([]);
    const listed = [{ path: "own.txt", status: "added", added: 2, removed: 1 }, { path: "part.txt", status: "added", added: 3, removed: 1 }];
    expect((await overview(id)).changes).toMatchObject(listed);
    const fork = (await ada.call("conversations.fork", { id })).id;
    await ada.call("conversations.update", { id, title: "x" });
    expect((await overview(fork)).changes).toMatchObject(listed);
    const noted = readFileSync(join(space().conversationFolder(fork), "edits/helpers.jsonl"), "utf8");
    for (const event of (await ada.call("conversations.open", { id })).events) expect(noted).not.toContain(event.id);
    await does(id, "another way", [], { parentId: head });
    expect((await overview(id)).changes.map(({ path }) => path)).toEqual(["own.txt"]);
    expect((await overview((await ada.call("conversations.fork", { id })).id)).changes.map(({ path }) => path)).toEqual(["own.txt"]);
  });

  it("is kept up to a size, and then the oldest goes", async () => {
    const id = await agent();
    await does(id, "go", []);
    const note = (path: string) => noteHelperChange(space(), id, { path, diff: `@@ -0,0 +1,1 @@\n+${"x".repeat(1000)}\n`, created: true }, 10_000);
    for (let index = 0; index < 30; index++) note(`f${index}.txt`);
    const paths = editsOf(space(), id).map(({ path }) => path);
    expect(paths.at(-1)).toBe("f29.txt");
    expect(paths).not.toContain("f0.txt");
    expect(paths.length).toBeGreaterThan(3);
    const file = join(space().conversationFolder(id), "edits/helpers.jsonl");
    expect(readFileSync(file).length).toBeLessThanOrEqual(10_000);
    // Half a line, as a stop of the server can leave it, hides nothing else.
    appendFileSync(file, '{"after":"x');
    expect(editsOf(space(), id)).toHaveLength(paths.length);
  });
});

describe("where snapshots can be taken", () => {
  const change = (path: string, diff = "@@ -0,0 +1 @@\n+x\n"): FileChange => ({ path, status: "added", added: 1, removed: 0, binary: false, diff });

  it("a workspace over the cap is said to be too large, also when nothing is listed", async () => {
    takes({ missed: "too-large", reason: tooLarge });
    const id = await agent();
    const first = await does(id, "one", []);
    expect(await overview(id)).toMatchObject({ source: "edits", why: "too-large", rewind: false, changes: [] });
    await does(id, "two", [write("a.txt", "x\n")]);
    expect(await overview(id)).toMatchObject({ source: "edits", why: "too-large", changes: [{ path: "a.txt", undo: false }] });
    await expect(rewind(id, first)).rejects.toMatchObject({ code: "not-found", message: tooLarge });
    // It is nothing a page needs with every conversation.
    expect(JSON.stringify(await ada.call("conversations.open", { id }))).not.toContain("missedSnapshots");
    expect(space().conversation(id).missedSnapshots).toHaveLength(2);
    expect(space().conversation((await ada.call("conversations.fork", { id })).id).missedSnapshots).toEqual([]);
  });

  it("the newest failure that belongs to the branch gives the reason", async () => {
    takes({ missed: "failed", reason: "no space left" });
    const id = await agent();
    const first = await does(id, "one", [write("a.txt", "x\n")]);
    const head = (await ada.call("conversations.open", { id })).head;
    takes({ missed: "too-large", reason: "" });
    await does(id, "two", []);
    expect(await overview(id)).toMatchObject({ why: "too-large", reason: "" });
    await expect(rewind(id, first)).rejects.toThrow("No state was saved then: no space left");
    // Another branch, on which nothing was tried since.
    vi.restoreAllMocks();
    await does(id, "three", [], { parentId: head });
    const third = (await ada.call("conversations.open", { id })).events.findLast((event) => event.kind === "user")?.id as string;
    space().storeFor(id).db.run("DELETE FROM checkpoints WHERE event_id = ?", third);
    expect(await overview(id)).toMatchObject({ source: "edits", why: "failed", reason: "no space left" });
  });

  it("at most the newest 50 failures are remembered", async () => {
    const id = await agent();
    space().storeFor(id).update(id, { missedSnapshots: Array.from({ length: 50 }, (_, index) => ({ eventId: `e${index}`, missed: "failed" as const, reason: "" })) });
    takes({ missed: "too-large", reason: "" });
    const eventId = await does(id, "one", []);
    const { missedSnapshots } = space().conversation(id);
    expect(missedSnapshots).toHaveLength(50);
    expect([missedSnapshots[0]?.eventId, missedSnapshots.at(-1)?.eventId]).toEqual(["e1", eventId]);
  });

  it("an old conversation says that its snapshots are gone, and a newer one without any that nobody knows why", async () => {
    const id = await agent();
    const first = await does(id, "one", [write("a.txt", "x\n")]);
    // As it is from before the server could save any.
    space().storeFor(id).db.run("DELETE FROM checkpoints WHERE conversation_id = ?", id);
    const unknown = "this server could not save any yet, or the reason was not kept";
    expect(await overview(id)).toMatchObject({ source: "edits", why: "failed", reason: unknown });
    await expect(rewind(id, first)).rejects.toThrow(`No state was saved then: ${unknown}`);
    const old = await agent();
    vi.useFakeTimers({ toFake: ["Date"], now: Date.now() - 31 * 86_400_000 });
    const message = space().storeFor(old).append(old, "user", { text: "long ago", attachments: [] });
    vi.useRealTimers();
    expect(await overview(old)).toEqual({ source: "edits", why: "expired", reason: "", since: null, rewind: false, changes: [] });
    await expect(rewind(old, message.id)).rejects.toThrow("The state from then is over 30 days old and gone.");
    const quiet = await agent();
    expect(await overview(quiet)).toMatchObject({ why: "nothing-yet" });
  });

  it("they are the source, with what commands changed, and say since when once the oldest is gone", async () => {
    const listed = vi.fn(async (): Promise<FileChange[]> => []);
    standIn({ take: async () => taken("a"), changes: listed });
    const id = await agent();
    const first = await does(id, "one", [write("a.txt", "x\n")]);
    expect(await overview(id)).toEqual({ source: "snapshots", why: "nothing-yet", reason: "", since: null, rewind: true, changes: [] });
    listed.mockResolvedValue([change("by-command.txt")]);
    expect(await overview(id)).toEqual({ source: "snapshots", why: "", reason: "", since: null, rewind: true, changes: [{ ...change("by-command.txt"), undo: true }] });
    listed.mockResolvedValue(Array.from({ length: 20 }, (_, index) => change(`f${index}`, "ü".repeat(200_000))));
    const large = await overview(id);
    expect(Buffer.byteLength(JSON.stringify(large))).toBeLessThan(4_000_000);
    expect([large.changes.length, large.changes[0]?.diff.length, large.changes.at(-1)?.diff]).toEqual([20, 200_000, ""]);
    const second = await does(id, "two", []);
    space().storeFor(id).db.run("DELETE FROM checkpoints WHERE event_id = ?", first);
    const { events } = await ada.call("conversations.open", { id });
    expect(await overview(id)).toMatchObject({ source: "snapshots", why: "", since: events.find((event) => event.id === second)?.at });
  });

  it("files do not go back when how they are now could not be kept", async () => {
    const restore = vi.fn(async () => ({ restored: 0, removed: 0, failed: [] }));
    let answer = taken("a");
    standIn({ take: async () => answer, changes: async () => [], restore });
    const id = await agent();
    const first = await does(id, "one", []);
    for (answer of [{ missed: "failed", reason: "no space left" }, { missed: "too-large", reason: tooLarge }] as Taken[]) await expect(rewind(id, first)).rejects.toThrow("missed" in answer ? answer.reason : "");
    expect(restore).not.toHaveBeenCalled();
    answer = taken("b");
    await rewind(id, first);
    expect(restore).toHaveBeenCalledWith("a".repeat(64));
  });
});

it.each([false, true])("a folder of the server's machine lists what was written and says that there is no undo (commands can run: %s)", async (available) => {
  const { id: adaId } = (await ada.call("server.info", {})).user;
  await ada.confirmed("folders.save", { name: "papers", writable: true, people: [adaId] });
  const { id: workspaceId } = await ada.call("workspaces.create", { name: "Papers", kind: "offered", offered: "papers" });
  const reason = "There is no undo in this folder yet. Keep a copy of what matters.";
  sandbox.available = available;
  const id = await agentIn(workspaceId);
  expect(await overview(id)).toEqual({ source: "edits", why: "not-here", reason, since: null, rewind: false, changes: [] });
  const first = await does(id, "go", [write(`${available}.txt`, "x\n")]);
  expect(await overview(id)).toMatchObject({ source: "edits", why: "not-here", reason, rewind: false, changes: [{ path: `${available}.txt`, status: "added", undo: false }] });
  await expect(rewind(id, first)).rejects.toMatchObject({ code: "not-found", message: reason });
  expect(readFileSync(join(machine, "papers", `${available}.txt`), "utf8")).toBe("x\n");
});
